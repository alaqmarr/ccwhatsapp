import crypto from "node:crypto";
import { normalizeWhatsAppPhone, upsertSyncedContact } from "./contacts-sync";
import { isPostgresDatabaseActive, resolveMonorepoRoot } from "./env-config";
import { getRawLibSqlClient } from "./handles";
import {
  SHIPPING_PROVIDERS,
  inferOrderBrand,
  upsertOrderTracking,
  type ShipmentStatus,
} from "./orders-tracking";

export const ORDER_LIFECYCLE_STAGES = [
  "pending",
  "new",
  "under cutting",
  "ready to ship",
  "shipped",
  "delivered",
] as const;

export type OrderLifecycleStage = (typeof ORDER_LIFECYCLE_STAGES)[number];

export interface ExternalOrderSchema {
  id: number;
  orderno: string;
  custname: string;
  custmobile: string;
  itemname: string;
  qty: string;
  ordamt: string;
  paidamt: string;
  dueamt: string;
  salesperson: string;
  dispatchdate: string;
  orderstatus: string;
  msgstatus: string;
  courierName?: string;
  awbNo?: string;
}

export interface OrderRecord {
  id: string;
  externalOrderId: number | null;
  orderNumber: string;
  orderno: string;
  customerId: string;
  customerPhone: string;
  custname: string;
  custmobile: string;
  itemsSummary: string;
  itemname: string;
  quantity: number;
  qty: string;
  totalAmountInr: number;
  ordamt: string;
  paidamt: string;
  dueamt: string;
  salesperson: string;
  dispatchdate: string;
  orderstatus: string;
  msgstatus: string;
  courierName: string;
  awbNo: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  source: string;
  orderedAt: string;
  updatedAt: string;
  conversationId: string | null;
}

export interface QuotationRecord {
  id: string;
  externalQuotationId: string;
  quotationNo: string;
  quotationLink: string;
  custname: string;
  custmobile: string;
  customerPhone: string;
  customerId: string | null;
  conversationId: string | null;
  amount: string;
  salesperson: string;
  notes: string;
  msgstatus: string;
  lastSentAt: string | null;
  lastSentBy: string | null;
  source: string;
  createdAt: string;
  updatedAt: string;
}

const DEFAULT_EXTERNAL_ORDERS_API_KEY = "cc_orders_live_8f42a9c1e7b04d65";
const SETUP_STATE_KEY = "external_orders_api_config";

export async function getOrCreateExternalOrdersApiConfig(): Promise<{
  apiKey: string;
  source: "env" | "database" | "default";
  updatedAt: string;
  updatedBy: string;
}> {
  resolveMonorepoRoot();

  const auth = getRawLibSqlClient("core_auth");
  const existing = await auth
    .execute({
      sql: `SELECT value_json, updated_at FROM setup_state WHERE key = ? LIMIT 1`,
      args: [SETUP_STATE_KEY],
    })
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));

  let dbRecord: {
    apiKey: string;
    updatedAt: string;
    updatedBy: string;
    isRotated: boolean;
  } | null = null;
  if (existing.rows[0]) {
    try {
      const parsed = JSON.parse(String(existing.rows[0].value_json || "{}"));
      const savedKey = String(parsed.apiKey || "").trim();
      const updatedBy = String(parsed.updatedBy || "System").trim();
      if (savedKey) {
        dbRecord = {
          apiKey: savedKey,
          updatedAt: String(existing.rows[0].updated_at || parsed.updatedAt || ""),
          updatedBy,
          isRotated:
            savedKey !== DEFAULT_EXTERNAL_ORDERS_API_KEY ||
            (updatedBy !== "" && updatedBy !== "System Default"),
        };
      }
    } catch {
      // Fall through to env / seed default key
    }
  }

  if (dbRecord?.isRotated) {
    return {
      apiKey: dbRecord.apiKey,
      source: "database",
      updatedAt: dbRecord.updatedAt,
      updatedBy: dbRecord.updatedBy,
    };
  }

  const envKey = (
    process.env.CC_EXTERNAL_API_KEY ||
    process.env.EXTERNAL_ORDERS_API_KEY ||
    ""
  ).trim();
  if (envKey) {
    return {
      apiKey: envKey,
      source: "env",
      updatedAt: new Date().toISOString(),
      updatedBy: "Environment Variable",
    };
  }

  if (dbRecord) {
    return {
      apiKey: dbRecord.apiKey,
      source: "database",
      updatedAt: dbRecord.updatedAt,
      updatedBy: dbRecord.updatedBy,
    };
  }

  const nowIso = new Date().toISOString();
  await auth
    .execute({
      sql: `INSERT INTO setup_state (key, value_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT (key) DO UPDATE SET
              value_json = excluded.value_json,
              updated_at = excluded.updated_at`,
      args: [
        SETUP_STATE_KEY,
        JSON.stringify({
          apiKey: DEFAULT_EXTERNAL_ORDERS_API_KEY,
          updatedBy: "System Default",
          updatedAt: nowIso,
        }),
        nowIso,
      ],
    })
    .catch(() => {});

  return {
    apiKey: DEFAULT_EXTERNAL_ORDERS_API_KEY,
    source: "default",
    updatedAt: nowIso,
    updatedBy: "System Default",
  };
}

