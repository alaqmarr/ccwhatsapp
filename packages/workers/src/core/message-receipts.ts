import crypto from "node:crypto";
import {
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  isPostgresDatabaseActive,
  normalizeWhatsAppPhone,
  upsertSyncedContact,
} from "@cc/database";
import {
  isWhatsAppServiceWindowOpen,
  prepareInboundMediaForForward,
  sendWhatsAppCloudMessage,
} from "@cc/connections";
import { socketHub } from "@cc/sockets";
import { getMappedTemplateForOrderStage } from "./order-update-templates";

// Monotonic WhatsApp receipt progression (SENDING -> SENT -> DELIVERED -> READ)

const RECEIPT_RANK: Record<string, number> = {
  SENDING: 0,
  QUEUED: 0,
  PENDING: 0,
  SENT: 1,
  DELIVERED: 2,
  READ: 3,
  SEEN: 3,
  PLAYED: 3,
};

function canAdvanceDeliveryStatus(currentRaw: string, nextRaw: string): boolean {
  const cur = String(currentRaw || "SENT").trim().toUpperCase();
  const next = String(nextRaw || "").trim().toUpperCase();
  if (next === "FAILED") {
    return cur !== "DELIVERED" && cur !== "READ";
  }
  if (cur === "FAILED") {
    // Allow late real delivery/read webhook to recover a transient failed mark
    return next === "DELIVERED" || next === "READ";
  }
  const curRank = RECEIPT_RANK[cur] ?? 1;
  const nextRank = RECEIPT_RANK[next] ?? -1;
  return nextRank > curRank;
}

async function loadTemplatePreviewByName(templateName: string): Promise<{
  category: string;
  preview: Record<string, unknown>;
} | null> {
  const cleanName = String(templateName || "").trim();
  if (!cleanName) return null;
  try {
    const mkt = getRawLibSqlClient("marketing");
    const res = await mkt.execute({
      sql: `SELECT name, COALESCE(category, 'MARKETING') AS category,
                   COALESCE(header_type, 'NONE') AS header_type,
                   header_text, header_media_url, COALESCE(body_text, '') AS body_text,
                   footer_text, COALESCE(buttons_json, '[]') AS buttons_json
            FROM templates
            WHERE name = ?
            LIMIT 1`,
      args: [cleanName],
    });
    const row = res.rows[0];
    if (!row) return null;
    let buttons: Array<Record<string, unknown>> = [];
    try {
      const parsed = JSON.parse(String(row.buttons_json || "[]"));
      if (Array.isArray(parsed)) {
        buttons = parsed
          .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object"))
          .map((b) => ({
            ...(b.type ? { type: String(b.type) } : {}),
            ...(b.text ? { text: String(b.text) } : {}),
            ...(b.url ? { url: String(b.url) } : {}),
            ...(b.phone_number || b.phoneNumber
              ? { phoneNumber: String(b.phone_number || b.phoneNumber) }
              : {}),
          }));
      }
    } catch {
      buttons = [];
    }
    const category = String(row.category || "MARKETING").toUpperCase();
    const preview: Record<string, unknown> = {
      name: String(row.name || cleanName),
      category,
      headerType: String(row.header_type || "NONE"),
      bodyText: String(row.body_text || ""),
      ...(row.header_text ? { headerText: String(row.header_text) } : {}),
      ...(row.header_media_url ? { headerMediaUrl: String(row.header_media_url) } : {}),
      ...(row.footer_text ? { footerText: String(row.footer_text) } : {}),
      ...(buttons.length > 0 ? { buttons } : {}),
    };
    return { category, preview };
  } catch {
    return null;
  }
}

