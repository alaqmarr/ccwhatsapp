import crypto from "node:crypto";
import { NextResponse } from "next/server";
import type { AuthenticatedUser } from "@cc/auth";
import {
  isWhatsAppServiceWindowOpen,
  sendWhatsAppCloudMessage,
} from "@cc/connections";
import {
  getRawLibSqlClient,
  hasExistingChatOrCustomerHistory,
  isFirstContactGreetingTemplate,
  upsertSyncedContact,
} from "@cc/database";
import { normalizeWhatsAppNumber } from "@cc/rbac";
import { socketHub } from "@cc/sockets";
import {
  logConversationAssignment,
  markPriorOutboundMessagesRead,
  processInboundAutomations,
  recordAssignedFirstResponse,
  recordDualPricingLedgerEntry,
  scheduleSandboxDeliveryReceipt,
  type BillingMessageCategory,
} from "@cc/workers";

export async function handleCreateOrSendConversation(
  user: AuthenticatedUser,
  body: Record<string, unknown>,
  nowIso: string
) {
  const conv = getRawLibSqlClient("conversations");
  const crm = getRawLibSqlClient("crm_orders");

  const phoneCheck = normalizeWhatsAppNumber(String(body.customerPhone || ""));
  if (!phoneCheck.valid) {
    return NextResponse.json({ ok: false, error: phoneCheck.error }, { status: 400 });
  }

  const customerName = String(body.customerName || phoneCheck.e164).trim();
  const text = String(
    body.messageText || "Hello Classic Concepts, I have a product enquiry."
  ).trim();
  const direction = body.direction === "OUTBOUND" ? "OUTBOUND" : "INBOUND";
  const templateName = body.templateName ? String(body.templateName).trim() : undefined;
  const isTemplate =
    direction === "OUTBOUND" && Boolean(templateName || body.messageType === "TEMPLATE");

  let tplRecord: Record<string, unknown> | null = null;
  if (isTemplate && templateName) {
    const mkt = getRawLibSqlClient("marketing");
    const tplCheck = await mkt.execute({
      sql: `SELECT name, approval_status, language, header_type, header_text, body_text, header_media_url, buttons_json, variables_schema_json FROM templates WHERE name = ? LIMIT 1`,
      args: [templateName],
    });
    if (tplCheck.rows[0]) {
      tplRecord = tplCheck.rows[0] as Record<string, unknown>;
      if (String(tplRecord.approval_status) !== "APPROVED") {
        return NextResponse.json(
          {
            ok: false,
            error: `Only Meta-approved templates can be sent (template "${templateName}" is ${String(
              tplRecord.approval_status
            )}).`,
          },
          { status: 400 }
        );
      }
    }
    if (
      isFirstContactGreetingTemplate({
        name: templateName,
        headerText: tplRecord?.header_text ? String(tplRecord.header_text) : null,
        bodyText: tplRecord?.body_text ? String(tplRecord.body_text) : null,
      })
    ) {
      const isExisting = await hasExistingChatOrCustomerHistory({
        customerPhone: phoneCheck.e164,
      });
      if (isExisting) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Intro and Greeting templates can only be sent to first-time contacts. Choose an ongoing follow-up or update template for an existing customer or chat.",
          },
          { status: 400 }
        );
      }
    }
  }

  const windowExp = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  const existingCust = await crm.execute({
    sql: `SELECT id FROM customers WHERE phone = ? LIMIT 1`,
    args: [phoneCheck.e164],
  });
  let customerId = existingCust.rows[0] ? String(existingCust.rows[0].id) : "";
  if (!customerId) {
    customerId = `cust_${crypto.randomUUID().slice(0, 8)}`;
    await crm.execute({
      sql: `INSERT INTO customers (
        id, phone, name, organization_type, acrio_segment, last_interaction_at, created_at
      ) VALUES (?, ?, ?, ?, 'New WhatsApp Lead', ?, ?)`,
      args: [
        customerId,
        phoneCheck.e164,
        customerName,
        String(body.organizationType || "Business"),
        nowIso,
        nowIso,
      ],
    });
  }

  await upsertSyncedContact({
    phone: phoneCheck.e164,
    name: customerName,
    organizationType: body.organizationType ? String(body.organizationType) : undefined,
    source: direction === "INBOUND" ? "WHATSAPP_INBOUND" : "MANUAL",
    lastContactedAt: nowIso,
  }).catch(() => {});

  let existingConv = await conv.execute({
    sql: `SELECT id, status, assigned_staff_id, window_expires_at FROM conversations WHERE customer_phone = ? LIMIT 1`,
    args: [phoneCheck.e164],
  });
  if (existingConv.rows.length === 0) {
    const digits = phoneCheck.e164.replace(/\D/g, "");
    if (digits.length >= 10) {
      existingConv = await conv
        .execute({
          sql: `SELECT id, status, assigned_staff_id, window_expires_at
                FROM conversations
                WHERE REPLACE(REPLACE(REPLACE(REPLACE(customer_phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE ?
                LIMIT 1`,
          args: [`%${digits.slice(-10)}`],
        })
        .catch(() => existingConv);
    }
  }

  const isNew = existingConv.rows.length === 0;
  const prevStatus = existingConv.rows[0] ? String(existingConv.rows[0].status) : "";
  const prevStaffId = existingConv.rows[0]?.assigned_staff_id
    ? String(existingConv.rows[0].assigned_staff_id)
    : null;
  const existingWindowExpiresAt = existingConv.rows[0]?.window_expires_at ?? null;
  if (
    direction === "OUTBOUND" &&
    !isTemplate &&
    (isNew || !isWhatsAppServiceWindowOpen(existingWindowExpiresAt))
  ) {
    return NextResponse.json(
      {
        ok: false,
        windowClosed: true,
        error:
          "24-hour customer service window is closed or this is a new chat. Choose an approved WhatsApp template instead.",
      },
      { status: 400 }
    );
  }
  const convId = isNew
    ? `conv_${crypto.randomUUID().slice(0, 8)}`
    : String(existingConv.rows[0].id);

  if (isNew) {
    await conv.execute({
      sql: `INSERT INTO conversations (
        id, customer_phone, customer_name, customer_id, status, priority, smart_category,
        assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
        escalation_level, waiting_since, unread_count, last_message_preview, last_message_at,
        last_message_direction, last_message_status, window_expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, 'NORMAL', 'General Enquiry', ?, ?, ?, ?, 'P0', NULL, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        convId,
        phoneCheck.e164,
        customerName,
        customerId,
        direction === "INBOUND" ? "OPEN" : "ASSIGNED",
        direction === "INBOUND" ? "ACRIO" : user.id,
        direction === "INBOUND" ? "ACRIO" : user.name,
        direction === "INBOUND" ? null : "team_sales",
        direction === "INBOUND" ? "System (ACRIO)" : "Sales Team",
        direction === "INBOUND" ? 1 : 0,
        text.slice(0, 140),
        nowIso,
        direction,
        direction === "INBOUND" ? "DELIVERED" : "SENT",
        direction === "INBOUND" ? windowExp : null,
        nowIso,
      ],
    });
  } else if (direction === "INBOUND") {
    const resetToAcrio = prevStatus === "RESOLVED";
    const isHumanOwned = !resetToAcrio && prevStaffId !== "ACRIO";
    await conv.execute({
      sql: `UPDATE conversations
            SET status = CASE WHEN status = 'RESOLVED' THEN 'OPEN' ELSE status END,
                assigned_staff_id = CASE WHEN ? = 1 THEN 'ACRIO' ELSE assigned_staff_id END,
                assigned_staff_name = CASE WHEN ? = 1 THEN 'ACRIO' ELSE assigned_staff_name END,
                assigned_team_id = CASE WHEN ? = 1 THEN NULL ELSE assigned_team_id END,
                assigned_team_name = CASE WHEN ? = 1 THEN 'System (ACRIO)' ELSE assigned_team_name END,
                escalation_level = CASE WHEN ? = 1 THEN 'P0' ELSE escalation_level END,
                waiting_since = CASE WHEN ? = 1 THEN COALESCE(waiting_since, ?) ELSE waiting_since END,
                unread_count = unread_count + 1,
                last_message_preview = ?,
                last_message_at = ?,
                last_message_direction = 'INBOUND',
                last_message_status = 'DELIVERED',
                window_expires_at = ?
            WHERE id = ?`,
      args: [
        resetToAcrio ? 1 : 0,
        resetToAcrio ? 1 : 0,
        resetToAcrio ? 1 : 0,
        resetToAcrio ? 1 : 0,
        resetToAcrio ? 1 : 0,
        isHumanOwned ? 1 : 0,
        nowIso,
        text.slice(0, 140),
        nowIso,
        windowExp,
        convId,
      ],
    });
    await conv.execute({
      sql: `UPDATE staff_conversation_states
            SET unread_count = unread_count + 1,
                updated_at = ?
            WHERE conversation_id = ?`,
      args: [nowIso, convId],
    });
  } else {
    await conv.execute({
      sql: `UPDATE conversations
            SET status = 'ASSIGNED',
                assigned_staff_id = ?,
                assigned_staff_name = ?,
                assigned_team_id = COALESCE(assigned_team_id, 'team_sales'),
                assigned_team_name = CASE
                  WHEN assigned_team_id IS NULL THEN 'Sales Team'
                  ELSE assigned_team_name
                END,
                waiting_since = NULL,
                last_message_preview = ?,
                last_message_at = ?,
                last_message_direction = 'OUTBOUND',
                last_message_status = 'SENT'
            WHERE id = ?`,
      args: [user.id, user.name, text.slice(0, 140), nowIso, convId],
    });
  }

  const resetToAcrio = !isNew && direction === "INBOUND" && prevStatus === "RESOLVED";
  if (direction === "INBOUND" && (isNew || resetToAcrio)) {
    const assignIso = new Date(Math.max(0, new Date(nowIso).getTime() - 2)).toISOString();
    await logConversationAssignment({
      conversationId: convId,
      customerPhone: phoneCheck.e164,
      customerName,
      toStaffId: "ACRIO",
      toStaffName: "ACRIO",
      toTeamId: null,
      toTeamName: "System (ACRIO)",
      escalationLevel: "P0",
      assignmentSource: "INITIAL_SYSTEM",
      assignedByName: "System",
      reason: isNew
        ? "Customer started a new WhatsApp chat"
        : "Customer messaged after previous resolution",
      assignedAt: assignIso,
    });
  } else if (direction === "OUTBOUND" && isNew) {
    const assignIso = new Date(Math.max(0, new Date(nowIso).getTime() - 2)).toISOString();
    await logConversationAssignment({
      conversationId: convId,
      customerPhone: phoneCheck.e164,
      customerName,
      toStaffId: user.id,
      toStaffName: user.name,
      toTeamId: "team_sales",
      toTeamName: "Sales Team",
      escalationLevel: "P0",
      assignmentSource: "OUTBOUND_START",
      assignedByName: user.name,
      reason: "Staff initiated outbound WhatsApp chat",
      assignedAt: assignIso,
    });
  }

  let deliveryStatus = "DELIVERED";
  let waMessageId: string | null = null;
  let sandboxMode = false;
  let sendSucceeded = true;
  if (direction === "OUTBOUND") {
    let templateComponents: Record<string, unknown>[] | undefined = Array.isArray(
      body.templateComponents
    )
      ? (body.templateComponents as Record<string, unknown>[])
      : undefined;

    if (
      !templateComponents &&
      (Array.isArray(body.templateVariables) || Array.isArray(body.variables))
    ) {
      const rawVars = (body.templateVariables || body.variables) as unknown[];
      if (rawVars.length > 0) {
        templateComponents = [
          {
            type: "body",
            parameters: rawVars.map((v) => ({
              type: "text",
              text: String(v ?? ""),
            })),
          },
        ];
      }
    }

    const headerType = String(tplRecord?.header_type || "NONE").toUpperCase();
    const headerMediaUrl = body.headerMediaUrl
      ? String(body.headerMediaUrl).trim()
      : tplRecord?.header_media_url
      ? String(tplRecord.header_media_url).trim()
      : "";
    if (
      (headerType === "IMAGE" || headerType === "VIDEO" || headerType === "DOCUMENT") &&
      headerMediaUrl
    ) {
      if (!templateComponents) templateComponents = [];
      const hasHeader = templateComponents.some(
        (c) => String(c?.type || "").toLowerCase() === "header"
      );
      if (!hasHeader) {
        const mediaKey = headerType.toLowerCase();
        templateComponents.unshift({
          type: "header",
          parameters: [{ type: mediaKey, [mediaKey]: { link: headerMediaUrl } }],
        });
      }
    }

    if (tplRecord?.buttons_json) {
      try {
        const parsedBtns = JSON.parse(String(tplRecord.buttons_json));
        if (Array.isArray(parsedBtns)) {
          parsedBtns.forEach((btn: Record<string, unknown>, idx: number) => {
            const btnType = String(btn?.type || "").toUpperCase();
            const hasBtnAlready = Boolean(
              templateComponents?.some(
                (c) =>
                  String(c?.type || "").toLowerCase() === "button" &&
                  String(c?.index ?? "") === String(idx)
              )
            );
            if (hasBtnAlready) return;
            if (
              btnType === "URL" &&
              (btn.urlType === "DYNAMIC" || /\{\{1\}\}/.test(String(btn.url || "")))
            ) {
              if (!templateComponents) templateComponents = [];
              const suffix = String(
                body.buttonUrlSuffix ||
                  body.orderno ||
                  body.orderNumber ||
                  btn.exampleSuffix ||
                  "CC-2026"
              ).trim();
              templateComponents.push({
                type: "button",
                sub_type: "url",
                index: String(idx),
                parameters: [{ type: "text", text: suffix }],
              });
            }
          });
        }
      } catch {
        // ignore malformed button JSON
      }
    }

    const languageCode = body.languageCode
      ? String(body.languageCode).trim()
      : tplRecord?.language
      ? String(tplRecord.language).trim()
      : undefined;

    const sendRes = await sendWhatsAppCloudMessage({
      toPhone: phoneCheck.e164,
      bodyText: text,
      templateName,
      templateComponents,
      languageCode,
      skipAutoChatRecord: Boolean(templateName),
      simulateAsyncDelivery: true,
      forceSandbox: Boolean(body.forceSandbox),
    });
    sendSucceeded = sendRes.ok;
    deliveryStatus = sendRes.deliveryStatus;
    waMessageId = sendRes.waMessageId;
    sandboxMode = sendRes.ok && sendRes.mode === "SANDBOX_SIMULATOR";

    await conv
      .execute({
        sql: `UPDATE conversations
              SET last_message_direction = 'OUTBOUND',
                  last_message_status = ?
              WHERE id = ?`,
        args: [deliveryStatus, convId],
      })
      .catch(() => {});
  } else {
    await markPriorOutboundMessagesRead(convId);
  }

  const templateCategory: BillingMessageCategory =
    body.billingCategory === "MARKETING"
      ? "MARKETING"
      : body.billingCategory === "AUTHENTICATION"
      ? "AUTHENTICATION"
      : "UTILITY";

  const orderNoRef = String(body.orderno || body.orderNumber || "").trim();
  const metadataObj: Record<string, unknown> | null =
    isTemplate && orderNoRef
      ? {
          orderno: orderNoRef,
          orderUpdateKey: `${orderNoRef.toUpperCase()}:${templateName || ""}`,
          triggerSource: "MANUAL_TEMPLATE_DIALOG",
        }
      : null;
  const metadataJson = metadataObj ? JSON.stringify(metadataObj) : null;

  let msgId = `msg_${crypto.randomUUID().slice(0, 8)}`;
  let upgradedWebhookRow = false;
  if (direction === "OUTBOUND" && waMessageId) {
    const existingPlaceholder = await conv
      .execute({
        sql: `SELECT id, metadata_json FROM messages WHERE wa_message_id = ? LIMIT 1`,
        args: [waMessageId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const placeholder = existingPlaceholder.rows[0];
    if (placeholder?.id) {
      msgId = String(placeholder.id);
      let prevMeta: Record<string, unknown> = {};
      if (placeholder.metadata_json) {
        try {
          prevMeta = JSON.parse(String(placeholder.metadata_json));
        } catch {
          prevMeta = {};
        }
      }
      const mergedMeta = {
        ...prevMeta,
        ...(metadataObj || {}),
        syncedFromMetaStatus: false,
        externalOutbound: false,
      };
      await conv.execute({
        sql: `UPDATE messages
              SET sender_type = 'STAFF',
                  sender_staff_id = ?,
                  sender_name = ?,
                  message_type = ?,
                  billing_category = ?,
                  body = ?,
                  template_name = ?,
                  metadata_json = ?
              WHERE id = ?`,
        args: [
          user.id,
          user.name,
          isTemplate ? "TEMPLATE" : "TEXT",
          isTemplate ? templateCategory : "FREE_CHAT",
          text,
          templateName || null,
          JSON.stringify(mergedMeta),
          msgId,
        ],
      });
      upgradedWebhookRow = true;
    }
  }

  if (!upgradedWebhookRow) {
    await conv.execute({
      sql: `INSERT INTO messages (
        id, conversation_id, direction, sender_type, sender_staff_id, sender_name, message_type,
        billing_category, body, template_name, metadata_json, wa_message_id, delivery_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        msgId,
        convId,
        direction,
        direction === "INBOUND" ? "CUSTOMER" : "STAFF",
        direction === "INBOUND" ? null : user.id,
        direction === "INBOUND" ? customerName : user.name,
        isTemplate ? "TEMPLATE" : "TEXT",
        isTemplate ? templateCategory : "FREE_CHAT",
        text,
        templateName || null,
        metadataJson,
        waMessageId,
        deliveryStatus,
        nowIso,
      ],
    });
  }

  if (direction === "OUTBOUND") {
    await recordAssignedFirstResponse({
      conversationId: convId,
      responderId: user.id,
      responderName: user.name,
      responderTeamId: "team_sales",
      responderTeamName: "Sales Team",
      messageId: msgId,
      respondedAt: nowIso,
    });
  }

  if (direction === "OUTBOUND" && sandboxMode && waMessageId) {
    scheduleSandboxDeliveryReceipt({
      conversationId: convId,
      messageId: msgId,
      waMessageId,
    });
  }

  if (isTemplate && sendSucceeded) {
    await recordDualPricingLedgerEntry({
      messageId: msgId,
      conversationId: convId,
      customerPhone: phoneCheck.e164,
      category: templateCategory,
      staffName: user.name,
      deliveryMode: sandboxMode ? "SANDBOX_SIMULATOR" : "LIVE_META_CLOUD",
    });
    if (templateName) {
      const mkt = getRawLibSqlClient("marketing");
      await mkt
        .execute({
          sql: `UPDATE templates SET sent_count = COALESCE(sent_count, 0) + 1 WHERE name = ?`,
          args: [templateName],
        })
        .catch(() => {});
    }
    if (orderNoRef) {
      await crm
        .execute({
          sql: `INSERT INTO customer_relations (
            id, customer_id, customer_phone, relation_type, summary, handled_by, occurred_at
          ) VALUES (?, ?, ?, 'ORDER_UPDATE', ?, ?, ?)`,
          args: [
            `rel_${crypto.randomUUID().slice(0, 10)}`,
            customerId,
            phoneCheck.e164,
            `Sent WhatsApp order update for order ${orderNoRef} using ${templateName || "template"}`,
            user.name,
            nowIso,
          ],
        })
        .catch(() => {});
    }
  }

  if (direction === "INBOUND") {
    await processInboundAutomations({
      conversationId: convId,
      customerPhone: phoneCheck.e164,
      inboundText: text,
      isNewConversation: isNew || prevStatus === "RESOLVED",
      isButtonClick: Boolean(body.isButtonClick),
      buttonPayload: body.buttonPayload ? String(body.buttonPayload) : undefined,
      buttonText: body.buttonText ? String(body.buttonText) : undefined,
    });
  }

  socketHub.emit("message:new", {
    conversationId: convId,
    messageId: msgId,
    waMessageId,
    deliveryStatus,
    senderName: direction === "INBOUND" ? customerName : user.name,
    customerName,
    text,
  });
  socketHub.emit("conversation:updated", { conversationId: convId });
  return NextResponse.json({
    ok: true,
    conversationId: convId,
    messageId: msgId,
    waMessageId,
    deliveryStatus,
  });
}
