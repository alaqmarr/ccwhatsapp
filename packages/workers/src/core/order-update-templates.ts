import crypto from "node:crypto";
import { formatInTimeZone } from "date-fns-tz";
import {
  recordOutboundTemplateInChat,
  sendWhatsAppCloudMessage,
} from "@cc/connections";
import {
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  getVerifiedLiveBrandAndTeamInfo,
  mapOrderStatusToFulfillment,
  normalizeOrderStatusStage,
  normalizeWhatsAppPhone,
  type OrderLifecycleStage,
  type OrderRecord,
} from "@cc/database";
import { socketHub } from "@cc/sockets";
import { recordDualPricingLedgerEntry } from "./billing-ledger";
import { scheduleSandboxDeliveryReceipt } from "./message-receipts";
import { APP_TIMEZONE } from "./time-ist";

export const ORDER_STAGE_TO_TEMPLATE_NAME: Record<OrderLifecycleStage, string> = {
  pending: "order_confirmed",
  new: "order_confirmed",
  "under cutting": "cc_production_started",
  "ready to ship": "cc_ready_for_dispatch",
  shipped: "cc_order_dispatched",
  delivered: "cc_delivery_review",
};

const SHIPMENT_STATUS_TO_STAGE: Record<string, OrderLifecycleStage> = {
  ORDER_CONFIRMED: "new",
  IN_PRODUCTION: "under cutting",
  READY_FOR_DISPATCH: "ready to ship",
  DISPATCHED: "shipped",
  IN_TRANSIT: "shipped",
  OUT_FOR_DELIVERY: "shipped",
  DELIVERED: "delivered",
};

const STAGE_DISPLAY_LABELS: Record<OrderLifecycleStage, string> = {
  pending: "Pending",
  new: "New",
  "under cutting": "Under Cutting",
  "ready to ship": "Ready to Ship",
  shipped: "Shipped",
  delivered: "Delivered",
};

const STAGE_TEMPLATE_SUMMARIES: Record<string, string> = {
  order_confirmed: "Order Confirmed (order details, amounts, dispatch date & manager)",
  cc_production_started: "Production Started (order initiated notification)",
  cc_ready_for_dispatch: "Ready for Dispatch (product, qty & balance amount)",
  cc_order_dispatched: "Order Dispatched (courier, tracking no, dispatch date & link)",
  cc_delivery_review: "Order Completed / Review (feedback link to rate.ccapl.cc)",
};

const DEFAULT_BODY_TEXT_BY_TEMPLATE: Record<string, string> = {
  order_confirmed:
    "Dear {{1}},\n\nThank you for choosing Classic Concepts Acrylic Pvt. Ltd. Your order has been successfully created.\n\nOrder Details\n* Order No.: {{2}}\n* Product: {{3}}\n* Quantity: {{4}}\n* Order Value: ₹{{5}}\n* Advance Received: ₹{{6}}\n* Balance: ₹{{7}}\n* Expected Dispatch: {{8}}\n\nRelationship Manager: {{9}}\nContact: {{10}}\n\nWe will keep you updated on the progress of your order through WhatsApp.",
  cc_production_started:
    "Dear {{1}},\n\nYour order #{{2}} has now been initiated for production.\n\nOur team is working on your order and will update you once it is ready for dispatch.",
  cc_ready_for_dispatch:
    "Dear {{1}},\n\nYour order has successfully completed production and quality checks and is now ready for dispatch.\n\nOrder Details\n* Product: {{2}}\n* Quantity: {{3}}\n* Balance Amount: ₹{{4}}",
  cc_order_dispatched:
    "Dear {{1}},\n\nYour order has been successfully dispatched.\n\nShipment Details\n* Courier / Transport: {{2}}\n* Tracking / LR No.: {{3}}\n* Dispatch Date: {{4}}\n* Tracking Link: {{5}}",
  cc_delivery_review:
    "Dear {{1}},\n\nWe hope your order has reached you safely and you are happy with your experience with Classic Concepts. We would appreciate your valuable feedback.",
};

