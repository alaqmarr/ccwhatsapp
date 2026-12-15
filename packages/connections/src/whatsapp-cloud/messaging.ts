import crypto from "node:crypto";
import {
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  normalizeWhatsAppPhone,
  resolveInternalStaffCallerByPhone,
  upsertSyncedContact,
} from "@cc/database";
import { socketHub } from "@cc/sockets";
import { formatWhatsAppOutboundText } from "@cc/connections/initialise.acrio.ai";
import { buildMetaInteractivePayload, describeInteractiveAsText, loadMetaWhatsAppSetupConfig } from "./config";
import { WHATSAPP_RELIABLE_NATIVE_AUDIO_MIMES } from "./media";
import type {
  AcrioInteractive,
  OutboundWhatsAppMediaSpec,
  OutboundWhatsAppSendResult,
} from "./types";

const TEMPLATE_STATUS_RANK: Record<string, number> = {
  FAILED: 0,
  SENDING: 1,
  QUEUED: 1,
  PENDING: 1,
  SENT: 2,
  DELIVERED: 3,
  READ: 4,
  SEEN: 4,
  PLAYED: 4,
};

function pickHigherDeliveryStatus(a: string, b: string): string {
  const normA = String(a || "SENT").trim().toUpperCase();
  const normB = String(b || "SENT").trim().toUpperCase();
  return (TEMPLATE_STATUS_RANK[normA] ?? 1) >= (TEMPLATE_STATUS_RANK[normB] ?? 1)
    ? normA
    : normB;
}