async function findOrCreateConversationAndCustomerForExternalPhone(params: {
  conv: ReturnType<typeof getRawLibSqlClient>;
  crm: ReturnType<typeof getRawLibSqlClient>;
  normalizedPhone: string;
  nowIso: string;
  previewText: string;
  deliveryStatus: string;
  smartCategory?: string;
}): Promise<{
  conversationId: string;
  customerId: string;
  existingLastMessageAt: string | null;
  isNewConversation: boolean;
}> {
  const { conv, crm, normalizedPhone, nowIso, previewText, deliveryStatus } = params;
  const digits = normalizedPhone.replace(/\D/g, "");
  const suffix = digits.length >= 10 ? digits.slice(-10) : "";

  const exactConvRes = await conv.execute({
    sql: `SELECT id, customer_id, last_message_at FROM conversations WHERE customer_phone = ? LIMIT 1`,
    args: [normalizedPhone],
  });
  const usePg = isPostgresDatabaseActive();
  let foundConv = exactConvRes.rows[0] as Record<string, unknown> | undefined;
  if (!foundConv && suffix) {
    const suffixConvRes = await conv
      .execute({
        sql: usePg
          ? `SELECT id, customer_id, last_message_at
             FROM conversations
             WHERE RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10) = ?
             LIMIT 1`
          : `SELECT id, customer_id, last_message_at
             FROM conversations
             WHERE REPLACE(REPLACE(REPLACE(REPLACE(customer_phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE ?
             LIMIT 1`,
        args: [usePg ? suffix : `%${suffix}`],
      })
      .catch(() => null);
    foundConv = suffixConvRes?.rows[0] as Record<string, unknown> | undefined;
  }

  if (foundConv?.id) {
    return {
      conversationId: String(foundConv.id),
      customerId: foundConv.customer_id ? String(foundConv.customer_id) : "",
      existingLastMessageAt: foundConv.last_message_at
        ? String(foundConv.last_message_at)
        : null,
      isNewConversation: false,
    };
  }

  const exactCustRes = await crm.execute({
    sql: `SELECT id, name FROM customers WHERE phone = ? LIMIT 1`,
    args: [normalizedPhone],
  });
  let foundCust = exactCustRes.rows[0] as Record<string, unknown> | undefined;
  if (!foundCust && suffix) {
    const suffixCustRes = await crm
      .execute({
        sql: usePg
          ? `SELECT id, name
             FROM customers
             WHERE RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 10) = ?
             LIMIT 1`
          : `SELECT id, name
             FROM customers
             WHERE REPLACE(REPLACE(REPLACE(REPLACE(phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE ?
             LIMIT 1`,
        args: [usePg ? suffix : `%${suffix}`],
      })
      .catch(() => null);
    foundCust = suffixCustRes?.rows[0] as Record<string, unknown> | undefined;
  }

  let customerId = foundCust?.id ? String(foundCust.id) : "";
  const customerName = foundCust?.name
    ? String(foundCust.name)
    : normalizedPhone;
  if (!customerId) {
    customerId = `cust_${crypto.randomUUID().slice(0, 8)}`;
    await crm
      .execute({
        sql: `INSERT OR IGNORE INTO customers (id, phone, name, acrio_segment, last_interaction_at, created_at)
              VALUES (?, ?, ?, 'Order Customer', ?, ?)`,
        args: [customerId, normalizedPhone, customerName, nowIso, nowIso],
      })
      .catch(() => {});
    const recheck = await crm
      .execute({
        sql: `SELECT id FROM customers WHERE phone = ? LIMIT 1`,
        args: [normalizedPhone],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    if (recheck.rows[0]?.id) {
      customerId = String(recheck.rows[0].id);
    }
  }

  const candidateConvId = `conv_${crypto.randomUUID().slice(0, 8)}`;
  try {
    await conv.execute({
      sql: `INSERT INTO conversations (
        id, customer_phone, customer_name, customer_id, status, priority,
        smart_category, assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
        escalation_level, waiting_since, unread_count, last_message_preview, last_message_at,
        last_message_direction, last_message_status, created_at
      ) VALUES (?, ?, ?, ?, 'OPEN', 'NORMAL', ?, 'ACRIO', 'ACRIO', NULL, 'System (ACRIO)', 'P0', NULL, 0, ?, ?, 'OUTBOUND', ?, ?)`,
      args: [
        candidateConvId,
        normalizedPhone,
        customerName,
        customerId,
        params.smartCategory || "Order Update",
        previewText,
        nowIso,
        deliveryStatus,
        nowIso,
      ],
    });
    return {
      conversationId: candidateConvId,
      customerId,
      existingLastMessageAt: null,
      isNewConversation: true,
    };
  } catch (err) {
    const retryConv = await conv
      .execute({
        sql: `SELECT id, customer_id, last_message_at FROM conversations WHERE customer_phone = ? LIMIT 1`,
        args: [normalizedPhone],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    if (retryConv.rows[0]?.id) {
      return {
        conversationId: String(retryConv.rows[0].id),
        customerId: retryConv.rows[0].customer_id
          ? String(retryConv.rows[0].customer_id)
          : customerId,
        existingLastMessageAt: retryConv.rows[0].last_message_at
          ? String(retryConv.rows[0].last_message_at)
          : null,
        isNewConversation: false,
      };
    }
    throw err;
  }
}

export async function applyWhatsAppMessageReceipt(params: {
  waMessageId?: string | null;
  messageId?: string | null;
  status: "SENT" | "DELIVERED" | "READ" | "FAILED";
  errorCode?: string | number | null;
  errorMessage?: string | null;
  errorDetails?: string | null;
  timestampIso?: string | null;
  recipientId?: string | null;
  pricingCategory?: string | null;
  conversationOriginType?: string | null;
  deferBroadcastRollup?: boolean;
}): Promise<{ updated: boolean; conversationId: string | null; broadcastId?: string | null }> {
  await ensureDatabasesBootstrapped();
  const conv = getRawLibSqlClient("conversations");
  const crm = getRawLibSqlClient("crm_orders");
  const mkt = getRawLibSqlClient("marketing");
  const nextStatus = params.status;
  const waId = params.waMessageId ? String(params.waMessageId).trim() : "";
  const msgId = params.messageId ? String(params.messageId).trim() : "";

  let updated = false;
  let conversationId: string | null = null;
  let resolvedMsgId: string | null = msgId || null;
  let resolvedWaId: string | null = waId || null;
  let affectedBroadcastId: string | null = null;

  if (waId || msgId) {
    let existingRes = await conv.execute(
      waId
        ? {
            sql: `SELECT id, conversation_id, direction, message_type, sender_name, delivery_status, wa_message_id, metadata_json
                  FROM messages
                  WHERE wa_message_id = ?
                  LIMIT 1`,
            args: [waId],
          }
        : {
            sql: `SELECT id, conversation_id, direction, message_type, sender_name, delivery_status, wa_message_id, metadata_json
                  FROM messages
                  WHERE id = ?
                  LIMIT 1`,
            args: [msgId],
          }
    );

    let isKnownBroadcastRecipient = false;
    if (!existingRes.rows[0] && waId) {
      const bCheck = await mkt
        .execute({
          sql: `SELECT id FROM broadcast_recipients WHERE wa_message_id = ? LIMIT 1`,
          args: [waId],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] }));
      isKnownBroadcastRecipient = bCheck.rows.length > 0;
    }

    if (
      !existingRes.rows[0] &&
      !isKnownBroadcastRecipient &&
      waId &&
      params.recipientId &&
      (nextStatus === "SENT" || nextStatus === "DELIVERED") &&
      process.env.NODE_ENV !== "test" &&
      process.env.CCWA_TEST_SANDBOX !== "1"
    ) {
      // Briefly yield to allow in-flight outbound DB inserts to commit before creating an external placeholder.
      await new Promise((resolve) => setTimeout(resolve, 200));
      existingRes = await conv.execute({
        sql: `SELECT id, conversation_id, direction, message_type, sender_name, delivery_status, wa_message_id, metadata_json
              FROM messages
              WHERE wa_message_id = ?
              LIMIT 1`,
        args: [waId],
      });
    }

    const row = existingRes.rows[0];
    if (row) {
      conversationId = String(row.conversation_id);
      resolvedMsgId = String(row.id);
      resolvedWaId = row.wa_message_id ? String(row.wa_message_id) : resolvedWaId;
      const currentStatus = String(row.delivery_status || "SENT");

      if (canAdvanceDeliveryStatus(currentStatus, nextStatus)) {
        let meta: Record<string, unknown> = {};
        if (row.metadata_json) {
          try {
            meta = JSON.parse(String(row.metadata_json));
          } catch {
            meta = {};
          }
        }
        if (nextStatus === "FAILED" || params.errorCode || params.errorMessage) {
          meta.errorCode = params.errorCode ? String(params.errorCode) : (meta.errorCode ?? null);
          meta.errorMessage = params.errorMessage ? String(params.errorMessage) : (meta.errorMessage ?? null);
          if (params.errorDetails) meta.errorDetails = String(params.errorDetails);
          meta.failedAt = params.timestampIso || new Date().toISOString();
        }

        const shouldRetryAudioAsDocument =
          nextStatus === "FAILED" &&
          String(row.direction || "").toUpperCase() === "OUTBOUND" &&
          String(row.message_type || "").toUpperCase() === "AUDIO" &&
          !meta.audioFallbackRetried &&
          ![131047, 131048, 131049, 131026, 131031, 130429, 368].includes(
            Number(params.errorCode || 0)
          );

        if (shouldRetryAudioAsDocument) {
          meta.audioFallbackRetried = true;
        }

        await conv.execute({
          sql: `UPDATE messages SET delivery_status = ?, metadata_json = ? WHERE id = ?`,
          args: [nextStatus, JSON.stringify(meta), resolvedMsgId],
        });
        await conv
          .execute({
            sql: `UPDATE conversations
                  SET last_message_status = ?
                  WHERE id = ? AND last_message_direction = 'OUTBOUND'`,
            args: [nextStatus, conversationId],
          })
          .catch(() => {});
        updated = true;

        // If Meta asynchronously fails an outbound AUDIO note (e.g. unsupported container/codec), retry once as DOCUMENT inside open 24h window.
        if (shouldRetryAudioAsDocument && meta.media && typeof meta.media === "object") {
          const mediaObj = meta.media as Record<string, unknown>;
          const storedWaMediaId = String(mediaObj.waMediaId || "").trim();
          const storedInboundId = String(
            mediaObj.mediaId || mediaObj.media_id || ""
          ).trim();
          const convWinRes = await conv
            .execute({
              sql: `SELECT customer_phone, window_expires_at FROM conversations WHERE id = ? LIMIT 1`,
              args: [conversationId],
            })
            .catch(() => ({ rows: [] as Record<string, unknown>[] }));
          const convRow = convWinRes.rows[0];
          if (
            convRow?.customer_phone &&
            isWhatsAppServiceWindowOpen(convRow.window_expires_at)
          ) {
            let fallbackWaMediaId =
              storedWaMediaId && !storedWaMediaId.startsWith("sim_")
                ? storedWaMediaId
                : "";
            let fallbackMime = String(
              mediaObj.mimeType || mediaObj.mime_type || "audio/ogg"
            ).trim();
            let fallbackName = String(mediaObj.filename || "").trim();

            if (!fallbackWaMediaId && storedInboundId) {
              const prep = await prepareInboundMediaForForward({
                mediaId: storedInboundId,
                mimeType: fallbackMime,
                fileName: fallbackName || undefined,
                kind: "AUDIO",
              }).catch(() => ({ ok: false as const }));
              if (prep.ok && "waMediaId" in prep && prep.waMediaId) {
                fallbackWaMediaId = prep.waMediaId;
                fallbackMime = prep.mimeType || fallbackMime;
                fallbackName = prep.fileName || fallbackName;
              }
            }

            if (fallbackWaMediaId) {
              const ext = fallbackMime.split("/")[1]?.split(";")[0] || "ogg";
              const docFileName = fallbackName || `voice-note.${ext}`;
              const retrySend = await sendWhatsAppCloudMessage({
                toPhone: String(convRow.customer_phone),
                bodyText: "Voice note attachment",
                media: {
                  type: "DOCUMENT",
                  waMediaId: fallbackWaMediaId,
                  fileName: docFileName,
                  mimeType: fallbackMime,
                },
                simulateAsyncDelivery: true,
              }).catch(() => ({
                ok: false,
                waMessageId: "",
                deliveryStatus: "FAILED",
              }));

              if (retrySend.ok) {
                const retryId = `msg_auddoc_${crypto.randomUUID().slice(0, 8)}`;
                const retryIso = new Date().toISOString();
                const docBody = `[Voice Note File] ${docFileName}`;
                const docStatus = retrySend.deliveryStatus || "SENT";
                await conv
                  .execute({
                    sql: `INSERT INTO messages (
                      id, conversation_id, direction, sender_type, sender_name, message_type,
                      billing_category, body, metadata_json, wa_message_id, delivery_status, created_at
                    ) VALUES (?, ?, 'OUTBOUND', 'ACRIO', ?, 'DOCUMENT', 'FREE_CHAT', ?, ?, ?, ?, ?)`,
                    args: [
                      retryId,
                      conversationId,
                      String(row.sender_name || "ACRIO • Lead Desk"),
                      docBody,
                      JSON.stringify({
                        media: {
                          mediaId: storedInboundId || fallbackWaMediaId,
                          media_id: storedInboundId || fallbackWaMediaId,
                          waMediaId: fallbackWaMediaId,
                          mimeType: fallbackMime,
                          mime_type: fallbackMime,
                          filename: docFileName,
                          downloadUrl: `/api/media/${storedInboundId || fallbackWaMediaId}`,
                        },
                      }),
                      retrySend.waMessageId || "",
                      docStatus,
                      retryIso,
                    ],
                  })
                  .catch(() => {});
                await conv
                  .execute({
                    sql: `UPDATE conversations
                          SET last_message_preview = ?,
                              last_message_status = ?
                          WHERE id = ? AND last_message_direction = 'OUTBOUND'`,
                    args: [docBody.slice(0, 140), docStatus, conversationId],
                  })
                  .catch(() => {});
                socketHub.emit("message:new", {
                  conversationId,
                  senderName: String(row.sender_name || "ACRIO • Lead Desk"),
                  text: docBody,
                });
              }
            }
          }
        }
      }
    } else if (waId && params.recipientId) {
      // Capture external Meta Cloud outbound sends or webhook-before-insert races, ignoring broadcast messages
      const recipientPhone = normalizeWhatsAppPhone(params.recipientId);

      if (!isKnownBroadcastRecipient && recipientPhone) {
        const msgCreatedAt = params.timestampIso || new Date().toISOString();
        const digits = recipientPhone.replace(/\D/g, "");
        const suffix = digits.length >= 10 ? digits.slice(-10) : "";

        let orderRes = await crm
          .execute({
            sql: `SELECT id, orderno, order_number, orderstatus, msgstatus, customer_id, updated_at, ordered_at
                  FROM customer_orders
                  WHERE customer_phone = ?
                  ORDER BY updated_at DESC, ordered_at DESC
                  LIMIT 1`,
            args: [recipientPhone],
          })
          .catch(() => ({ rows: [] as Record<string, unknown>[] }));
        if (!orderRes.rows[0] && suffix) {
          orderRes = await crm
            .execute({
              sql: `SELECT id, orderno, order_number, orderstatus, msgstatus, customer_id, updated_at, ordered_at
                    FROM customer_orders
                    WHERE REPLACE(REPLACE(REPLACE(REPLACE(customer_phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE ?
                    ORDER BY updated_at DESC, ordered_at DESC
                    LIMIT 1`,
              args: [`%${suffix}`],
            })
            .catch(() => ({ rows: [] as Record<string, unknown>[] }));
        }

        const orderRow = orderRes.rows[0];
        const orderTs = orderRow
          ? Date.parse(String(orderRow.updated_at || orderRow.ordered_at || ""))
          : Number.NaN;
        const isRecentOrder =
          Boolean(orderRow?.id) &&
          Number.isFinite(orderTs) &&
          Date.now() - orderTs <= 48 * 60 * 60 * 1000;

        const rawCat = String(
          params.pricingCategory || params.conversationOriginType || ""
        )
          .trim()
          .toUpperCase();
        const billingCategory =
          rawCat === "UTILITY" || rawCat === "MARKETING" || rawCat === "AUTHENTICATION"
            ? rawCat
            : "FREE_CHAT";

        let senderName = "WhatsApp Outbound";
        let messageType = "TEXT";
        let templateName: string | null = null;
        let body = "WhatsApp message sent from business account.";
        const errorFields: Record<string, unknown> = {
          ...(params.errorCode ? { errorCode: String(params.errorCode) } : {}),
          ...(params.errorMessage ? { errorMessage: String(params.errorMessage) } : {}),
          ...(params.errorDetails ? { errorDetails: String(params.errorDetails) } : {}),
        };
        let metaObj: Record<string, unknown> = {
          externalOutbound: true,
          syncedFromMetaStatus: true,
          ...errorFields,
        };

        if (billingCategory === "UTILITY" && orderRow && isRecentOrder) {
          const mapped = getMappedTemplateForOrderStage(
            String(orderRow.orderstatus || "pending")
          );
          const orderno = String(orderRow.orderno || orderRow.order_number || "");
          senderName = "Order Updates";
          messageType = "TEMPLATE";
          templateName = mapped.templateName;
          body = `Order update sent on WhatsApp for order ${orderno} (${mapped.stageLabel}).`;
          const tplLoaded = await loadTemplatePreviewByName(mapped.templateName);
          metaObj = {
            externalOutbound: true,
            syncedFromMetaStatus: true,
            orderId: String(orderRow.id),
            orderno,
            orderStage: mapped.stageKey,
            orderUpdateKey: `${orderno.toUpperCase()}:${mapped.templateName}`,
            ...(tplLoaded?.preview ? { templatePreview: tplLoaded.preview } : {}),
            ...errorFields,
          };
        } else if (billingCategory !== "FREE_CHAT") {
          messageType = "TEMPLATE";
          body = `WhatsApp ${billingCategory.toLowerCase()} template message sent to customer.`;
          if (billingCategory === "UTILITY" && suffix) {
            try {
              const authDb = getRawLibSqlClient("core_auth");
              const usePg = isPostgresDatabaseActive();
              const staffMatch = await authDb.execute({
                sql: usePg
                  ? `SELECT id FROM users
                     WHERE status = 'ACTIVE'
                       AND RIGHT(REGEXP_REPLACE(COALESCE(whatsapp_number, ''), '[^0-9]', '', 'g'), 10) = ?
                     LIMIT 1`
                  : `SELECT id FROM users
                     WHERE status = 'ACTIVE'
                       AND REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(whatsapp_number, ''), '+', ''), ' ', ''), '-', ''), '(', '') LIKE ?
                     LIMIT 1`,
                args: [usePg ? suffix : `%${suffix}`],
              });
              if (staffMatch.rows[0]?.id) {
                senderName = "Staff Alert";
                templateName = "cc_staff_assignment_notice";
              }
            } catch {
              // Optional staff lookup fallback
            }
          }
          const tplLoaded = templateName ? await loadTemplatePreviewByName(templateName) : null;
          metaObj = {
            externalOutbound: true,
            syncedFromMetaStatus: true,
            pricingCategory: billingCategory,
            ...(tplLoaded?.preview ? { templatePreview: tplLoaded.preview } : {}),
            ...errorFields,
          };
        }

        const previewText = body.replace(/\s*\n+\s*/g, " ").slice(0, 140);
        const convTarget = await findOrCreateConversationAndCustomerForExternalPhone({
          conv,
          crm,
          normalizedPhone: recipientPhone,
          nowIso: msgCreatedAt,
          previewText,
          deliveryStatus: nextStatus,
          smartCategory:
            billingCategory === "UTILITY" && isRecentOrder
              ? "Order Update"
              : "General Enquiry",
        });

        // Re-check immediately before inserting to guard against concurrent local inserts
        const dupGuard = await conv
          .execute({
            sql: `SELECT id, conversation_id FROM messages WHERE wa_message_id = ? LIMIT 1`,
            args: [waId],
          })
          .catch(() => ({ rows: [] as Record<string, unknown>[] }));

        if (!dupGuard.rows[0]) {
          const newMsgId = `msg_ext_${crypto.randomUUID().slice(0, 10)}`;
          await conv.execute({
            sql: `INSERT INTO messages (
              id, conversation_id, wa_message_id, direction, sender_type, sender_name,
              message_type, billing_category, body, template_name, metadata_json, delivery_status, created_at
            ) VALUES (?, ?, ?, 'OUTBOUND', 'AUTOMATION', ?, ?, ?, ?, ?, ?, ?, ?)`,
            args: [
              newMsgId,
              convTarget.conversationId,
              waId,
              senderName,
              messageType,
              billingCategory,
              body,
              templateName,
              JSON.stringify(metaObj),
              nextStatus,
              msgCreatedAt,
            ],
          });

          if (
            convTarget.isNewConversation ||
            !convTarget.existingLastMessageAt ||
            msgCreatedAt >= convTarget.existingLastMessageAt
          ) {
            await conv
              .execute({
                sql: `UPDATE conversations
                      SET last_message_preview = ?,
                          last_message_at = ?,
                          last_message_direction = 'OUTBOUND',
                          last_message_status = ?,
                          customer_id = COALESCE(customer_id, ?)
                      WHERE id = ?`,
                args: [
                  previewText,
                  msgCreatedAt,
                  nextStatus,
                  convTarget.customerId || null,
                  convTarget.conversationId,
                ],
              })
              .catch(() => {});
          }

          await upsertSyncedContact({
            phone: recipientPhone,
            lastContactedAt: msgCreatedAt,
          }).catch(() => {});

          if (billingCategory === "UTILITY" && orderRow && isRecentOrder) {
            const orderId = String(orderRow.id);
            const orderno = String(orderRow.orderno || orderRow.order_number || "");
            const mapped = getMappedTemplateForOrderStage(
              String(orderRow.orderstatus || "pending")
            );
            await crm
              .execute({
                sql: `UPDATE customer_orders
                      SET msgstatus = 'sent', updated_at = ?
                      WHERE id = ? AND LOWER(COALESCE(msgstatus, 'pending')) = 'pending'`,
                args: [msgCreatedAt, orderId],
              })
              .catch(() => {});

            const twoMinAgoIso = new Date(Date.now() - 2 * 60 * 1000).toISOString();
            const recentRel = await crm
              .execute({
                sql: `SELECT id FROM customer_relations
                      WHERE customer_phone = ?
                        AND relation_type = 'ORDER_UPDATE'
                        AND occurred_at >= ?
                      LIMIT 1`,
                args: [recipientPhone, twoMinAgoIso],
              })
              .catch(() => ({ rows: [] as Record<string, unknown>[] }));

            if (!recentRel.rows[0]) {
              await crm
                .execute({
                  sql: `INSERT INTO customer_relations (
                    id, customer_id, customer_phone, relation_type, summary, handled_by, occurred_at
                  ) VALUES (?, ?, ?, 'ORDER_UPDATE', ?, 'Order Updates', ?)`,
                  args: [
                    `rel_${crypto.randomUUID().slice(0, 10)}`,
                    convTarget.customerId || `cust_${suffix}`,
                    recipientPhone,
                    `WhatsApp order update delivered (${mapped.stageLabel}) for order ${orderno}.`,
                    msgCreatedAt,
                  ],
                })
                .catch(() => {});
            }
          }

          socketHub.emit("message:new", {
            conversationId: convTarget.conversationId,
            messageId: newMsgId,
            waMessageId: waId,
            deliveryStatus: nextStatus,
            senderName,
            text: body,
          });
          socketHub.emit("conversation:updated", {
            conversationId: convTarget.conversationId,
          });

          updated = true;
          conversationId = convTarget.conversationId;
          resolvedMsgId = newMsgId;
          resolvedWaId = waId;
        }
      }
    }
  }

  // Sync broadcast_recipients + broadcasts counters if this wamid belongs to a campaign
  if (resolvedWaId) {
    const recRes = await mkt.execute({
      sql: `SELECT id, broadcast_id, status, skip_or_error_reason
            FROM broadcast_recipients
            WHERE wa_message_id = ?
            LIMIT 1`,
      args: [resolvedWaId],
    });
    const rec = recRes.rows[0];
    if (rec) {
      const broadcastId = String(rec.broadcast_id);
      const curRecStatus = String(rec.status || "SENT");
      if (canAdvanceDeliveryStatus(curRecStatus, nextStatus)) {
        let errorReason = rec.skip_or_error_reason ? String(rec.skip_or_error_reason) : null;
        if (nextStatus === "FAILED") {
          const parts: string[] = [];
          if (params.errorCode) parts.push(`Code ${params.errorCode}`);
          if (params.errorMessage) parts.push(String(params.errorMessage));
          if (params.errorDetails) parts.push(String(params.errorDetails));
          errorReason = parts.length > 0 ? parts.join(": ") : (errorReason || "Delivery failed");
        }

        await mkt.execute({
          sql: `UPDATE broadcast_recipients
                SET status = ?,
                    skip_or_error_reason = COALESCE(?, skip_or_error_reason)
                WHERE id = ?`,
          args: [nextStatus, errorReason, String(rec.id)],
        });
        affectedBroadcastId = broadcastId;
        if (!params.deferBroadcastRollup) {
          await mkt.execute({
            sql: `UPDATE broadcasts
                  SET delivered_count = (
                        SELECT COUNT(*) FROM broadcast_recipients
                        WHERE broadcast_id = ? AND status IN ('DELIVERED', 'READ')
                      ),
                      read_count = (
                        SELECT COUNT(*) FROM broadcast_recipients
                        WHERE broadcast_id = ? AND status = 'READ'
                      ),
                      failed_count = (
                        SELECT COUNT(*) FROM broadcast_recipients
                        WHERE broadcast_id = ? AND status = 'FAILED'
                      )
                  WHERE id = ?`,
            args: [broadcastId, broadcastId, broadcastId, broadcastId],
          });
        }
        socketHub.emit("broadcast:progress", {
          broadcastId,
          waMessageId: resolvedWaId,
          status: nextStatus,
          errorCode: params.errorCode ? String(params.errorCode) : null,
          errorMessage: params.errorMessage ? String(params.errorMessage) : null,
        });
      }
    }
  }

  if (updated) {
    socketHub.emit("message:status", {
      conversationId,
      messageId: resolvedMsgId,
      waMessageId: resolvedWaId,
      status: nextStatus,
      errorCode: params.errorCode ? String(params.errorCode) : null,
      errorMessage: params.errorMessage ? String(params.errorMessage) : null,
      errorDetails: params.errorDetails ? String(params.errorDetails) : null,
    });
  }

  return { updated, conversationId, broadcastId: affectedBroadcastId };
}

/**
 * When a customer sends an INBOUND reply in a conversation (or when testing customer read),
 * any prior OUTBOUND messages in that conversation still at SENDING/SENT/DELIVERED are marked READ.
 */
export async function markPriorOutboundMessagesRead(
  conversationId: string
): Promise<number> {
  await ensureDatabasesBootstrapped();
  const conv = getRawLibSqlClient("conversations");
  const res = await conv.execute({
    sql: `UPDATE messages
          SET delivery_status = 'READ'
          WHERE conversation_id = ?
            AND direction = 'OUTBOUND'
            AND delivery_status IN ('SENDING', 'SENT', 'DELIVERED')`,
    args: [conversationId],
  });
  const changed = Number(res.rowsAffected ?? 0);
  if (changed > 0) {
    socketHub.emit("message:status", {
      conversationId,
      status: "READ",
      markAllOutboundRead: true,
    });
  }
  return changed;
}

/**
 * In Sandbox Simulator mode, simulates authentic WhatsApp Cloud delivery progression:
 * message starts as SENT (single tick) and transitions to DELIVERED (double grey ticks) after ~1.3s.
 */
export function scheduleSandboxDeliveryReceipt(params: {
  conversationId: string;
  messageId: string;
  waMessageId: string;
  delayMs?: number;
}): void {
  const delay = Math.max(350, params.delayMs ?? 1300);
  const timer = setTimeout(() => {
    void applyWhatsAppMessageReceipt({
      messageId: params.messageId,
      waMessageId: params.waMessageId,
      status: "DELIVERED",
    }).catch(() => {});
  }, delay);
  timer.unref();
}

export async function recordExternalOutboundEcho(params: {
  waMessageId: string;
  toPhone: string;
  bodyText: string;
  messageType?: string;
  templateName?: string | null;
  timestampIso?: string | null;
  extraMetadata?: Record<string, unknown> | null;
}): Promise<{ recorded: boolean; conversationId: string | null }> {
  const waId = String(params.waMessageId || "").trim();
  const normalizedPhone = normalizeWhatsAppPhone(params.toPhone);
  if (!waId || !normalizedPhone) {
    return { recorded: false, conversationId: null };
  }

  await ensureDatabasesBootstrapped();
  const conv = getRawLibSqlClient("conversations");
  const crm = getRawLibSqlClient("crm_orders");
  const nowIso = params.timestampIso || new Date().toISOString();
  const body = String(params.bodyText || "").trim() || "WhatsApp message sent.";
  const msgType = String(params.messageType || "TEXT").trim().toUpperCase() || "TEXT";
  const tplName = params.templateName ? String(params.templateName).trim() : null;
  const previewText = body.replace(/\s*\n+\s*/g, " ").slice(0, 140);

  const existing = await conv
    .execute({
      sql: `SELECT id, conversation_id, delivery_status, metadata_json
            FROM messages
            WHERE wa_message_id = ?
            LIMIT 1`,
      args: [waId],
    })
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));

  const row = existing.rows[0];
  if (row?.id && row?.conversation_id) {
    const existingConvId = String(row.conversation_id);
    const existingId = String(row.id);
    let existingMeta: Record<string, unknown> = {};
    if (row.metadata_json) {
      try {
        existingMeta = JSON.parse(String(row.metadata_json));
      } catch {
        existingMeta = {};
      }
    }
    if (existingMeta.syncedFromMetaStatus === true && !existingMeta.syncedFromEcho) {
      const mergedMeta = {
        ...existingMeta,
        syncedFromMetaStatus: false,
        syncedFromEcho: true,
      };
      await conv.execute({
        sql: `UPDATE messages
              SET body = ?,
                  message_type = COALESCE(NULLIF(?, ''), message_type),
                  template_name = COALESCE(?, template_name),
                  metadata_json = ?
              WHERE id = ?`,
        args: [body, msgType, tplName, JSON.stringify(mergedMeta), existingId],
      });
      await conv
        .execute({
          sql: `UPDATE conversations
                SET last_message_preview = ?
                WHERE id = ?`,
          args: [previewText, existingConvId],
        })
        .catch(() => {});
      socketHub.emit("message:new", {
        conversationId: existingConvId,
        messageId: existingId,
        waMessageId: waId,
        deliveryStatus: String(row.delivery_status || "SENT"),
        senderName: "WhatsApp Outbound",
        text: body,
      });
      socketHub.emit("conversation:updated", { conversationId: existingConvId });
      return { recorded: true, conversationId: existingConvId };
    }
    return { recorded: false, conversationId: existingConvId };
  }

  const convTarget = await findOrCreateConversationAndCustomerForExternalPhone({
    conv,
    crm,
    normalizedPhone,
    nowIso,
    previewText,
    deliveryStatus: "SENT",
    smartCategory: tplName ? "Order Update" : "General Enquiry",
  });

  let newMsgId = `msg_echo_${crypto.randomUUID().slice(0, 10)}`;
  try {
    await conv.execute({
      sql: `INSERT INTO messages (
        id, conversation_id, wa_message_id, direction, sender_type, sender_name,
        message_type, billing_category, body, template_name, metadata_json, delivery_status, created_at
      ) VALUES (?, ?, ?, 'OUTBOUND', 'AUTOMATION', 'WhatsApp Outbound', ?, ?, ?, ?, ?, 'SENT', ?)`,
      args: [
        newMsgId,
        convTarget.conversationId,
        waId,
        tplName ? "TEMPLATE" : msgType,
        tplName ? "UTILITY" : "FREE_CHAT",
        body,
        tplName,
        JSON.stringify({
          externalOutbound: true,
          syncedFromEcho: true,
          ...(params.extraMetadata || {}),
        }),
        nowIso,
      ],
    });
  } catch (insertErr) {
    const errText = insertErr instanceof Error ? insertErr.message : String(insertErr);
    if (!/23505|unique constraint|duplicate key/i.test(errText)) {
      throw insertErr;
    }
    const dupRes = await conv
      .execute({
        sql: `SELECT id, conversation_id, delivery_status, metadata_json
              FROM messages
              WHERE wa_message_id = ?
              LIMIT 1`,
        args: [waId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const dupRow = dupRes.rows[0];
    if (!dupRow?.id || !dupRow?.conversation_id) {
      return { recorded: false, conversationId: convTarget.conversationId };
    }
    const dupConvId = String(dupRow.conversation_id);
    const dupId = String(dupRow.id);
    let dupMeta: Record<string, unknown> = {};
    if (dupRow.metadata_json) {
      try {
        dupMeta = JSON.parse(String(dupRow.metadata_json));
      } catch {
        dupMeta = {};
      }
    }
    if (dupMeta.syncedFromMetaStatus === true && !dupMeta.syncedFromEcho) {
      const mergedMeta = {
        ...dupMeta,
        syncedFromMetaStatus: false,
        syncedFromEcho: true,
      };
      await conv.execute({
        sql: `UPDATE messages
              SET body = ?,
                  message_type = COALESCE(NULLIF(?, ''), message_type),
                  template_name = COALESCE(?, template_name),
                  metadata_json = ?
              WHERE id = ?`,
        args: [body, msgType, tplName, JSON.stringify(mergedMeta), dupId],
      });
      await conv
        .execute({
          sql: `UPDATE conversations SET last_message_preview = ? WHERE id = ?`,
          args: [previewText, dupConvId],
        })
        .catch(() => {});
      socketHub.emit("message:new", {
        conversationId: dupConvId,
        messageId: dupId,
        waMessageId: waId,
        deliveryStatus: String(dupRow.delivery_status || "SENT"),
        senderName: "WhatsApp Outbound",
        text: body,
      });
      socketHub.emit("conversation:updated", { conversationId: dupConvId });
      return { recorded: true, conversationId: dupConvId };
    }
    return { recorded: false, conversationId: dupConvId };
  }

  if (
    convTarget.isNewConversation ||
    !convTarget.existingLastMessageAt ||
    nowIso >= convTarget.existingLastMessageAt
  ) {
    await conv
      .execute({
        sql: `UPDATE conversations
              SET last_message_preview = ?,
                  last_message_at = ?,
                  last_message_direction = 'OUTBOUND',
                  last_message_status = 'SENT'
              WHERE id = ?`,
        args: [previewText, nowIso, convTarget.conversationId],
      })
      .catch(() => {});
  }

  await upsertSyncedContact({
    phone: normalizedPhone,
    lastContactedAt: nowIso,
  }).catch(() => {});

  socketHub.emit("message:new", {
    conversationId: convTarget.conversationId,
    messageId: newMsgId,
    waMessageId: waId,
    deliveryStatus: "SENT",
    senderName: "WhatsApp Outbound",
    text: body,
  });
  socketHub.emit("conversation:updated", { conversationId: convTarget.conversationId });
  return { recorded: true, conversationId: convTarget.conversationId };
}

const RECEIPT_BATCH_SIZE = 15;
const VALID_RECEIPT_STATUSES = new Set(["SENT", "DELIVERED", "READ", "FAILED"]);

export async function processWhatsAppStatusReceiptsBatch(
  statuses: unknown[]
): Promise<number> {
  if (!Array.isArray(statuses) || statuses.length === 0) return 0;

  const validItems = statuses.filter((raw): raw is Record<string, any> => {
    if (!raw || typeof raw !== "object") return false;
    const st = raw as Record<string, any>;
    const waId = String(st.id || "");
    const rawStatus = String(st.status || "").toUpperCase();
    return Boolean(waId && VALID_RECEIPT_STATUSES.has(rawStatus));
  });

  const updatedBroadcastIds = new Set<string>();
  for (let i = 0; i < validItems.length; i += RECEIPT_BATCH_SIZE) {
    const batch = validItems.slice(i, i + RECEIPT_BATCH_SIZE);
    const results = await Promise.all(
      batch.map((st) => {
        const waId = String(st.id || "");
        const rawStatus = String(st.status || "").toUpperCase() as
          | "SENT"
          | "DELIVERED"
          | "READ"
          | "FAILED";
        const recipientId = st.recipient_id ? String(st.recipient_id).trim() : null;
        const pricingCategory = st.pricing?.category
          ? String(st.pricing.category).trim().toUpperCase()
          : null;
        const conversationOriginType = st.conversation?.origin?.type
          ? String(st.conversation.origin.type).trim().toUpperCase()
          : null;
        const firstErr =
          Array.isArray(st.errors) && st.errors.length > 0 ? st.errors[0] : null;
        const errorCode = firstErr?.code != null ? String(firstErr.code) : null;
        const errorMessage =
          firstErr?.message ||
          firstErr?.title ||
          firstErr?.error_data?.details ||
          null;
        const errorDetails = firstErr?.error_data?.details || null;

        let stTimestampIso: string | undefined;
        if (st.timestamp) {
          const epochSec = Number(st.timestamp);
          if (!Number.isNaN(epochSec) && epochSec > 0) {
            stTimestampIso = new Date(epochSec * 1000).toISOString();
          }
        }

        return applyWhatsAppMessageReceipt({
          waMessageId: waId,
          status: rawStatus,
          errorCode,
          errorMessage,
          errorDetails,
          timestampIso: stTimestampIso,
          recipientId,
          pricingCategory,
          conversationOriginType,
          deferBroadcastRollup: true,
        });
      })
    );
    for (const res of results) {
      if (res.broadcastId) updatedBroadcastIds.add(res.broadcastId);
    }
  }

  if (updatedBroadcastIds.size > 0) {
    const mkt = getRawLibSqlClient("marketing");
    for (const bcId of updatedBroadcastIds) {
      await mkt
        .execute({
          sql: `UPDATE broadcasts
                SET delivered_count = (
                      SELECT COUNT(*) FROM broadcast_recipients
                      WHERE broadcast_id = ? AND status IN ('DELIVERED', 'READ')
                    ),
                    read_count = (
                      SELECT COUNT(*) FROM broadcast_recipients
                      WHERE broadcast_id = ? AND status = 'READ'
                    ),
                    failed_count = (
                      SELECT COUNT(*) FROM broadcast_recipients
                      WHERE broadcast_id = ? AND status = 'FAILED'
                    )
                WHERE id = ?`,
          args: [bcId, bcId, bcId, bcId],
        })
        .catch(() => {});
    }
  }

  return validItems.length;
}