export async function rotateExternalOrdersApiKey(
  actorName: string
): Promise<{ apiKey: string; updatedAt: string }> {
  const newKey = `cc_ord_${crypto.randomBytes(18).toString("hex")}`;
  const nowIso = new Date().toISOString();
  const auth = getRawLibSqlClient("core_auth");
  await auth.execute({
    sql: `INSERT INTO setup_state (key, value_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT (key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at`,
    args: [
      SETUP_STATE_KEY,
      JSON.stringify({
        apiKey: newKey,
        updatedBy: actorName || "Admin",
        updatedAt: nowIso,
      }),
      nowIso,
    ],
  });
  return { apiKey: newKey, updatedAt: nowIso };
}

export async function verifyExternalOrdersApiKey(
  candidateKey: string | null | undefined
): Promise<boolean> {
  const clean = String(candidateKey || "").trim();
  if (!clean) return false;
  const cfg = await getOrCreateExternalOrdersApiConfig();
  const a = Buffer.from(clean, "utf8");
  const b = Buffer.from(cfg.apiKey, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function extractExternalApiKeyFromHeaders(headers: Headers): string {
  const direct =
    headers.get("x-api-key") ||
    headers.get("x-cc-api-key") ||
    "";
  if (direct.trim()) return direct.trim();
  const authHeader = headers.get("authorization") || headers.get("Authorization") || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  return "";
}

export function parseMoneyNumber(raw: unknown): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  const cleaned = String(raw ?? "")
    .replace(/,/g, "")
    .replace(/[^\d.-]/g, "");
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

export function parseQtyInteger(raw: unknown): number {
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 1;
  const match = String(raw ?? "").match(/\d+/);
  if (!match) return 1;
  const n = Number.parseInt(match[0], 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

export function normalizeOrderStatusStage(raw: unknown): string {
  const clean = String(raw ?? "").trim().toLowerCase().replace(/[_-]+/g, " ");
  if (!clean) return "pending";
  if (clean === "pending" || clean.includes("await")) return "pending";
  if (clean === "new" || clean === "confirmed" || clean === "order confirmed") return "new";
  if (clean.includes("cut") || clean.includes("production") || clean.includes("making")) {
    return "under cutting";
  }
  if (clean.includes("ready")) return "ready to ship";
  if (clean.includes("shipped") || clean.includes("dispatch") || clean.includes("transit")) {
    return "shipped";
  }
  if (clean.includes("deliver")) return "delivered";
  return clean;
}

export function derivePaymentStatus(ordamtRaw: unknown, paidamtRaw: unknown, dueamtRaw: unknown): string {
  const ord = parseMoneyNumber(ordamtRaw);
  const paid = parseMoneyNumber(paidamtRaw);
  const due = parseMoneyNumber(dueamtRaw);
  if (due <= 0 && (ord > 0 || paid > 0)) return "PAID";
  if (paid > 0 && due > 0) return "ADVANCE_PAID";
  return "PENDING";
}

export function mapOrderStatusToFulfillment(orderstatus: string): string {
  const norm = normalizeOrderStatusStage(orderstatus);
  switch (norm) {
    case "delivered":
      return "DELIVERED";
    case "shipped":
      return "DISPATCHED";
    case "ready to ship":
      return "READY_TO_SHIP";
    case "under cutting":
      return "UNDER_CUTTING";
    case "new":
      return "NEW";
    default:
      return "PENDING";
  }
}

export function mapOrderStatusToShipment(orderstatus: string): ShipmentStatus {
  const norm = normalizeOrderStatusStage(orderstatus);
  switch (norm) {
    case "delivered":
      return "DELIVERED";
    case "shipped":
      return "DISPATCHED";
    case "ready to ship":
      return "READY_FOR_DISPATCH";
    case "under cutting":
      return "IN_PRODUCTION";
    default:
      return "ORDER_CONFIRMED";
  }
}

export function matchShippingProviderCode(courierName: string): {
  providerCode: string;
  providerName: string;
} {
  const trimmed = String(courierName || "").trim();
  if (!trimmed) {
    return { providerCode: "WORKSHOP", providerName: "Workshop Dispatch" };
  }
  const lower = trimmed.toLowerCase();
  const compact = lower.replace(/[^a-z0-9]/g, "");
  for (const p of SHIPPING_PROVIDERS) {
    if (p.code === "CUSTOM") continue;
    const pCode = p.code.toLowerCase();
    const pName = p.name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (compact === pCode || compact.includes(pCode) || pName.includes(compact) || compact.includes(pName)) {
      return { providerCode: p.code, providerName: p.name };
    }
  }
  return { providerCode: "CUSTOM", providerName: trimmed };
}

function mapOrderRow(
  row: Record<string, unknown>,
  conversationByPhone?: Map<string, string>
): OrderRecord {
  const phone = String(row.customer_phone || "");
  const orderNumber = String(row.order_number || "");
  const orderno = String(row.orderno || orderNumber);
  const custname = String(row.custname || "");
  const custmobile = String(row.custmobile || phone);
  const itemname = String(row.itemname || row.items_summary || "");
  const qty = String(row.qty || row.quantity || "1");
  const ordamt = String(row.ordamt || row.total_amount_inr || "0");
  const paidamt = String(row.paidamt || "0");
  const dueamt = String(row.dueamt || "0");

  const phoneDigits = phone.replace(/\D/g, "");
  const phoneSuffix = phoneDigits.length >= 10 ? phoneDigits.slice(-10) : "";
  const normalized = normalizeWhatsAppPhone(phone);
  const resolvedConvId =
    conversationByPhone?.get(phone) ||
    (normalized ? conversationByPhone?.get(normalized) : undefined) ||
    (phoneSuffix ? conversationByPhone?.get(`suffix:${phoneSuffix}`) : undefined) ||
    null;

  return {
    id: String(row.id),
    externalOrderId:
      row.external_order_id !== null && row.external_order_id !== undefined
        ? Number(row.external_order_id)
        : null,
    orderNumber,
    orderno,
    customerId: String(row.customer_id || ""),
    customerPhone: phone,
    custname,
    custmobile,
    itemsSummary: String(row.items_summary || itemname),
    itemname,
    quantity: Number(row.quantity ?? parseQtyInteger(qty)),
    qty,
    totalAmountInr: Number(row.total_amount_inr ?? parseMoneyNumber(ordamt)),
    ordamt,
    paidamt,
    dueamt,
    salesperson: String(row.salesperson || ""),
    dispatchdate: String(row.dispatchdate || ""),
    orderstatus: String(row.orderstatus || "pending"),
    msgstatus: String(row.msgstatus || "pending"),
    courierName: String(row.courier_name || ""),
    awbNo: String(row.awb_no || ""),
    paymentStatus: String(row.payment_status || "PENDING"),
    fulfillmentStatus: String(row.fulfillment_status || "PENDING"),
    source: String(row.source || "EXTERNAL_API"),
    orderedAt: String(row.ordered_at || ""),
    updatedAt: String(row.updated_at || row.ordered_at || ""),
    conversationId: resolvedConvId,
  };
}

function mapQuotationRow(row: Record<string, unknown>): QuotationRecord {
  return {
    id: String(row.id),
    externalQuotationId: String(row.external_quotation_id || ""),
    quotationNo: String(row.quotation_no || ""),
    quotationLink: String(row.quotation_link || ""),
    custname: String(row.custname || ""),
    custmobile: String(row.custmobile || ""),
    customerPhone: String(row.customer_phone || ""),
    customerId: row.customer_id ? String(row.customer_id) : null,
    conversationId: row.conversation_id ? String(row.conversation_id) : null,
    amount: String(row.amount || ""),
    salesperson: String(row.salesperson || ""),
    notes: String(row.notes || ""),
    msgstatus: String(row.msgstatus || "pending"),
    lastSentAt: row.last_sent_at ? String(row.last_sent_at) : null,
    lastSentBy: row.last_sent_by ? String(row.last_sent_by) : null,
    source: String(row.source || "EXTERNAL_API"),
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
  };
}

async function syncCustomerAndAggregates(params: {
  phone: string;
  name: string;
  nowIso: string;
}): Promise<{ customerId: string; conversationId: string | null }> {
  const crm = getRawLibSqlClient("crm_orders");
  const conv = getRawLibSqlClient("conversations");

  const convDigits = params.phone.replace(/\D/g, "");
  const convSuffix = convDigits.length >= 10 ? convDigits.slice(-10) : "";

  const [custRes, aggRes, exactConvRes] = await Promise.all([
    crm.execute({
      sql: `SELECT id, name FROM customers WHERE phone = ? LIMIT 1`,
      args: [params.phone],
    }),
    crm.execute({
      sql: `SELECT COUNT(*) as cnt, COALESCE(SUM(total_amount_inr), 0) as ltv
            FROM customer_orders
            WHERE customer_phone = ?`,
      args: [params.phone],
    }),
    conv
      .execute({
        sql: `SELECT id FROM conversations WHERE customer_phone = ? LIMIT 1`,
        args: [params.phone],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] })),
  ]);

  let convRes = exactConvRes;
  if (!convRes.rows[0] && convSuffix) {
    const sql = isPostgresDatabaseActive()
      ? `SELECT id
         FROM conversations
         WHERE RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10) = ?
         LIMIT 1`
      : `SELECT id
         FROM conversations
         WHERE REPLACE(REPLACE(REPLACE(REPLACE(customer_phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE ?
         LIMIT 1`;
    convRes = await conv
      .execute({
        sql,
        args: [isPostgresDatabaseActive() ? convSuffix : `%${convSuffix}`],
      })
      .catch(() => exactConvRes);
  }

  const totalOrdersCount = Number(aggRes.rows[0]?.cnt ?? 0);
  const lifetimeValueInr = Number(aggRes.rows[0]?.ltv ?? 0);
  let customerId = custRes.rows[0]
    ? String(custRes.rows[0].id)
    : `cust_${crypto.randomUUID().slice(0, 8)}`;

  if (custRes.rows[0]) {
    await crm.execute({
      sql: `UPDATE customers
            SET name = COALESCE(NULLIF(?, ''), name),
                total_orders_count = ?,
                lifetime_value_inr = ?,
                last_interaction_at = ?
            WHERE id = ?`,
      args: [
        params.name.trim(),
        totalOrdersCount,
        lifetimeValueInr,
        params.nowIso,
        customerId,
      ],
    });
  } else {
    await crm.execute({
      sql: `INSERT OR IGNORE INTO customers (
        id, phone, name, organization_type, acrio_segment, tags_json,
        lifetime_value_inr, total_orders_count, opt_in_marketing, notes,
        last_interaction_at, created_at
      ) VALUES (?, ?, ?, 'Business', 'Order Customer', '[]', ?, ?, 1, '', ?, ?)`,
      args: [
        customerId,
        params.phone,
        params.name.trim() || params.phone,
        lifetimeValueInr,
        totalOrdersCount,
        params.nowIso,
        params.nowIso,
      ],
    });
    const recheck = await crm.execute({
      sql: `SELECT id FROM customers WHERE phone = ? LIMIT 1`,
      args: [params.phone],
    });
    if (recheck.rows[0]) {
      customerId = String(recheck.rows[0].id);
    }
  }

  const stage =
    lifetimeValueInr >= 50000 || totalOrdersCount >= 3
      ? "VIP"
      : totalOrdersCount >= 2
      ? "REPEAT_BUYER"
      : totalOrdersCount >= 1
      ? "CUSTOMER"
      : "QUOTED";

  await upsertSyncedContact({
    phone: params.phone,
    name: params.name.trim() || params.phone,
    source: "ORDER",
    stage,
    lifetimeValueInr,
    totalOrdersCount,
    lastContactedAt: params.nowIso,
  }).catch(() => {});

  return {
    customerId,
    conversationId: convRes.rows[0] ? String(convRes.rows[0].id) : null,
  };
}

async function syncOrderTrackingIfPresent(order: OrderRecord): Promise<void> {
  const hasCourierOrAwb = Boolean(order.awbNo.trim() || order.courierName.trim());
  const provider = hasCourierOrAwb
    ? matchShippingProviderCode(order.courierName)
    : { providerCode: "WORKSHOP", providerName: "Workshop Fulfillment" };

  await upsertOrderTracking({
    orderId: order.orderno || order.orderNumber,
    externalOrderId: order.externalOrderId,
    brand: inferOrderBrand(order.orderno || order.orderNumber, null, order.itemname),
    customerName: order.custname,
    customerPhone: order.custmobile || order.customerPhone,
    conversationId: order.conversationId,
    itemsSummary: order.itemname || order.itemsSummary,
    qty: order.qty,
    ordamt: order.ordamt,
    paidamt: order.paidamt,
    dueamt: order.dueamt,
    salesperson: order.salesperson,
    dispatchdate: order.dispatchdate,
    orderstatus: order.orderstatus,
    msgstatus: order.msgstatus,
    courierName: order.courierName,
    providerCode: provider.providerCode,
    providerName: provider.providerName,
    awbNumber: order.awbNo,
    shipmentStatus: mapOrderStatusToShipment(order.orderstatus),
    estimatedDelivery: order.dispatchdate,
    createdByName: order.salesperson || "Orders API",
  }).catch(() => {});
}

export async function insertExternalOrder(
  rawBody: Record<string, unknown>,
  source: "EXTERNAL_API" | "MANUAL" = "EXTERNAL_API"
): Promise<{
  ok: boolean;
  status: number;
  action?: "inserted" | "updated";
  order?: OrderRecord;
  error?: string;
}> {
  const crm = getRawLibSqlClient("crm_orders");
  const nowIso = new Date().toISOString();

  let externalOrderId: number | null = null;
  if (rawBody.id !== undefined && rawBody.id !== null && String(rawBody.id).trim() !== "") {
    const parsedId = Number(rawBody.id);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      return {
        ok: false,
        status: 400,
        error: "Field 'id' must be a positive whole number (e.g. 1042).",
      };
    }
    externalOrderId = parsedId;
  }

  const orderno = String(rawBody.orderno ?? rawBody.orderNo ?? rawBody.order_no ?? "").trim();
  const custname = String(rawBody.custname ?? rawBody.customerName ?? rawBody.customer_name ?? "").trim();
  const rawMobile = String(rawBody.custmobile ?? rawBody.customerPhone ?? rawBody.phone ?? "").trim();
  const itemname = String(rawBody.itemname ?? rawBody.itemName ?? rawBody.itemsSummary ?? "").trim();
  const qty = String(rawBody.qty ?? "1").trim() || "1";
  const ordamt = String(rawBody.ordamt ?? "0").trim() || "0";
  const paidamt = String(rawBody.paidamt ?? "0").trim() || "0";
  const dueamt = String(rawBody.dueamt ?? "0").trim() || "0";
  const salesperson = String(rawBody.salesperson ?? "").trim();
  const dispatchdate = String(rawBody.dispatchdate ?? rawBody.dispatchDate ?? "").trim();
  const orderstatus =
    String(rawBody.orderstatus ?? rawBody.orderStatus ?? "pending").trim() || "pending";
  const msgstatus =
    String(rawBody.msgstatus ?? rawBody.msgStatus ?? "pending").trim() || "pending";
  const courierName = String(
    rawBody.courierName ?? rawBody.couriername ?? rawBody.courier_name ?? ""
  ).trim();
  const awbNo = String(
    rawBody.awbNo ?? rawBody.awbno ?? rawBody.awb_no ?? rawBody.awbNumber ?? ""
  ).trim();

  if (!orderno) {
    return { ok: false, status: 400, error: "Field 'orderno' is required." };
  }
  const normalizedPhone = normalizeWhatsAppPhone(rawMobile);
  if (!normalizedPhone || rawMobile.replace(/\D/g, "").length < 7) {
    return {
      ok: false,
      status: 400,
      error: "Field 'custmobile' must contain a valid customer phone number.",
    };
  }
  if (!custname) {
    return { ok: false, status: 400, error: "Field 'custname' is required." };
  }
  if (!itemname) {
    return { ok: false, status: 400, error: "Field 'itemname' is required." };
  }

  // Check for existing order by externalOrderId or orderno for idempotent insert/sync
  let existingRow: Record<string, unknown> | undefined;
  if (externalOrderId !== null) {
    const res = await crm.execute({
      sql: `SELECT * FROM customer_orders WHERE external_order_id = ? LIMIT 1`,
      args: [externalOrderId],
    });
    existingRow = res.rows[0] as Record<string, unknown> | undefined;
  }
  if (!existingRow) {
    const res = await crm.execute({
      sql: `SELECT * FROM customer_orders WHERE LOWER(orderno) = LOWER(?) OR LOWER(order_number) = LOWER(?) LIMIT 1`,
      args: [orderno, orderno],
    });
    existingRow = res.rows[0] as Record<string, unknown> | undefined;
  }

  const quantity = parseQtyInteger(qty);
  const totalAmountInr = parseMoneyNumber(ordamt);
  const paymentStatus = derivePaymentStatus(ordamt, paidamt, dueamt);
  const fulfillmentStatus = mapOrderStatusToFulfillment(orderstatus);

  const rowId = existingRow
    ? String(existingRow.id)
    : externalOrderId !== null
    ? `ord_ext_${externalOrderId}`
    : `ord_${crypto.randomUUID().slice(0, 8)}`;

  if (existingRow) {
    await crm.execute({
      sql: `UPDATE customer_orders
            SET external_order_id = COALESCE(?, external_order_id),
                order_number = ?,
                orderno = ?,
                customer_phone = ?,
                custname = ?,
                custmobile = ?,
                items_summary = ?,
                itemname = ?,
                quantity = ?,
                qty = ?,
                total_amount_inr = ?,
                ordamt = ?,
                paidamt = ?,
                dueamt = ?,
                salesperson = ?,
                dispatchdate = ?,
                orderstatus = ?,
                msgstatus = ?,
                courier_name = ?,
                awb_no = ?,
                payment_status = ?,
                fulfillment_status = ?,
                updated_at = ?
            WHERE id = ?`,
      args: [
        externalOrderId,
        orderno,
        orderno,
        normalizedPhone,
        custname,
        rawMobile,
        itemname,
        itemname,
        quantity,
        qty,
        totalAmountInr,
        ordamt,
        paidamt,
        dueamt,
        salesperson,
        dispatchdate,
        orderstatus,
        msgstatus,
        courierName,
        awbNo,
        paymentStatus,
        fulfillmentStatus,
        nowIso,
        rowId,
      ],
    });
  } else {
    await crm.execute({
      sql: `INSERT INTO customer_orders (
        id, external_order_id, order_number, orderno, customer_id, customer_phone,
        custname, custmobile, items_summary, itemname, quantity, qty,
        total_amount_inr, ordamt, paidamt, dueamt, salesperson, dispatchdate,
        orderstatus, msgstatus, courier_name, awb_no, payment_status,
        fulfillment_status, source, ordered_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        rowId,
        externalOrderId,
        orderno,
        orderno,
        `cust_${normalizedPhone.replace(/\D/g, "").slice(-10)}`,
        normalizedPhone,
        custname,
        rawMobile,
        itemname,
        itemname,
        quantity,
        qty,
        totalAmountInr,
        ordamt,
        paidamt,
        dueamt,
        salesperson,
        dispatchdate,
        orderstatus,
        msgstatus,
        courierName,
        awbNo,
        paymentStatus,
        fulfillmentStatus,
        source,
        nowIso,
        nowIso,
      ],
    });
  }

  const synced = await syncCustomerAndAggregates({
    phone: normalizedPhone,
    name: custname,
    nowIso,
  });
  await crm.execute({
    sql: `UPDATE customer_orders SET customer_id = ? WHERE id = ?`,
    args: [synced.customerId, rowId],
  });

  const savedRes = await crm.execute({
    sql: `SELECT * FROM customer_orders WHERE id = ? LIMIT 1`,
    args: [rowId],
  });
  const convMap = new Map<string, string>();
  if (synced.conversationId) convMap.set(normalizedPhone, synced.conversationId);
  const order = mapOrderRow(savedRes.rows[0] as Record<string, unknown>, convMap);
  await syncOrderTrackingIfPresent(order);

  return {
    ok: true,
    status: existingRow ? 200 : 201,
    action: existingRow ? "updated" : "inserted",
    order,
  };
}

export async function getOrderRecordByIdOrNo(
  idParam: string
): Promise<OrderRecord | null> {
  const crm = getRawLibSqlClient("crm_orders");
  const cleanParam = decodeURIComponent(String(idParam || "")).trim();
  if (!cleanParam) return null;
  const isDigits = /^\d+$/.test(cleanParam);
  const res = isDigits
    ? await crm.execute({
        sql: `SELECT * FROM customer_orders
              WHERE external_order_id = ? OR LOWER(orderno) = LOWER(?) OR LOWER(order_number) = LOWER(?) OR id = ?
              LIMIT 1`,
        args: [Number(cleanParam), cleanParam, cleanParam, cleanParam],
      })
    : await crm.execute({
        sql: `SELECT * FROM customer_orders
              WHERE LOWER(orderno) = LOWER(?) OR LOWER(order_number) = LOWER(?) OR id = ?
              LIMIT 1`,
        args: [cleanParam, cleanParam, cleanParam],
      });
  return res.rows[0] ? mapOrderRow(res.rows[0] as Record<string, unknown>) : null;
}

export async function updateExternalOrderById(
  idParam: string,
  rawBody: Record<string, unknown>
): Promise<{
  ok: boolean;
  status: number;
  order?: OrderRecord;
  previousOrderStatus?: string;
  previousAwbNo?: string;
  error?: string;
}> {
  const crm = getRawLibSqlClient("crm_orders");
  const cleanParam = decodeURIComponent(String(idParam || "")).trim();
  if (!cleanParam) {
    return { ok: false, status: 400, error: "Order ID path parameter is required." };
  }

  const isDigits = /^\d+$/.test(cleanParam);
  const lookupRes = isDigits
    ? await crm.execute({
        sql: `SELECT * FROM customer_orders
              WHERE external_order_id = ? OR LOWER(orderno) = LOWER(?) OR LOWER(order_number) = LOWER(?) OR id = ?
              LIMIT 1`,
        args: [Number(cleanParam), cleanParam, cleanParam, cleanParam],
      })
    : await crm.execute({
        sql: `SELECT * FROM customer_orders
              WHERE LOWER(orderno) = LOWER(?) OR LOWER(order_number) = LOWER(?) OR id = ?
              LIMIT 1`,
        args: [cleanParam, cleanParam, cleanParam],
      });

  const prev = lookupRes.rows[0] as Record<string, unknown> | undefined;
  if (!prev) {
    return {
      ok: false,
      status: 404,
      error: `Order not found for id '${cleanParam}'. Call /v1/orders/insert first.`,
    };
  }

  const nowIso = new Date().toISOString();
  const prevPhone = String(prev.customer_phone || "");
  const hasField = (keys: string[]) => keys.some((k) => rawBody[k] !== undefined);
  const pickField = (keys: string[], fallback: string) => {
    for (const k of keys) {
      if (rawBody[k] !== undefined && rawBody[k] !== null) {
        return String(rawBody[k]).trim();
      }
    }
    return fallback;
  };

  const nextOrderNo = pickField(["orderno", "orderNo", "order_no"], String(prev.orderno || prev.order_number || ""));
  const nextCustName = pickField(["custname", "customerName", "customer_name"], String(prev.custname || ""));
  const nextRawMobile = pickField(["custmobile", "customerPhone", "phone"], String(prev.custmobile || prevPhone));
  const nextNormPhone =
    hasField(["custmobile", "customerPhone", "phone"]) && nextRawMobile
      ? normalizeWhatsAppPhone(nextRawMobile) || prevPhone
      : prevPhone;
  const nextItemName = pickField(["itemname", "itemName", "itemsSummary"], String(prev.itemname || prev.items_summary || ""));
  const nextQty = pickField(["qty"], String(prev.qty || prev.quantity || "1"));
  const nextOrdamt = pickField(["ordamt"], String(prev.ordamt || prev.total_amount_inr || "0"));
  const nextPaidamt = pickField(["paidamt"], String(prev.paidamt || "0"));
  const nextDueamt = pickField(["dueamt"], String(prev.dueamt || "0"));
  const nextSalesperson = pickField(["salesperson"], String(prev.salesperson || ""));
  const nextDispatchDate = pickField(["dispatchdate", "dispatchDate"], String(prev.dispatchdate || ""));
  const nextOrderStatus = pickField(["orderstatus", "orderStatus"], String(prev.orderstatus || "pending"));
  const nextMsgStatus = pickField(["msgstatus", "msgStatus"], String(prev.msgstatus || "pending"));
  const nextCourierName = pickField(
    ["courierName", "couriername", "courier_name"],
    String(prev.courier_name || "")
  );
  const nextAwbNo = pickField(
    ["awbNo", "awbno", "awb_no", "awbNumber"],
    String(prev.awb_no || "")
  );

  const rowId = String(prev.id);
  await crm.execute({
    sql: `UPDATE customer_orders
          SET order_number = ?,
              orderno = ?,
              customer_phone = ?,
              custname = ?,
              custmobile = ?,
              items_summary = ?,
              itemname = ?,
              quantity = ?,
              qty = ?,
              total_amount_inr = ?,
              ordamt = ?,
              paidamt = ?,
              dueamt = ?,
              salesperson = ?,
              dispatchdate = ?,
              orderstatus = ?,
              msgstatus = ?,
              courier_name = ?,
              awb_no = ?,
              payment_status = ?,
              fulfillment_status = ?,
              updated_at = ?
          WHERE id = ?`,
    args: [
      nextOrderNo || String(prev.order_number),
      nextOrderNo || String(prev.orderno || prev.order_number),
      nextNormPhone,
      nextCustName,
      nextRawMobile,
      nextItemName,
      nextItemName,
      parseQtyInteger(nextQty),
      nextQty,
      parseMoneyNumber(nextOrdamt),
      nextOrdamt,
      nextPaidamt,
      nextDueamt,
      nextSalesperson,
      nextDispatchDate,
      nextOrderStatus,
      nextMsgStatus,
      nextCourierName,
      nextAwbNo,
      derivePaymentStatus(nextOrdamt, nextPaidamt, nextDueamt),
      mapOrderStatusToFulfillment(nextOrderStatus),
      nowIso,
      rowId,
    ],
  });

  const synced = await syncCustomerAndAggregates({
    phone: nextNormPhone,
    name: nextCustName,
    nowIso,
  });

  const updatedRes = await crm.execute({
    sql: `SELECT * FROM customer_orders WHERE id = ? LIMIT 1`,
    args: [rowId],
  });
  const convMap = new Map<string, string>();
  if (synced.conversationId) convMap.set(nextNormPhone, synced.conversationId);
  const order = mapOrderRow(updatedRes.rows[0] as Record<string, unknown>, convMap);
  await syncOrderTrackingIfPresent(order);

  return {
    ok: true,
    status: 200,
    order,
    previousOrderStatus: String(prev.orderstatus || "pending"),
    previousAwbNo: String(prev.awb_no || ""),
  };
}

export async function insertExternalQuotation(
  rawBody: Record<string, unknown>,
  source: "EXTERNAL_API" | "MANUAL" = "EXTERNAL_API"
): Promise<{
  ok: boolean;
  status: number;
  quotation?: QuotationRecord;
  error?: string;
}> {
  const quotationLink = String(
    rawBody.quotationLink ??
      rawBody.quotation_link ??
      rawBody.link ??
      rawBody.url ??
      rawBody.pdfUrl ??
      rawBody.pdf_url ??
      ""
  ).trim();
  const custname = String(
    rawBody.custname ?? rawBody.customerName ?? rawBody.customer_name ?? rawBody.name ?? ""
  ).trim();
  const rawMobile = String(
    rawBody.custmobile ?? rawBody.customerPhone ?? rawBody.customer_phone ?? rawBody.phone ?? rawBody.mobile ?? ""
  ).trim();

  if (!quotationLink) {
    return {
      ok: false,
      status: 400,
      error: "Field 'quotationLink' is required.",
    };
  }
  try {
    const u = new URL(quotationLink);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return {
        ok: false,
        status: 400,
        error: "Field 'quotationLink' must start with http:// or https://.",
      };
    }
  } catch {
    return {
      ok: false,
      status: 400,
      error: "Field 'quotationLink' must be a valid URL.",
    };
  }

  const normalizedPhone = normalizeWhatsAppPhone(rawMobile);
  if (!normalizedPhone || rawMobile.replace(/\D/g, "").length < 7) {
    return {
      ok: false,
      status: 400,
      error: "Field 'custmobile' must contain a valid customer phone number.",
    };
  }
  if (!custname) {
    return {
      ok: false,
      status: 400,
      error: "Field 'custname' is required.",
    };
  }

  const externalQuotationId = String(
    rawBody.id ?? rawBody.externalQuotationId ?? rawBody.external_quotation_id ?? ""
  ).trim();
  const quotationNo = String(
    rawBody.quotationno ?? rawBody.quotationNo ?? rawBody.quotation_no ?? rawBody.ref ?? ""
  ).trim();
  const amount = String(rawBody.ordamt ?? rawBody.amount ?? "").trim();
  const salesperson = String(rawBody.salesperson ?? "").trim();
  const notes = String(rawBody.notes ?? rawBody.remarks ?? rawBody.itemname ?? "").trim();
  const nowIso = new Date().toISOString();

  const synced = await syncCustomerAndAggregates({
    phone: normalizedPhone,
    name: custname,
    nowIso,
  });

  const crm = getRawLibSqlClient("crm_orders");
  const id = `qt_${crypto.randomUUID().slice(0, 8)}`;
  await crm.execute({
    sql: `INSERT INTO quotations (
      id, external_quotation_id, quotation_no, quotation_link, custname, custmobile,
      customer_phone, customer_id, conversation_id, amount, salesperson, notes,
      msgstatus, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    args: [
      id,
      externalQuotationId,
      quotationNo,
      quotationLink,
      custname,
      rawMobile,
      normalizedPhone,
      synced.customerId,
      synced.conversationId,
      amount,
      salesperson,
      notes,
      source,
      nowIso,
      nowIso,
    ],
  });

  const savedRes = await crm.execute({
    sql: `SELECT * FROM quotations WHERE id = ? LIMIT 1`,
    args: [id],
  });

  return {
    ok: true,
    status: 201,
    quotation: mapQuotationRow(savedRes.rows[0] as Record<string, unknown>),
  };
}

export async function listOrdersAndQuotations(opts?: {
  statusFilter?: string;
  query?: string;
  limit?: number;
}): Promise<{
  orders: OrderRecord[];
  quotations: QuotationRecord[];
  stageCounts: Record<string, number>;
}> {
  const crm = getRawLibSqlClient("crm_orders");
  const conv = getRawLibSqlClient("conversations");
  const limit = Math.min(500, Math.max(1, opts?.limit ?? 300));

  const [ordersRes, quotationsRes, stageCountRes] = await Promise.all([
    crm.execute(`SELECT * FROM customer_orders ORDER BY ordered_at DESC LIMIT ${limit}`),
    crm
      .execute(`SELECT * FROM quotations ORDER BY created_at DESC LIMIT ${limit}`)
      .catch(() => ({ rows: [] as Record<string, unknown>[] })),
    crm
      .execute(`SELECT orderstatus, COUNT(*) AS cnt FROM customer_orders GROUP BY orderstatus`)
      .catch(() => null),
  ]);

  const phoneCandidates = new Set<string>();
  const addPhoneCandidate = (raw: unknown) => {
    const clean = String(raw || "").trim();
    if (!clean) return;
    phoneCandidates.add(clean);
    const norm = normalizeWhatsAppPhone(clean);
    if (norm) phoneCandidates.add(norm);
    const digits = clean.replace(/\D/g, "");
    if (digits) phoneCandidates.add(digits);
    if (digits.length >= 10) {
      const last10 = digits.slice(-10);
      phoneCandidates.add(last10);
      phoneCandidates.add(`+91${last10}`);
      phoneCandidates.add(`91${last10}`);
    }
  };
  for (const r of ordersRes.rows) {
    addPhoneCandidate(r.customer_phone);
    addPhoneCandidate(r.custmobile);
  }
  for (const q of quotationsRes.rows) {
    addPhoneCandidate(q.customer_phone);
    addPhoneCandidate(q.custmobile);
  }

  const candidateList = Array.from(phoneCandidates);
  const convMap = new Map<string, string>();
  if (candidateList.length > 0) {
    const convChunks: string[][] = [];
    for (let i = 0; i < candidateList.length; i += 400) {
      convChunks.push(candidateList.slice(i, i + 400));
    }
    const convResults = await Promise.all(
      convChunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(",");
        return conv
          .execute({
            sql: `SELECT id, customer_phone FROM conversations WHERE customer_phone IN (${placeholders})`,
            args: chunk,
          })
          .catch(() => ({ rows: [] as Record<string, unknown>[] }));
      })
    );
    for (const convRes of convResults) {
      for (const c of convRes.rows) {
        const rawPhone = String(c.customer_phone || "");
        const cid = String(c.id || "");
        if (!rawPhone || !cid) continue;
        convMap.set(rawPhone, cid);
        const norm = normalizeWhatsAppPhone(rawPhone);
        if (norm && !convMap.has(norm)) convMap.set(norm, cid);
        const digits = rawPhone.replace(/\D/g, "");
        if (digits.length >= 10) {
          const sfxKey = `suffix:${digits.slice(-10)}`;
          if (!convMap.has(sfxKey)) convMap.set(sfxKey, cid);
        }
      }
    }
  }

  const allOrders = ordersRes.rows.map((r) =>
    mapOrderRow(r as Record<string, unknown>, convMap)
  );
  const allQuotations = quotationsRes.rows.map((r) => {
    const q = mapQuotationRow(r as Record<string, unknown>);
    if (!q.conversationId) {
      const qDigits = (q.customerPhone || q.custmobile || "").replace(/\D/g, "");
      const qNorm = normalizeWhatsAppPhone(q.customerPhone || q.custmobile || "");
      q.conversationId =
        convMap.get(q.customerPhone) ||
        (qNorm ? convMap.get(qNorm) : undefined) ||
        (qDigits.length >= 10 ? convMap.get(`suffix:${qDigits.slice(-10)}`) : undefined) ||
        null;
    }
    return q;
  });

  const stageCounts: Record<string, number> = {
    ALL: 0,
    pending: 0,
    new: 0,
    "under cutting": 0,
    "ready to ship": 0,
    shipped: 0,
    delivered: 0,
  };
  if (stageCountRes && Array.isArray(stageCountRes.rows)) {
    for (const row of stageCountRes.rows) {
      const cnt = Number(row.cnt ?? 0);
      if (!Number.isFinite(cnt) || cnt <= 0) continue;
      const stage = normalizeOrderStatusStage(row.orderstatus);
      stageCounts[stage] = (stageCounts[stage] ?? 0) + cnt;
      stageCounts.ALL += cnt;
    }
  } else {
    stageCounts.ALL = allOrders.length;
    for (const o of allOrders) {
      const stage = normalizeOrderStatusStage(o.orderstatus);
      stageCounts[stage] = (stageCounts[stage] ?? 0) + 1;
    }
  }

  const q = String(opts?.query || "").trim().toLowerCase();
  const statusFilter = String(opts?.statusFilter || "ALL").trim().toLowerCase();

  const orders = allOrders.filter((o) => {
    if (statusFilter !== "all" && normalizeOrderStatusStage(o.orderstatus) !== statusFilter) {
      return false;
    }
    if (!q) return true;
    return [
      o.orderno,
      o.externalOrderId ? String(o.externalOrderId) : "",
      o.custname,
      o.custmobile,
      o.customerPhone,
      o.itemname,
      o.salesperson,
      o.courierName,
      o.awbNo,
    ]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  const quotations = allQuotations.filter((qt) => {
    if (!q) return true;
    return [
      qt.custname,
      qt.custmobile,
      qt.customerPhone,
      qt.quotationLink,
      qt.quotationNo,
      qt.salesperson,
      qt.notes,
    ]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  return { orders, quotations, stageCounts };
}

export async function markQuotationMessageSent(params: {
  quotationId: string;
  actorName: string;
  conversationId?: string | null;
}): Promise<QuotationRecord | null> {
  const crm = getRawLibSqlClient("crm_orders");
  const nowIso = new Date().toISOString();
  await crm.execute({
    sql: `UPDATE quotations
          SET msgstatus = 'sent',
              last_sent_at = ?,
              last_sent_by = ?,
              conversation_id = COALESCE(?, conversation_id),
              updated_at = ?
          WHERE id = ?`,
    args: [
      nowIso,
      params.actorName || "Staff",
      params.conversationId || null,
      nowIso,
      params.quotationId,
    ],
  });
  const res = await crm.execute({
    sql: `SELECT * FROM quotations WHERE id = ? LIMIT 1`,
    args: [params.quotationId],
  });
  return res.rows[0] ? mapQuotationRow(res.rows[0] as Record<string, unknown>) : null;
}