async function findConversationByPhoneFlexible(
  conv: ReturnType<typeof getRawLibSqlClient>,
  normalizedPhone: string
): Promise<{ id: string; customerName: string; customerId: string | null } | null> {
  const exactRes = await conv.execute({
    sql: `SELECT id, customer_name, customer_id FROM conversations WHERE customer_phone = ? LIMIT 1`,
    args: [normalizedPhone],
  });
  if (exactRes.rows[0]?.id) {
    const r = exactRes.rows[0];
    return {
      id: String(r.id),
      customerName: String(r.customer_name || ""),
      customerId: r.customer_id ? String(r.customer_id) : null,
    };
  }
  const digits = normalizedPhone.replace(/\D/g, "");
  if (digits.length >= 10) {
    const suffixRes = await conv
      .execute({
        sql: `SELECT id, customer_name, customer_id
              FROM conversations
              WHERE REPLACE(REPLACE(REPLACE(REPLACE(customer_phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE ?
              LIMIT 1`,
        args: [`%${digits.slice(-10)}`],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    if (suffixRes.rows[0]?.id) {
      const r = suffixRes.rows[0];
      return {
        id: String(r.id),
        customerName: String(r.customer_name || ""),
        customerId: r.customer_id ? String(r.customer_id) : null,
      };
    }
  }
  return null;
}

async function findOrCreateCustomerForPhone(
  crm: ReturnType<typeof getRawLibSqlClient>,
  normalizedPhone: string,
  fallbackName: string,
  nowIso: string,
  segment: string
): Promise<{ customerId: string; customerName: string }> {
  const exactCustRes = await crm.execute({
    sql: `SELECT id, name FROM customers WHERE phone = ? LIMIT 1`,
    args: [normalizedPhone],
  });
  let foundCust = exactCustRes.rows[0] as Record<string, unknown> | undefined;
  if (!foundCust) {
    const digits = normalizedPhone.replace(/\D/g, "");
    if (digits.length >= 10) {
      const suffixCustRes = await crm
        .execute({
          sql: `SELECT id, name
                FROM customers
                WHERE REPLACE(REPLACE(REPLACE(REPLACE(phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE ?
                LIMIT 1`,
          args: [`%${digits.slice(-10)}`],
        })
        .catch(() => null);
      foundCust = suffixCustRes?.rows[0] as Record<string, unknown> | undefined;
    }
  }

  let custId = foundCust?.id ? String(foundCust.id) : "";
  const resolvedFallbackName = String(fallbackName || "").trim() || normalizedPhone;
  const custName = foundCust?.name
    ? String(foundCust.name)
    : resolvedFallbackName;

  if (!custId) {
    custId = `cust_${crypto.randomUUID().slice(0, 8)}`;
    await crm
      .execute({
        sql: `INSERT OR IGNORE INTO customers (id, phone, name, acrio_segment, last_interaction_at, created_at)
              VALUES (?, ?, ?, ?, ?, ?)`,
        args: [custId, normalizedPhone, custName, segment, nowIso, nowIso],
      })
      .catch(() => {});
    const recheck = await crm
      .execute({
        sql: `SELECT id FROM customers WHERE phone = ? LIMIT 1`,
        args: [normalizedPhone],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    if (recheck.rows[0]?.id) {
      custId = String(recheck.rows[0].id);
    }
  }

  return { customerId: custId, customerName: custName };
}

export async function recordOutboundTemplateInChat(params: {
  toPhone: string;
  templateName: string;
  bodyText: string;
  waMessageId: string;
  deliveryStatus: string;
  billingCategory?: "MARKETING" | "UTILITY" | "AUTHENTICATION";
  senderName?: string;
  customerName?: string;
  isCustomerOrderUpdate?: boolean;
  skipTemplateCountIncrement?: boolean;
  recordMetadata?: Record<string, unknown>;
}): Promise<{ conversationId: string; messageId: string } | null> {
  const normalizedPhone = normalizeWhatsAppPhone(params.toPhone);
  if (!normalizedPhone) {
    console.warn("[WA] recordOutboundTemplateInChat skipped invalid phone:", params.toPhone);
    return null;
  }

  await ensureDatabasesBootstrapped();
  const conv = getRawLibSqlClient("conversations");
  const crm = getRawLibSqlClient("crm_orders");
  const mkt = getRawLibSqlClient("marketing");
  const nowIso = new Date().toISOString();

  let billingCat: "MARKETING" | "UTILITY" | "AUTHENTICATION" =
    params.billingCategory ||
    (params.templateName === "cc_quote_request_alert" ||
    params.templateName === "cc_staff_assignment_notice" ||
    params.templateName === "cc_order_tracking_dispatch" ||
    params.templateName === "order_confirmed" ||
    params.templateName === "cc_production_started" ||
    params.templateName === "cc_ready_for_dispatch" ||
    params.templateName === "cc_order_dispatched" ||
    params.templateName === "cc_delivery_review"
      ? "UTILITY"
      : "MARKETING");

  let loadedTemplatePreview: Record<string, unknown> | null = null;
  if (params.templateName) {
    const tplRes = await mkt
      .execute({
        sql: `SELECT name, category, COALESCE(header_type, 'NONE') AS header_type,
                     header_text, header_media_url, COALESCE(body_text, '') AS body_text,
                     footer_text, COALESCE(buttons_json, '[]') AS buttons_json
              FROM templates
              WHERE name = ?
              LIMIT 1`,
        args: [params.templateName],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const tplRow = tplRes.rows[0];
    if (tplRow) {
      if (!params.billingCategory) {
        const rawCat = String(tplRow.category || "").toUpperCase();
        if (rawCat === "UTILITY" || rawCat === "AUTHENTICATION" || rawCat === "MARKETING") {
          billingCat = rawCat;
        }
      }
      if (!params.recordMetadata?.templatePreview) {
        let buttons: Array<Record<string, unknown>> = [];
        try {
          const parsed = JSON.parse(String(tplRow.buttons_json || "[]"));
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
        loadedTemplatePreview = {
          name: String(tplRow.name || params.templateName),
          category: String(tplRow.category || billingCat).toUpperCase(),
          headerType: String(tplRow.header_type || "NONE"),
          bodyText: String(tplRow.body_text || ""),
          ...(tplRow.header_text ? { headerText: String(tplRow.header_text) } : {}),
          ...(tplRow.header_media_url ? { headerMediaUrl: String(tplRow.header_media_url) } : {}),
          ...(tplRow.footer_text ? { footerText: String(tplRow.footer_text) } : {}),
          ...(buttons.length > 0 ? { buttons } : {}),
        };
      }
    }
  }

  const senderLabel = params.senderName || `ACRIO • ${params.templateName}`;
  const isOrderUpdate = Boolean(
    params.isCustomerOrderUpdate ||
      params.recordMetadata?.orderno ||
      params.recordMetadata?.orderUpdateKey
  );
  const combinedMeta: Record<string, unknown> = {
    ...(params.recordMetadata || {}),
    ...(loadedTemplatePreview ? { templatePreview: loadedTemplatePreview } : {}),
  };
  const metadataObj = Object.keys(combinedMeta).length > 0 ? combinedMeta : null;
  const metadataJson = metadataObj ? JSON.stringify(metadataObj) : null;
  const deliveryStatus = params.deliveryStatus || "SENT";
  const previewText = String(params.bodyText || params.templateName)
    .replace(/\s*\n+\s*/g, " ")
    .slice(0, 140);

  // If Meta webhook arrived before local DB insert completed, upgrade that placeholder row cleanly in place
  if (params.waMessageId) {
    const dup = await conv
      .execute({
        sql: `SELECT id, conversation_id, delivery_status, metadata_json
              FROM messages
              WHERE wa_message_id = ?
              LIMIT 1`,
        args: [params.waMessageId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const existingRow = dup.rows[0];
    if (existingRow?.id && existingRow?.conversation_id) {
      const existingId = String(existingRow.id);
      const existingConvId = String(existingRow.conversation_id);
      let existingMeta: Record<string, unknown> = {};
      if (existingRow.metadata_json) {
        try {
          existingMeta = JSON.parse(String(existingRow.metadata_json));
        } catch {
          existingMeta = {};
        }
      }
      if (
        existingMeta.syncedFromMetaStatus === true ||
        existingMeta.externalOutbound === true
      ) {
        const mergedMeta = {
          ...existingMeta,
          ...(metadataObj || {}),
          syncedFromMetaStatus: false,
          externalOutbound: false,
        };
        const bestStatus = pickHigherDeliveryStatus(
          String(existingRow.delivery_status || "SENT"),
          deliveryStatus
        );
        await conv.execute({
          sql: `UPDATE messages
                SET sender_type = 'AUTOMATION',
                    sender_name = ?,
                    message_type = 'TEMPLATE',
                    billing_category = ?,
                    body = ?,
                    template_name = ?,
                    metadata_json = ?,
                    delivery_status = ?
                WHERE id = ?`,
          args: [
            senderLabel,
            billingCat,
            params.bodyText || params.templateName,
            params.templateName,
            JSON.stringify(mergedMeta),
            bestStatus,
            existingId,
          ],
        });
        await conv.execute({
          sql: `UPDATE conversations
                SET last_message_preview = ?,
                    last_message_at = ?,
                    last_message_direction = 'OUTBOUND',
                    last_message_status = ?
                WHERE id = ?`,
          args: [previewText, nowIso, bestStatus, existingConvId],
        });
        await upsertSyncedContact({
          phone: normalizedPhone,
          name: params.customerName || undefined,
          source: isOrderUpdate ? "ORDER" : "MANUAL",
          lastContactedAt: nowIso,
        }).catch(() => {});
        if (!params.skipTemplateCountIncrement && params.templateName) {
          await mkt
            .execute({
              sql: `UPDATE templates SET sent_count = COALESCE(sent_count, 0) + 1 WHERE name = ?`,
              args: [params.templateName],
            })
            .catch(() => {});
        }
        socketHub.emit("message:new", {
          conversationId: existingConvId,
          messageId: existingId,
          waMessageId: params.waMessageId,
          deliveryStatus: bestStatus,
          senderName: senderLabel,
          text: params.bodyText,
        });
        socketHub.emit("conversation:updated", { conversationId: existingConvId });
        return { conversationId: existingConvId, messageId: existingId };
      }
      return { conversationId: existingConvId, messageId: existingId };
    }
  }

  let existingConv = await findConversationByPhoneFlexible(conv, normalizedPhone);
  let convId = existingConv?.id || "";
  let resolvedCustomerId: string | null = existingConv?.customerId || null;

  if (!convId) {
    const staffCaller = isOrderUpdate
      ? null
      : await resolveInternalStaffCallerByPhone(normalizedPhone).catch(() => null);
    const candidateConvId = `conv_${crypto.randomUUID().slice(0, 8)}`;

    try {
      if (staffCaller) {
        await conv.execute({
          sql: `INSERT INTO conversations (
            id, customer_phone, customer_name, customer_id, status, priority,
            smart_category, assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
            escalation_level, waiting_since, unread_count, last_message_preview, last_message_at,
            last_message_direction, last_message_status, created_at
          ) VALUES (?, ?, ?, NULL, 'OPEN', 'NORMAL', 'Internal Team', 'ACRIO', 'ACRIO', NULL, 'Internal Team Desk', 'P0', NULL, 0, ?, ?, 'OUTBOUND', ?, ?)`,
          args: [
            candidateConvId,
            normalizedPhone,
            `${staffCaller.name} (Team)`,
            previewText,
            nowIso,
            deliveryStatus,
            nowIso,
          ],
        });
        convId = candidateConvId;
      } else {
        const custInfo = await findOrCreateCustomerForPhone(
          crm,
          normalizedPhone,
          params.customerName || normalizedPhone,
          nowIso,
          isOrderUpdate ? "Order Customer" : "WhatsApp Template Outreach"
        );
        resolvedCustomerId = custInfo.customerId;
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
            custInfo.customerName,
            custInfo.customerId,
            isOrderUpdate ? "Order Update" : "General Enquiry",
            previewText,
            nowIso,
            deliveryStatus,
            nowIso,
          ],
        });
        convId = candidateConvId;
      }
    } catch (insertErr) {
      // Recover gracefully if another concurrent request inserted this phone row first
      existingConv = await findConversationByPhoneFlexible(conv, normalizedPhone);
      if (existingConv?.id) {
        convId = existingConv.id;
        resolvedCustomerId = existingConv.customerId;
      } else {
        throw insertErr;
      }
    }
  } else if (isOrderUpdate && !resolvedCustomerId) {
    const custInfo = await findOrCreateCustomerForPhone(
      crm,
      normalizedPhone,
      params.customerName || existingConv?.customerName || normalizedPhone,
      nowIso,
      "Order Customer"
    );
    resolvedCustomerId = custInfo.customerId;
  }

  let msgId = `msg_tpl_${crypto.randomUUID().slice(0, 10)}`;
  try {
    await conv.execute({
      sql: `INSERT INTO messages (
        id, conversation_id, wa_message_id, direction, sender_type, sender_name,
        message_type, billing_category, body, template_name, metadata_json, delivery_status, created_at
      ) VALUES (?, ?, ?, 'OUTBOUND', 'AUTOMATION', ?, 'TEMPLATE', ?, ?, ?, ?, ?, ?)`,
      args: [
        msgId,
        convId,
        params.waMessageId || null,
        senderLabel,
        billingCat,
        params.bodyText || params.templateName,
        params.templateName,
        metadataJson,
        deliveryStatus,
        nowIso,
      ],
    });
  } catch (insertErr) {
    const errText = insertErr instanceof Error ? insertErr.message : String(insertErr);
    if (!params.waMessageId || !/23505|unique constraint|duplicate key/i.test(errText)) {
      throw insertErr;
    }
    const existingMsg = await conv
      .execute({
        sql: `SELECT id, delivery_status FROM messages WHERE wa_message_id = ? LIMIT 1`,
        args: [params.waMessageId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const exRow = existingMsg.rows[0];
    if (!exRow?.id) {
      throw insertErr;
    }
    msgId = String(exRow.id);
    const curStatus = String(exRow.delivery_status || "").toUpperCase();
    const nextStatus = curStatus === "DELIVERED" || curStatus === "READ" ? curStatus : deliveryStatus;
    await conv.execute({
      sql: `UPDATE messages
            SET sender_name = ?,
                message_type = 'TEMPLATE',
                billing_category = ?,
                body = ?,
                template_name = ?,
                metadata_json = ?,
                delivery_status = ?
            WHERE id = ?`,
      args: [
        senderLabel,
        billingCat,
        params.bodyText || params.templateName,
        params.templateName,
        metadataJson,
        nextStatus,
        msgId,
      ],
    });
  }

  await conv.execute({
    sql: `UPDATE conversations
          SET last_message_preview = ?,
              last_message_at = ?,
              last_message_direction = 'OUTBOUND',
              last_message_status = ?,
              customer_id = COALESCE(customer_id, ?)
          WHERE id = ?`,
    args: [previewText, nowIso, deliveryStatus, resolvedCustomerId, convId],
  });

  await upsertSyncedContact({
    phone: normalizedPhone,
    name: params.customerName || undefined,
    source: isOrderUpdate ? "ORDER" : "MANUAL",
    lastContactedAt: nowIso,
  }).catch(() => {});

  if (!params.skipTemplateCountIncrement && params.templateName) {
    await mkt
      .execute({
        sql: `UPDATE templates SET sent_count = COALESCE(sent_count, 0) + 1 WHERE name = ?`,
        args: [params.templateName],
      })
      .catch(() => {});
  }

  socketHub.emit("message:new", {
    conversationId: convId,
    messageId: msgId,
    waMessageId: params.waMessageId || null,
    deliveryStatus,
    senderName: senderLabel,
    text: params.bodyText,
  });
  socketHub.emit("conversation:updated", { conversationId: convId });

  return { conversationId: convId, messageId: msgId };
}

async function postPlainTextFallback(params: {
  phoneNumberId: string;
  accessToken: string;
  recipientDigits: string;
  contextField: Record<string, unknown>;
  bodyText: string;
}): Promise<{ res: Response; data: any }> {
  const res = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(params.phoneNumberId)}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: params.recipientDigits,
        ...params.contextField,
        type: "text",
        text: { preview_url: true, body: params.bodyText },
      }),
      signal: AbortSignal.timeout(15000),
    }
  );
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

export function isWhatsAppServiceWindowOpen(
  windowExpiresAt: unknown,
  nowMs: number = Date.now()
): boolean {
  if (!windowExpiresAt) return false;
  const expMs = new Date(String(windowExpiresAt)).getTime();
  return Number.isFinite(expMs) && !Number.isNaN(expMs) && expMs > nowMs;
}

export async function sendWhatsAppCloudMessage(params: {
  toPhone: string;
  bodyText: string;
  templateName?: string;
  languageCode?: string;
  templateComponents?: Record<string, unknown>[];
  replyToWaMessageId?: string;
  interactive?: AcrioInteractive;
  image?: {
    url: string;
    caption?: string;
  };
  media?: OutboundWhatsAppMediaSpec;
  location?: {
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
  };
  ctaButton?: {
    label: string;
    url: string;
    footerText?: string;
  };
  simulateAsyncDelivery?: boolean;
  forceSandbox?: boolean;
  skipAutoChatRecord?: boolean;
  recordSenderName?: string;
  recordCustomerName?: string;
  isCustomerOrderUpdate?: boolean;
  skipTemplateCountIncrement?: boolean;
  recordBillingCategory?: "MARKETING" | "UTILITY" | "AUTHENTICATION";
  recordMetadata?: Record<string, unknown>;
}): Promise<OutboundWhatsAppSendResult> {
  const cfg = await loadMetaWhatsAppSetupConfig();

  const useSandbox =
    Boolean(params.forceSandbox) ||
    process.env.WHATSAPP_FORCE_SANDBOX === "1" ||
    process.env.WHATSAPP_FORCE_SANDBOX_FOR_TESTS === "1";
  const mode = useSandbox
    ? "SANDBOX_SIMULATOR"
    : String(cfg.mode || "SANDBOX_SIMULATOR");
  const phoneNumberId = String(cfg.phoneNumberId || "").trim();
  const accessToken = String(cfg.systemUserAccessToken || "").trim();
  const normalizedPhone = normalizeWhatsAppPhone(params.toPhone);
  const recipientDigits = (normalizedPhone || params.toPhone).replace(/\D/g, "");
  const formattedBody = params.templateName
    ? params.bodyText
    : formatWhatsAppOutboundText(params.bodyText);

  if (!recipientDigits || recipientDigits.length < 10) {
    return {
      ok: false,
      waMessageId: "",
      mode: mode === "LIVE_META_CLOUD" ? "LIVE_META_CLOUD" : "SANDBOX_SIMULATOR",
      deliveryStatus: "FAILED",
      error: "Invalid WhatsApp number.",
    };
  }

  // Enforce strict 24-hour customer service window check before any non-template message leaves the app.
  if (!params.templateName) {
    let windowExpiresAt: unknown = null;
    try {
      await ensureDatabasesBootstrapped();
      const conv = getRawLibSqlClient("conversations");
      const lookupPhone = normalizedPhone || params.toPhone;
      const suffix10 = recipientDigits.slice(-10);
      const winRes = await conv.execute({
        sql: `SELECT window_expires_at
              FROM conversations
              WHERE customer_phone = ?
                 OR (? != '' AND customer_phone LIKE '%' || ?)
              ORDER BY CASE WHEN customer_phone = ? THEN 0 ELSE 1 END,
                       COALESCE(window_expires_at, '') DESC
              LIMIT 1`,
        args: [lookupPhone, suffix10, suffix10, lookupPhone],
      });
      windowExpiresAt = winRes.rows[0]?.window_expires_at ?? null;
    } catch {
      windowExpiresAt = null;
    }
    if (!isWhatsAppServiceWindowOpen(windowExpiresAt)) {
      return {
        ok: false,
        waMessageId: "",
        mode: mode === "LIVE_META_CLOUD" ? "LIVE_META_CLOUD" : "SANDBOX_SIMULATOR",
        deliveryStatus: "FAILED",
        metaErrorCode: 131047,
        error:
          "24-hour WhatsApp chat window is closed. Send an approved template instead.",
      };
    }
  }

  if (mode === "LIVE_META_CLOUD" && phoneNumberId && accessToken) {
    try {
      const rawReplyWaId = String(params.replyToWaMessageId || "").trim();
      const validReplyWaId =
        rawReplyWaId &&
        !rawReplyWaId.startsWith("wamid.sandbox") &&
        !rawReplyWaId.startsWith("wamid.sim_") &&
        !rawReplyWaId.startsWith("sim_")
          ? rawReplyWaId
          : "";
      const contextField = validReplyWaId
        ? { context: { message_id: validReplyWaId } }
        : {};

      const ctaUrl = String(params.ctaButton?.url || "").trim();
      const ctaLabel = String(params.ctaButton?.label || "Track Order")
        .trim()
        .slice(0, 20);
      const hasInteractiveCta =
        !params.templateName && /^https?:\/\//i.test(ctaUrl) && Boolean(ctaLabel);
      const hasLocationPayload =
        !params.templateName &&
        !params.interactive &&
        Boolean(
          params.location &&
            Number.isFinite(params.location.latitude) &&
            Number.isFinite(params.location.longitude)
        );

      const resolvedMediaSpec: OutboundWhatsAppMediaSpec | null = params.media
        ? params.media
        : params.image?.url
        ? {
            type: "IMAGE",
            url: params.image.url,
            caption: params.image.caption,
          }
        : null;
      const mediaUrl = String(resolvedMediaSpec?.url || "").trim();
      const rawWaMediaId = String(resolvedMediaSpec?.waMediaId || "").trim();
      const validWaMediaId =
        rawWaMediaId &&
        !rawWaMediaId.startsWith("sim_") &&
        !rawWaMediaId.startsWith("local_")
          ? rawWaMediaId
          : "";
      const hasPublicMediaUrl = /^https?:\/\//i.test(mediaUrl) && !/localhost|127\.0\.0\.1/i.test(mediaUrl);
      const hasMediaPayload =
        !params.templateName &&
        !params.interactive &&
        Boolean(resolvedMediaSpec && (validWaMediaId || hasPublicMediaUrl));
      const rawMediaKind = String(resolvedMediaSpec?.type || "IMAGE").toLowerCase() as
        | "image"
        | "video"
        | "document"
        | "audio";
      const normalizedMediaMime = String(resolvedMediaSpec?.mimeType || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      // If an audio container (e.g. .m4a audio/mp4, audio/webm, audio/wav) is unreliable for Meta's `audio` type (Code 131053), send as `document` instead.
      const mediaKind: "image" | "video" | "document" | "audio" =
        rawMediaKind === "audio" &&
        (!normalizedMediaMime || !WHATSAPP_RELIABLE_NATIVE_AUDIO_MIMES.has(normalizedMediaMime))
          ? "document"
          : rawMediaKind;
      const mediaCaption = resolvedMediaSpec?.caption
        ? formatWhatsAppOutboundText(resolvedMediaSpec.caption)
        : formattedBody;
      const mediaRefObj: Record<string, unknown> = validWaMediaId
        ? { id: validWaMediaId }
        : { link: mediaUrl };
      if (mediaKind !== "audio" && mediaCaption) {
        mediaRefObj.caption = mediaCaption.slice(0, 1024);
      }
      if (mediaKind === "document") {
        const ext = normalizedMediaMime.split("/")[1] || "ogg";
        mediaRefObj.filename = (
          resolvedMediaSpec?.fileName || `voice-note.${ext}`
        ).slice(0, 240);
      }

      const payload = params.templateName
        ? {
            messaging_product: "whatsapp",
            to: recipientDigits,
            ...contextField,
            type: "template",
            template: {
              name: params.templateName,
              language: { code: params.languageCode || "en" },
              ...(params.templateComponents && params.templateComponents.length > 0
                ? { components: params.templateComponents }
                : {}),
            },
          }
        : hasMediaPayload
        ? {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: recipientDigits,
            ...contextField,
            type: mediaKind,
            [mediaKind]: mediaRefObj,
          }
        : params.interactive && !params.templateName
        ? {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: recipientDigits,
            ...contextField,
            type: "interactive",
            interactive: buildMetaInteractivePayload(params.interactive, formattedBody),
          }
        : hasLocationPayload && params.location
        ? {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: recipientDigits,
            ...contextField,
            type: "location",
            location: {
              latitude: params.location.latitude,
              longitude: params.location.longitude,
              ...(params.location.name
                ? { name: String(params.location.name).slice(0, 120) }
                : {}),
              ...(params.location.address
                ? { address: String(params.location.address).slice(0, 250) }
                : {}),
            },
          }
        : hasInteractiveCta
        ? {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: recipientDigits,
            ...contextField,
            type: "interactive",
            interactive: {
              type: "cta_url",
              body: { text: formattedBody },
              ...(params.ctaButton?.footerText
                ? { footer: { text: params.ctaButton.footerText.slice(0, 60) } }
                : {}),
              action: {
                name: "cta_url",
                parameters: {
                  display_text: ctaLabel,
                  url: ctaUrl,
                },
              },
            },
          }
        : {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: recipientDigits,
            ...contextField,
            type: "text",
            text: { preview_url: true, body: formattedBody },
          };

      let res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(15000),
        }
      );

      let data: any = await res.json().catch(() => ({}));
      if (!res.ok && hasMediaPayload && mediaKind === "audio" && res.status === 400) {
        const docExt = normalizedMediaMime.split("/")[1] || "ogg";
        const docRef: Record<string, unknown> = {
          ...(validWaMediaId ? { id: validWaMediaId } : { link: mediaUrl }),
          filename: (resolvedMediaSpec?.fileName || `voice-note.${docExt}`).slice(0, 240),
        };
        res = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              messaging_product: "whatsapp",
              recipient_type: "individual",
              to: recipientDigits,
              ...contextField,
              type: "document",
              document: docRef,
            }),
            signal: AbortSignal.timeout(15000),
          }
        );
        data = await res.json().catch(() => ({}));
      }
      if (!res.ok && hasMediaPayload && res.status === 400) {
        const fallbackBody =
          mediaCaption && mediaUrl
            ? `${mediaCaption}\n${mediaUrl}`
            : mediaCaption || mediaUrl || formattedBody;
        ({ res, data } = await postPlainTextFallback({
          phoneNumberId,
          accessToken,
          recipientDigits,
          contextField,
          bodyText: fallbackBody,
        }));
      }
      if (!res.ok && hasLocationPayload && params.location && res.status === 400) {
        const mapsFallbackUrl = `https://maps.google.com/?q=${params.location.latitude},${params.location.longitude}`;
        const fallbackBody =
          formattedBody ||
          `${params.location.name ? `*${params.location.name}*\n` : ""}${params.location.address ? `${params.location.address}\n` : ""}${mapsFallbackUrl}`;
        ({ res, data } = await postPlainTextFallback({
          phoneNumberId,
          accessToken,
          recipientDigits,
          contextField,
          bodyText: fallbackBody,
        }));
      }
      if (!res.ok && hasInteractiveCta && res.status === 400) {
        const fallbackBody = formattedBody.includes(ctaUrl)
          ? formattedBody
          : `${formattedBody}\n\n*${ctaLabel}:* ${ctaUrl}`;
        ({ res, data } = await postPlainTextFallback({
          phoneNumberId,
          accessToken,
          recipientDigits,
          contextField,
          bodyText: fallbackBody,
        }));
      }
      if (!res.ok && params.interactive && !params.templateName && res.status === 400) {
        console.warn(
          `[WA] Interactive send rejected (${data?.error?.code || ""}): ${data?.error?.message || ""}. Falling back to text.`
        );
        const textFallback = `${formattedBody}\n\n${describeInteractiveAsText(params.interactive)}\n\nReply with the option you prefer.`;
        ({ res, data } = await postPlainTextFallback({
          phoneNumberId,
          accessToken,
          recipientDigits,
          contextField,
          bodyText: textFallback,
        }));
      }
      if (!res.ok) {
        const metaCode = Number(data?.error?.code || 0) || undefined;
        const metaDetail = String(
          data?.error?.error_user_msg ||
            data?.error?.error_data?.details ||
            ""
        ).trim();
        const rawErr = String(data?.error?.message || `Meta HTTP ${res.status}`).trim();
        const combinedErr =
          metaDetail && !rawErr.includes(metaDetail)
            ? `${rawErr} (${metaDetail})`
            : rawErr;
        const isSpamOrRate =
          res.status === 429 ||
          [4, 368, 80007, 130429, 131048, 131049, 131056, 131031].includes(
            metaCode || 0
          );
        return {
          ok: false,
          waMessageId: "",
          mode: "LIVE_META_CLOUD",
          deliveryStatus: "FAILED",
          error: combinedErr,
          metaErrorCode: metaCode,
          isRateOrSpamBlock: isSpamOrRate,
        };
      }

      const waId =
        String(data?.messages?.[0]?.id || "") ||
        `wamid.live_${crypto.randomUUID().slice(0, 12)}`;
      let recorded: { conversationId: string; messageId: string } | null = null;
      if (params.templateName && !params.skipAutoChatRecord) {
        recorded = await recordOutboundTemplateInChat({
          toPhone: normalizedPhone || params.toPhone,
          templateName: params.templateName,
          bodyText: formattedBody,
          waMessageId: waId,
          deliveryStatus: "SENT",
          billingCategory: params.recordBillingCategory,
          senderName: params.recordSenderName,
          customerName: params.recordCustomerName,
          isCustomerOrderUpdate: params.isCustomerOrderUpdate,
          skipTemplateCountIncrement: params.skipTemplateCountIncrement,
          recordMetadata: params.recordMetadata,
        }).catch((err) => {
          console.error("[WA] recordOutboundTemplateInChat (LIVE_META_CLOUD) failed:", err);
          return null;
        });
      }
      return {
        ok: true,
        waMessageId: waId,
        mode: "LIVE_META_CLOUD",
        deliveryStatus: "SENT",
        recordedConversationId: recorded?.conversationId,
        recordedMessageId: recorded?.messageId,
      };
    } catch (err: any) {
      return {
        ok: false,
        waMessageId: "",
        mode: "LIVE_META_CLOUD",
        deliveryStatus: "FAILED",
        error: err?.message || "Meta Cloud network error",
      };
    }
  }

  const simulatedId = `wamid.sim_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const simDeliveryStatus = params.simulateAsyncDelivery ? "SENT" : "DELIVERED";
  let recorded: { conversationId: string; messageId: string } | null = null;
  if (params.templateName && !params.skipAutoChatRecord) {
    recorded = await recordOutboundTemplateInChat({
      toPhone: normalizedPhone || params.toPhone,
      templateName: params.templateName,
      bodyText: formattedBody,
      waMessageId: simulatedId,
      deliveryStatus: simDeliveryStatus,
      billingCategory: params.recordBillingCategory,
      senderName: params.recordSenderName,
      customerName: params.recordCustomerName,
      isCustomerOrderUpdate: params.isCustomerOrderUpdate,
      skipTemplateCountIncrement: params.skipTemplateCountIncrement,
      recordMetadata: params.recordMetadata,
    }).catch((err) => {
      console.error("[WA] recordOutboundTemplateInChat (SANDBOX_SIMULATOR) failed:", err);
      return null;
    });
  }
  return {
    ok: true,
    waMessageId: simulatedId,
    mode: "SANDBOX_SIMULATOR",
    deliveryStatus: simDeliveryStatus,
    recordedConversationId: recorded?.conversationId,
    recordedMessageId: recorded?.messageId,
  };
}