function sanitizeMetaParam(raw: unknown, maxLen = 240, fallback = "-"): string {
  const cleaned = String(raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {4,}/g, " ")
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

function formatInrPlain(raw: unknown): string {
  const cleaned = String(raw ?? "")
    .replace(/[₹$,\s]/g, "")
    .trim();
  const num = Number(cleaned);
  if (Number.isFinite(num) && num >= 0) {
    return Math.round(num).toLocaleString("en-IN");
  }
  const fallback = sanitizeMetaParam(raw, 40, "0").replace(/^₹\s*/, "");
  return fallback || "0";
}

function formatOrderDateFriendly(
  raw: unknown,
  fallbackTodayIfEmpty = false,
  nowMs = Date.now()
): string {
  const trimmed = sanitizeMetaParam(raw, 60, "");
  if (!trimmed) {
    return fallbackTodayIfEmpty
      ? formatInTimeZone(new Date(nowMs), APP_TIMEZONE, "dd MMM yyyy")
      : "To be confirmed";
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = Date.parse(`${trimmed}T12:00:00+05:30`);
    if (Number.isFinite(parsed)) {
      return formatInTimeZone(new Date(parsed), APP_TIMEZONE, "dd MMM yyyy");
    }
  }
  return trimmed;
}

function extractCustomerFirstNameForOrder(custname: string): string {
  const cleaned = sanitizeMetaParam(custname, 80, "Customer");
  if (/^\+?\d[\d\s()-]{5,}$/.test(cleaned)) return "Customer";
  const first = cleaned.split(/[\s,(]+/)[0] || "Customer";
  return sanitizeMetaParam(first, 60, "Customer");
}

/**
 * Returns the canonical mapped WhatsApp Utility template info for any order stage
 * (`pending`, `new`, `under cutting`, `ready to ship`, `shipped`, `delivered`)
 * or shipment status (`ORDER_CONFIRMED`, `IN_PRODUCTION`, `READY_FOR_DISPATCH`, `DISPATCHED`, `DELIVERED`).
 */
export function getMappedTemplateForOrderStage(orderstatusOrShipment: string): {
  stageKey: OrderLifecycleStage;
  stageLabel: string;
  templateName: string;
  hasDynamicTrackButton: boolean;
  summary: string;
} {
  const upper = String(orderstatusOrShipment || "").trim().toUpperCase();
  const stageKey: OrderLifecycleStage =
    SHIPMENT_STATUS_TO_STAGE[upper] || normalizeOrderStatusStage(orderstatusOrShipment);
  const templateName = ORDER_STAGE_TO_TEMPLATE_NAME[stageKey] || "order_confirmed";
  return {
    stageKey,
    stageLabel: STAGE_DISPLAY_LABELS[stageKey] || "Order Update",
    templateName,
    hasDynamicTrackButton: templateName !== "cc_delivery_review",
    summary: STAGE_TEMPLATE_SUMMARIES[templateName] || "",
  };
}

/**
 * Builds the exact ordered Meta body parameters and dynamic URL button parameters
 * for the template mapped to an order's current stage.
 */
export function buildMappedOrderTemplatePayload(params: {
  order: OrderRecord;
  templateName?: string;
  templateBodyText?: string | null;
  salespersonPhone?: string | null;
  providerTrackingUrl?: string | null;
  providerName?: string | null;
  awbNumber?: string | null;
  nowMs?: number;
}): {
  templateName: string;
  stageKey: OrderLifecycleStage;
  bodyValues: string[];
  buttonUrlSuffix: string | null;
  templateComponents: Record<string, unknown>[];
  renderedText: string;
} {
  const mapped = getMappedTemplateForOrderStage(params.order.orderstatus);
  const templateName = params.templateName || mapped.templateName;
  const order = params.order;
  const nowMs = params.nowMs ?? Date.now();

  const firstName = extractCustomerFirstNameForOrder(order.custname);
  const orderNo = sanitizeMetaParam(order.orderno || order.orderNumber, 80, "Order");
  const productName = sanitizeMetaParam(
    order.itemname || order.itemsSummary,
    180,
    "Custom Acrylic Order"
  );
  const qtyText = sanitizeMetaParam(order.qty || order.quantity, 40, "1");
  const ordAmtText = formatInrPlain(order.ordamt || order.totalAmountInr);
  const paidAmtText = formatInrPlain(order.paidamt);
  const dueAmtText = formatInrPlain(order.dueamt);
  const dispatchDateText = formatOrderDateFriendly(
    order.dispatchdate,
    templateName === "cc_order_dispatched",
    nowMs
  );
  const managerName = sanitizeMetaParam(
    order.salesperson,
    80,
    "Classic Concepts Team"
  );
  const managerPhone = sanitizeMetaParam(
    params.salespersonPhone,
    30,
    "+91 73372 20568"
  );
  const courierText = sanitizeMetaParam(
    order.courierName || params.providerName,
    80,
    "Workshop Dispatch"
  );
  const awbText = sanitizeMetaParam(
    order.awbNo || params.awbNumber,
    80,
    orderNo
  );
  const fallbackTrackLink = `https://track.ccapl.cc/${encodeURIComponent(orderNo)}`;
  const trackingLinkText = sanitizeMetaParam(
    params.providerTrackingUrl,
    300,
    fallbackTrackLink
  );

  let bodyValues: string[];
  let buttonUrlSuffix: string | null = null;

  switch (templateName) {
    case "order_confirmed":
      bodyValues = [
        firstName,
        orderNo,
        productName,
        qtyText,
        ordAmtText,
        paidAmtText,
        dueAmtText,
        dispatchDateText,
        managerName,
        managerPhone,
      ];
      buttonUrlSuffix = encodeURIComponent(orderNo);
      break;
    case "cc_production_started":
      bodyValues = [firstName, orderNo];
      buttonUrlSuffix = encodeURIComponent(orderNo);
      break;
    case "cc_ready_for_dispatch":
      bodyValues = [firstName, productName, qtyText, dueAmtText];
      buttonUrlSuffix = encodeURIComponent(orderNo);
      break;
    case "cc_order_dispatched":
      bodyValues = [
        firstName,
        courierText,
        awbText,
        dispatchDateText,
        trackingLinkText,
      ];
      buttonUrlSuffix = encodeURIComponent(orderNo);
      break;
    case "cc_delivery_review":
    default:
      bodyValues = [firstName];
      buttonUrlSuffix = null;
      break;
  }

  const templateComponents: Record<string, unknown>[] = [
    {
      type: "body",
      parameters: bodyValues.map((text) => ({ type: "text", text })),
    },
  ];
  if (buttonUrlSuffix) {
    templateComponents.push({
      type: "button",
      sub_type: "url",
      index: "0",
      parameters: [{ type: "text", text: buttonUrlSuffix }],
    });
  }

  const rawBody =
    String(params.templateBodyText || "").trim() ||
    DEFAULT_BODY_TEXT_BY_TEMPLATE[templateName] ||
    "";
  const renderedText = rawBody.replace(/\{\{(\d+)\}\}/g, (_m, idxStr) => {
    const idx = Number(idxStr) - 1;
    return bodyValues[idx] !== undefined ? bodyValues[idx]! : `{{${idxStr}}}`;
  });

  return {
    templateName,
    stageKey: mapped.stageKey,
    bodyValues,
    buttonUrlSuffix,
    templateComponents,
    renderedText,
  };
}

/**
 * Looks up a salesperson's personal phone number from the Classic Concepts directory
 * (or internal staff accounts), avoiding shared office numbers.
 */
export async function resolveSalespersonPhoneForOrder(
  salespersonName: string
): Promise<string> {
  const clean = sanitizeMetaParam(salespersonName, 80, "");
  if (!clean) return "+91 73372 20568";

  const shared = new Set(["7337220568", "7901650662", "7901650663"]);
  const targetLower = clean.toLowerCase();
  const targetFirst = targetLower.split(/\s+/)[0] || targetLower;

  try {
    const info = await Promise.race([
      getVerifiedLiveBrandAndTeamInfo().catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    const members = info?.teamMembers || [];
    const exactMatch = members.find(
      (m) => m.name.trim().toLowerCase() === targetLower && m.phone
    );
    const partialMatch =
      exactMatch ||
      members.find((m) => {
        const ml = m.name.trim().toLowerCase();
        const mFirst = ml.split(/\s+/)[0] || ml;
        return (
          Boolean(m.phone) &&
          (ml.includes(targetLower) ||
            targetLower.includes(ml) ||
            (targetFirst.length >= 3 && mFirst === targetFirst))
        );
      });
    if (partialMatch?.phone) {
      const digits = partialMatch.phone.replace(/\D/g, "").slice(-10);
      if (digits.length === 10 && !shared.has(digits)) {
        return partialMatch.phone.trim();
      }
    }
  } catch {
    // ignore brand info lookup error
  }

  try {
    const auth = getRawLibSqlClient("core_auth");
    const staffRes = await auth.execute(
      `SELECT name, whatsapp_number FROM users WHERE status = 'ACTIVE' AND whatsapp_number IS NOT NULL`
    );
    for (const r of staffRes.rows) {
      const n = String(r.name || "").trim().toLowerCase();
      const nFirst = n.split(/\s+/)[0] || n;
      if (
        n === targetLower ||
        n.includes(targetLower) ||
        (targetFirst.length >= 3 && nFirst === targetFirst)
      ) {
        const wa = String(r.whatsapp_number || "").trim();
        const digits = wa.replace(/\D/g, "").slice(-10);
        if (digits.length === 10 && !shared.has(digits)) {
          return wa;
        }
      }
    }
  } catch {
    // ignore auth lookup error
  }

  return "+91 73372 20568";
}

/**
 * Automatically sends the WhatsApp Utility template mapped to `order.orderstatus`
 * whenever the mapped template is APPROVED in `marketing.templates`.
 * Enforces per-(orderno, templateName) idempotency unless `forceResend` is true.
 */
export async function dispatchMappedOrderUpdateTemplate(params: {
  order: OrderRecord;
  triggerSource: string;
  actorName?: string;
  forceResend?: boolean;
  overrideTemplateName?: string;
}): Promise<{
  ok: boolean;
  sent: boolean;
  templateName: string;
  stageKey: OrderLifecycleStage;
  skippedReason?: string;
  conversationId?: string;
  messageId?: string;
  waMessageId?: string;
  error?: string;
}> {
  await ensureDatabasesBootstrapped();
  const mapped = getMappedTemplateForOrderStage(params.order.orderstatus);
  const templateName = params.overrideTemplateName || mapped.templateName;

  const mkt = getRawLibSqlClient("marketing");
  const tplRes = await mkt
    .execute({
      sql: `SELECT name, language, category, approval_status, body_text, buttons_json
            FROM templates
            WHERE name = ?
            LIMIT 1`,
      args: [templateName],
    })
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));

  const tplRow = tplRes.rows[0];
  if (!tplRow || String(tplRow.approval_status || "").toUpperCase() !== "APPROVED") {
    return {
      ok: true,
      sent: false,
      templateName,
      stageKey: mapped.stageKey,
      skippedReason: "template_not_approved",
    };
  }

  const normalizedPhone = normalizeWhatsAppPhone(
    params.order.customerPhone || params.order.custmobile
  );
  if (!normalizedPhone) {
    return {
      ok: false,
      sent: false,
      templateName,
      stageKey: mapped.stageKey,
      skippedReason: "invalid_phone",
      error: "Customer phone number is missing or invalid.",
    };
  }

  const conv = getRawLibSqlClient("conversations");
  const crm = getRawLibSqlClient("crm_orders");
  const orderUpdateKey = `${String(params.order.orderno || params.order.orderNumber || params.order.id)
    .trim()
    .toUpperCase()}:${templateName}`;

  if (!params.forceResend) {
    const dupWindowIso = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
    const dupCheck = await conv
      .execute({
        sql: `SELECT id, wa_message_id FROM messages
              WHERE direction = 'OUTBOUND'
                AND message_type = 'TEMPLATE'
                AND template_name = ?
                AND created_at >= ?
                AND metadata_json LIKE ?
              LIMIT 1`,
        args: [templateName, dupWindowIso, `%"orderUpdateKey":"${orderUpdateKey}"%`],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    if (dupCheck.rows[0]) {
      return {
        ok: true,
        sent: false,
        templateName,
        stageKey: mapped.stageKey,
        skippedReason: "already_sent_for_stage",
      };
    }
  }

  const trkRes = await crm
    .execute({
      sql: `SELECT provider_name, awb_number, provider_tracking_url
            FROM order_trackings
            WHERE LOWER(order_id) = LOWER(?)
            LIMIT 1`,
      args: [params.order.orderno || params.order.orderNumber],
    })
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const trkRow = trkRes.rows[0];

  const salespersonPhone =
    templateName === "order_confirmed"
      ? await resolveSalespersonPhoneForOrder(params.order.salesperson)
      : null;

  const built = buildMappedOrderTemplatePayload({
    order: params.order,
    templateName,
    templateBodyText: tplRow.body_text ? String(tplRow.body_text) : null,
    salespersonPhone,
    providerName: trkRow?.provider_name ? String(trkRow.provider_name) : null,
    awbNumber: trkRow?.awb_number ? String(trkRow.awb_number) : null,
    providerTrackingUrl: trkRow?.provider_tracking_url
      ? String(trkRow.provider_tracking_url)
      : null,
  });

  const actorLabel = sanitizeMetaParam(params.actorName, 60, "Order Updates");
  const orderRecordMetadata: Record<string, unknown> = {
    orderUpdateKey,
    orderId: params.order.id,
    orderno: params.order.orderno,
    orderStage: mapped.stageKey,
    triggerSource: params.triggerSource,
    ...(built.buttonUrlSuffix ? { buttonUrlSuffix: built.buttonUrlSuffix } : {}),
  };
  const sendRes = await sendWhatsAppCloudMessage({
    toPhone: normalizedPhone,
    bodyText: built.renderedText,
    templateName,
    languageCode: String(tplRow.language || "en"),
    templateComponents: built.templateComponents,
    simulateAsyncDelivery: true,
    recordBillingCategory: "UTILITY",
    recordSenderName: actorLabel,
    recordCustomerName: params.order.custname,
    isCustomerOrderUpdate: true,
    recordMetadata: orderRecordMetadata,
  });

  if (!sendRes.ok) {
    await crm
      .execute({
        sql: `UPDATE customer_orders SET msgstatus = 'failed', updated_at = ? WHERE id = ?`,
        args: [new Date().toISOString(), params.order.id],
      })
      .catch(() => {});
    return {
      ok: false,
      sent: false,
      templateName,
      stageKey: mapped.stageKey,
      waMessageId: sendRes.waMessageId,
      error: sendRes.error || "Could not deliver mapped order WhatsApp template.",
    };
  }

  let recordedConvId = sendRes.recordedConversationId || "";
  let recordedMsgId = sendRes.recordedMessageId || "";

  if ((!recordedConvId || !recordedMsgId) && sendRes.waMessageId) {
    const savedMsgRes = await conv
      .execute({
        sql: `SELECT id, conversation_id FROM messages WHERE wa_message_id = ? LIMIT 1`,
        args: [sendRes.waMessageId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const savedMsg = savedMsgRes.rows[0];
    if (savedMsg?.id && savedMsg?.conversation_id) {
      recordedMsgId = String(savedMsg.id);
      recordedConvId = String(savedMsg.conversation_id);
    }
  }

  if (!recordedConvId || !recordedMsgId) {
    const fallbackRecord = await recordOutboundTemplateInChat({
      toPhone: normalizedPhone,
      templateName,
      bodyText: built.renderedText,
      waMessageId: sendRes.waMessageId || "",
      deliveryStatus: sendRes.deliveryStatus || "SENT",
      billingCategory: "UTILITY",
      senderName: actorLabel,
      customerName: params.order.custname,
      isCustomerOrderUpdate: true,
      recordMetadata: orderRecordMetadata,
    }).catch((err) => {
      console.error("[Orders] Fallback recordOutboundTemplateInChat failed:", err);
      return null;
    });
    if (fallbackRecord) {
      recordedConvId = fallbackRecord.conversationId;
      recordedMsgId = fallbackRecord.messageId;
    }
  }

  if (recordedMsgId && recordedConvId) {
    await recordDualPricingLedgerEntry({
      messageId: recordedMsgId,
      conversationId: recordedConvId,
      customerPhone: normalizedPhone,
      category: "UTILITY",
      staffName: actorLabel,
      deliveryMode: sendRes.mode,
    }).catch(() => {});

    if (sendRes.mode === "SANDBOX_SIMULATOR" && sendRes.waMessageId) {
      scheduleSandboxDeliveryReceipt({
        conversationId: recordedConvId,
        messageId: recordedMsgId,
        waMessageId: sendRes.waMessageId,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const shouldPromotePendingToNew =
    templateName === "order_confirmed" &&
    normalizeOrderStatusStage(params.order.orderstatus) === "pending";

  if (shouldPromotePendingToNew) {
    await crm
      .execute({
        sql: `UPDATE customer_orders
              SET msgstatus = 'sent',
                  orderstatus = 'new',
                  fulfillment_status = ?,
                  updated_at = ?
              WHERE id = ?`,
        args: [mapOrderStatusToFulfillment("new"), nowIso, params.order.id],
      })
      .catch(() => {});
  } else {
    await crm
      .execute({
        sql: `UPDATE customer_orders
              SET msgstatus = 'sent',
                  updated_at = ?
              WHERE id = ?`,
        args: [nowIso, params.order.id],
      })
      .catch(() => {});
  }

  // Log order update into crm_orders.customer_relations for Customer 360 / Inbox drawer timeline
  const resolvedCustomerId =
    String(params.order.customerId || "").trim() ||
    (await crm
      .execute({
        sql: `SELECT id FROM customers WHERE phone = ? LIMIT 1`,
        args: [normalizedPhone],
      })
      .then((r) => (r.rows[0]?.id ? String(r.rows[0].id) : ""))
      .catch(() => "")) ||
    `cust_${normalizedPhone.replace(/\D/g, "").slice(-10)}`;

  await crm
    .execute({
      sql: `INSERT INTO customer_relations (
        id, customer_id, customer_phone, relation_type, summary, handled_by, occurred_at
      ) VALUES (?, ?, ?, 'ORDER_UPDATE', ?, ?, ?)`,
      args: [
        `rel_${crypto.randomUUID().slice(0, 10)}`,
        resolvedCustomerId,
        normalizedPhone,
        `Sent WhatsApp order update (${mapped.stageLabel}) for order ${
          params.order.orderno || params.order.orderNumber
        } using ${templateName}`,
        actorLabel,
        nowIso,
      ],
    })
    .catch((err) => {
      console.error("[Orders] Failed to record customer_relations entry:", err);
    });

  socketHub.emit("order:updated", {
    orderId: params.order.id,
    orderno: params.order.orderno,
  });

  return {
    ok: true,
    sent: true,
    templateName,
    stageKey: shouldPromotePendingToNew ? "new" : mapped.stageKey,
    conversationId: recordedConvId || undefined,
    messageId: recordedMsgId || undefined,
    waMessageId: sendRes.waMessageId,
  };
}
