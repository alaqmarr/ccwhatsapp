import { resolvePublicTrackingOrigin } from "./env-config";
import { getRawLibSqlClient } from "./handles";

export type OrderBrand = "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53";

export type ShipmentStatus =
  | "ORDER_CONFIRMED"
  | "IN_PRODUCTION"
  | "READY_FOR_DISPATCH"
  | "DISPATCHED"
  | "IN_TRANSIT"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED";

export interface OrderTrackingRecord {
  id: string;
  externalOrderId?: number | null;
  orderId: string;
  orderno: string;
  lookupKey: string;
  brand: OrderBrand;
  brandLabel: string;
  customerName: string;
  custname: string;
  customerPhone: string;
  custmobile: string;
  conversationId: string | null;
  itemsSummary: string;
  itemname: string;
  qty: string;
  ordamt: string;
  paidamt: string;
  dueamt: string;
  salesperson: string;
  dispatchdate: string;
  orderstatus: string;
  msgstatus: string;
  courierName: string;
  awbNo: string;
  providerCode: string;
  providerName: string;
  awbNumber: string;
  providerTrackingUrl: string;
  publicTrackingUrl: string;
  shipmentStatus: ShipmentStatus;
  estimatedDelivery: string;
  notes: string;
  lookupsCount: number;
  lastLookedUpAt: string | null;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export function mapShipmentToOrderStage(
  shipmentStatus: string,
  explicitStage?: string | null
): string {
  const exp = String(explicitStage || "").trim().toLowerCase().replace(/[_-]+/g, " ");
  if (
    exp === "pending" ||
    exp === "new" ||
    exp === "under cutting" ||
    exp === "ready to ship" ||
    exp === "shipped" ||
    exp === "delivered"
  ) {
    return exp;
  }
  const s = String(shipmentStatus || "").toUpperCase();
  if (s === "DELIVERED") return "delivered";
  if (s === "DISPATCHED" || s === "IN_TRANSIT" || s === "OUT_FOR_DELIVERY") return "shipped";
  if (s === "READY_FOR_DISPATCH") return "ready to ship";
  if (s === "IN_PRODUCTION") return "under cutting";
  return "new";
}

export function mapOrderStageToShipmentStatus(stageRaw: string): ShipmentStatus {
  const s = String(stageRaw || "").trim().toLowerCase().replace(/[_-]+/g, " ");
  if (s === "delivered") return "DELIVERED";
  if (s === "shipped" || s.includes("dispatch") || s.includes("transit")) return "DISPATCHED";
  if (s === "ready to ship" || s.includes("ready")) return "READY_FOR_DISPATCH";
  if (s === "under cutting" || s.includes("cut") || s.includes("production")) return "IN_PRODUCTION";
  return "ORDER_CONFIRMED";
}

export const SHIPPING_PROVIDERS: ReadonlyArray<{
  code: string;
  name: string;
  urlTemplate: string;
}> = [
  {
    code: "DELHIVERY",
    name: "Delhivery",
    urlTemplate: "https://www.delhivery.com/track/package/{awb}",
  },
  {
    code: "BLUEDART",
    name: "Blue Dart",
    urlTemplate: "https://www.bluedart.com/tracking?trackFor=0&trackNo={awb}",
  },
  {
    code: "SAFEEXPRESS",
    name: "Safexpress",
    urlTemplate: "https://www.safexpress.com/track?waybill={awb}",
  },
  {
    code: "DTDC",
    name: "DTDC",
    urlTemplate: "https://www.dtdc.in/trace.asp?strCnno={awb}",
  },
  {
    code: "VRL",
    name: "VRL Logistics",
    urlTemplate: "https://www.vrlgroup.in/track_consignment.aspx?lrno={awb}",
  },
  {
    code: "TCIEXPRESS",
    name: "TCI Express",
    urlTemplate: "https://www.tciexpress.in/trackingdocket.asp?docketno={awb}",
  },
  {
    code: "GATI",
    name: "Gati KWE",
    urlTemplate: "https://www.gati.com/track-by-docket/?dktno={awb}",
  },
  {
    code: "TRACKON",
    name: "Trackon",
    urlTemplate: "https://trackon.in/Tracking/TrackConsignment?awb={awb}",
  },
  {
    code: "SHIPROCKET",
    name: "Shiprocket",
    urlTemplate: "https://shiprocket.co/tracking/{awb}",
  },
  {
    code: "DHL",
    name: "DHL Express",
    urlTemplate: "https://www.dhl.com/in-en/home/tracking.html?tracking-id={awb}",
  },
  {
    code: "FEDEX",
    name: "FedEx",
    urlTemplate: "https://www.fedex.com/fedextrack/?trknbr={awb}",
  },
  {
    code: "INDIAPOST",
    name: "India Post",
    urlTemplate:
      "https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx",
  },
  {
    code: "PORTER",
    name: "Porter / Local Tempo",
    urlTemplate: "",
  },
  {
    code: "CUSTOM",
    name: "Other Courier / Direct Link",
    urlTemplate: "",
  },
];

export function normalizeOrderLookupKey(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function stripOrderAlnum(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function sanitizeOrderDisplayId(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^#+/, "")
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9_-]/g, "");
}

export function inferOrderBrand(
  orderId: string,
  explicitBrand?: string | null,
  itemsHint?: string | null
): OrderBrand {
  if (explicitBrand === "CLASSIC_EDGE_53") return "CLASSIC_EDGE_53";
  if (explicitBrand === "CLASSIC_CONCEPTS") return "CLASSIC_CONCEPTS";
  const combined = `${orderId} ${itemsHint || ""}`.toUpperCase();
  if (/^(CE53|CE-|YN-)|CLASSIC\s*EDGE|POLISHER|BENDER|MACHINE/.test(combined)) {
    return "CLASSIC_EDGE_53";
  }
  return "CLASSIC_CONCEPTS";
}

export function buildProviderTrackingUrl(
  providerCode: string,
  awbNumber: string,
  explicitProviderUrl?: string | null
): { providerCode: string; providerName: string; providerTrackingUrl: string } {
  const code = String(providerCode || "DELHIVERY").trim().toUpperCase();
  if (code === "WORKSHOP") {
    return {
      providerCode: "WORKSHOP",
      providerName: "Workshop Fulfillment",
      providerTrackingUrl: "",
    };
  }
  const matched = SHIPPING_PROVIDERS.find((p) => p.code === code);
  const providerName = matched ? matched.name : code === "CUSTOM" ? "Courier Partner" : code;
  const cleanCustom = String(explicitProviderUrl || "").trim();
  if (/^https?:\/\//i.test(cleanCustom)) {
    return {
      providerCode: matched ? matched.code : "CUSTOM",
      providerName,
      providerTrackingUrl: cleanCustom,
    };
  }
  const cleanAwb = String(awbNumber || "").trim();
  if (matched && matched.urlTemplate) {
    if (!cleanAwb && matched.urlTemplate.includes("{awb}")) {
      return {
        providerCode: matched.code,
        providerName: matched.name,
        providerTrackingUrl: "",
      };
    }
    return {
      providerCode: matched.code,
      providerName: matched.name,
      providerTrackingUrl: matched.urlTemplate.replace(
        "{awb}",
        encodeURIComponent(cleanAwb)
      ),
    };
  }
  return {
    providerCode: matched ? matched.code : "CUSTOM",
    providerName,
    providerTrackingUrl: "",
  };
}

let trackingTableReady = false;
export async function ensureOrderTrackingTableExists() {
  if (trackingTableReady) return;
  const crm = getRawLibSqlClient("crm_orders");
  await crm.execute("PRAGMA journal_mode = WAL;");
  await crm.execute("PRAGMA busy_timeout = 5000;");
  await crm.batch(
    [
      `CREATE TABLE IF NOT EXISTS order_trackings (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL UNIQUE,
        lookup_key TEXT NOT NULL UNIQUE,
        brand TEXT NOT NULL DEFAULT 'CLASSIC_CONCEPTS',
        customer_name TEXT NOT NULL DEFAULT '',
        customer_phone TEXT NOT NULL DEFAULT '',
        conversation_id TEXT,
        items_summary TEXT NOT NULL DEFAULT '',
        provider_code TEXT NOT NULL DEFAULT 'DELHIVERY',
        provider_name TEXT NOT NULL DEFAULT 'Delhivery',
        awb_number TEXT NOT NULL DEFAULT '',
        provider_tracking_url TEXT NOT NULL DEFAULT '',
        shipment_status TEXT NOT NULL DEFAULT 'DISPATCHED',
        estimated_delivery TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        lookups_count INTEGER NOT NULL DEFAULT 0,
        last_looked_up_at TEXT,
        created_by_name TEXT NOT NULL DEFAULT 'System',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_order_trackings_lookup ON order_trackings (lookup_key)`,
      `CREATE INDEX IF NOT EXISTS idx_order_trackings_phone ON order_trackings (customer_phone)`,
      `CREATE INDEX IF NOT EXISTS idx_order_trackings_updated ON order_trackings (updated_at DESC)`,
    ],
    "write"
  );
  const extraCols = [
    `ALTER TABLE order_trackings ADD COLUMN external_order_id INTEGER`,
    `ALTER TABLE order_trackings ADD COLUMN qty TEXT NOT NULL DEFAULT '1'`,
    `ALTER TABLE order_trackings ADD COLUMN ordamt TEXT NOT NULL DEFAULT '0'`,
    `ALTER TABLE order_trackings ADD COLUMN paidamt TEXT NOT NULL DEFAULT '0'`,
    `ALTER TABLE order_trackings ADD COLUMN dueamt TEXT NOT NULL DEFAULT '0'`,
    `ALTER TABLE order_trackings ADD COLUMN salesperson TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE order_trackings ADD COLUMN dispatchdate TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE order_trackings ADD COLUMN orderstatus TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE order_trackings ADD COLUMN msgstatus TEXT NOT NULL DEFAULT 'pending'`,
  ];
  for (const ddl of extraCols) {
    await crm.execute(ddl).catch(() => {});
  }
  trackingTableReady = true;
}

export function mapOrderTrackingRow(row: Record<string, unknown>): OrderTrackingRecord {
  const origin = resolvePublicTrackingOrigin();
  const orderId = String(row.orderno || row.order_id || "");
  const brand =
    String(row.brand || "") === "CLASSIC_EDGE_53"
      ? "CLASSIC_EDGE_53"
      : "CLASSIC_CONCEPTS";
  const shipmentStatus = String(row.shipment_status || "ORDER_CONFIRMED") as ShipmentStatus;
  const custname = String(row.custname || row.customer_name || "");
  const custmobile = String(row.custmobile || row.customer_phone || "");
  const itemname = String(row.itemname || row.items_summary || "");
  const awbNo = String(row.awb_no || row.awb_number || "");
  const providerName = String(
    row.courier_name || row.provider_name || "Workshop Fulfillment"
  );
  const orderstatus = mapShipmentToOrderStage(
    shipmentStatus,
    row.orderstatus ? String(row.orderstatus) : null
  );
  const dispatchdate = String(row.dispatchdate || row.estimated_delivery || "");
  return {
    id: String(row.id),
    externalOrderId:
      row.external_order_id !== null && row.external_order_id !== undefined
        ? Number(row.external_order_id)
        : null,
    orderId,
    orderno: orderId,
    lookupKey: String(row.lookup_key || normalizeOrderLookupKey(orderId)),
    brand,
    brandLabel: brand === "CLASSIC_EDGE_53" ? "Classic Edge 53" : "Classic Concepts",
    customerName: custname,
    custname,
    customerPhone: custmobile,
    custmobile,
    conversationId: row.conversation_id ? String(row.conversation_id) : null,
    itemsSummary: itemname,
    itemname,
    qty: String(row.qty || "1"),
    ordamt: String(row.ordamt || "0"),
    paidamt: String(row.paidamt || "0"),
    dueamt: String(row.dueamt || "0"),
    salesperson: String(row.salesperson || ""),
    dispatchdate,
    orderstatus,
    msgstatus: String(row.msgstatus || "pending"),
    courierName: providerName,
    awbNo,
    providerCode: String(row.provider_code || (awbNo ? "DELHIVERY" : "WORKSHOP")),
    providerName,
    awbNumber: awbNo,
    providerTrackingUrl: String(row.provider_tracking_url || ""),
    publicTrackingUrl: `${origin}/${encodeURIComponent(orderId)}`,
    shipmentStatus,
    estimatedDelivery: dispatchdate,
    notes: String(row.notes || ""),
    lookupsCount: Number(row.lookups_count ?? 0),
    lastLookedUpAt: row.last_looked_up_at ? String(row.last_looked_up_at) : null,
    createdByName: String(row.created_by_name || "System"),
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
  };
}

export async function listOrderTrackings(filters?: {
  brand?: string;
  customerPhone?: string;
  query?: string;
  limit?: number;
}): Promise<OrderTrackingRecord[]> {
  await ensureOrderTrackingTableExists();
  const crm = getRawLibSqlClient("crm_orders");
  const where: string[] = [];
  const args: (string | number)[] = [];

  if (filters?.brand && filters.brand !== "ALL") {
    where.push("t.brand = ?");
    args.push(filters.brand);
  }
  if (filters?.customerPhone) {
    where.push("(t.customer_phone = ? OR o.custmobile = ? OR o.customer_phone = ?)");
    const cleanP = filters.customerPhone.trim();
    args.push(cleanP, cleanP, cleanP);
  }
  if (filters?.query?.trim()) {
    const q = `%${filters.query.trim().toLowerCase()}%`;
    where.push(
      "(LOWER(t.order_id) LIKE ? OR LOWER(COALESCE(o.orderno, '')) LIKE ? OR LOWER(COALESCE(o.custname, t.customer_name)) LIKE ? OR LOWER(COALESCE(o.custmobile, t.customer_phone)) LIKE ? OR LOWER(COALESCE(NULLIF(o.awb_no, ''), t.awb_number)) LIKE ? OR LOWER(COALESCE(NULLIF(o.courier_name, ''), t.provider_name)) LIKE ? OR LOWER(COALESCE(NULLIF(o.itemname, ''), t.items_summary)) LIKE ? OR LOWER(COALESCE(o.salesperson, t.salesperson)) LIKE ?)"
    );
    args.push(q, q, q, q, q, q, q, q);
  }

  const limit = Math.min(500, Math.max(1, filters?.limit ?? 200));
  const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const res = await crm.execute({
    sql: `SELECT t.*,
                 COALESCE(o.external_order_id, t.external_order_id) AS external_order_id,
                 COALESCE(NULLIF(o.orderno, ''), t.order_id) AS orderno,
                 COALESCE(NULLIF(o.custname, ''), t.customer_name) AS custname,
                 COALESCE(NULLIF(o.custmobile, ''), t.customer_phone) AS custmobile,
                 COALESCE(NULLIF(o.itemname, ''), NULLIF(o.items_summary, ''), t.items_summary) AS itemname,
                 COALESCE(NULLIF(o.qty, ''), NULLIF(t.qty, ''), '1') AS qty,
                 COALESCE(NULLIF(o.ordamt, ''), NULLIF(t.ordamt, ''), '0') AS ordamt,
                 COALESCE(NULLIF(o.paidamt, ''), NULLIF(t.paidamt, ''), '0') AS paidamt,
                 COALESCE(NULLIF(o.dueamt, ''), NULLIF(t.dueamt, ''), '0') AS dueamt,
                 COALESCE(NULLIF(o.salesperson, ''), t.salesperson) AS salesperson,
                 COALESCE(NULLIF(o.dispatchdate, ''), NULLIF(t.dispatchdate, ''), t.estimated_delivery) AS dispatchdate,
                 COALESCE(NULLIF(o.orderstatus, ''), NULLIF(t.orderstatus, ''), '') AS orderstatus,
                 COALESCE(NULLIF(o.msgstatus, ''), NULLIF(t.msgstatus, ''), 'pending') AS msgstatus,
                 COALESCE(NULLIF(o.courier_name, ''), t.provider_name) AS courier_name,
                 COALESCE(NULLIF(o.awb_no, ''), t.awb_number) AS awb_no
          FROM order_trackings t
          LEFT JOIN customer_orders o
            ON LOWER(t.order_id) = LOWER(COALESCE(NULLIF(o.orderno, ''), o.order_number))
          ${whereClause}
          ORDER BY t.updated_at DESC
          LIMIT ${limit}`,
    args,
  });
  return res.rows.map((r) => mapOrderTrackingRow(r as Record<string, unknown>));
}

export async function upsertOrderTracking(params: {
  orderId: string;
  externalOrderId?: number | null;
  brand?: string;
  customerName?: string;
  customerPhone?: string;
  conversationId?: string | null;
  itemsSummary?: string;
  qty?: string;
  ordamt?: string;
  paidamt?: string;
  dueamt?: string;
  salesperson?: string;
  dispatchdate?: string;
  orderstatus?: string;
  msgstatus?: string;
  courierName?: string;
  providerCode?: string;
  providerName?: string;
  awbNumber?: string;
  providerTrackingUrl?: string;
  shipmentStatus?: ShipmentStatus;
  estimatedDelivery?: string;
  notes?: string;
  createdByName?: string;
}): Promise<{ ok: boolean; tracking?: OrderTrackingRecord; error?: string }> {
  await ensureOrderTrackingTableExists();
  const crm = getRawLibSqlClient("crm_orders");

  const cleanOrderId = sanitizeOrderDisplayId(params.orderId);
  const lookupKey = normalizeOrderLookupKey(cleanOrderId);
  if (!cleanOrderId || !lookupKey) {
    return {
      ok: false,
      error: "Please enter a valid Order ID (for example CC-2026-1089 or CE53-2026-401).",
    };
  }

  const brand = inferOrderBrand(cleanOrderId, params.brand, params.itemsSummary);
  const resolvedProvider = buildProviderTrackingUrl(
    params.providerCode || (params.awbNumber?.trim() ? "DELHIVERY" : "WORKSHOP"),
    params.awbNumber || "",
    params.providerTrackingUrl
  );
  const finalProviderName =
    params.courierName?.trim() ||
    params.providerName?.trim() ||
    resolvedProvider.providerName;

  const normalizedStage = params.orderstatus?.trim()
    ? mapShipmentToOrderStage(
        params.shipmentStatus || mapOrderStageToShipmentStatus(params.orderstatus),
        params.orderstatus
      )
    : params.shipmentStatus
    ? mapShipmentToOrderStage(params.shipmentStatus)
    : undefined;
  const resolvedShipmentStatus: ShipmentStatus | undefined =
    params.shipmentStatus ||
    (normalizedStage ? mapOrderStageToShipmentStatus(normalizedStage) : undefined);

  const existingRes = await crm.execute({
    sql: `SELECT * FROM order_trackings WHERE lookup_key = ? LIMIT 1`,
    args: [lookupKey],
  });
  const nowIso = new Date().toISOString();

  if (existingRes.rows[0]) {
    const prev = existingRes.rows[0] as Record<string, unknown>;
    const id = String(prev.id);
    const nextStage =
      normalizedStage ??
      (prev.orderstatus
        ? String(prev.orderstatus)
        : mapShipmentToOrderStage(String(prev.shipment_status || "ORDER_CONFIRMED")));
    const nextDispatch =
      params.dispatchdate !== undefined
        ? params.dispatchdate.trim()
        : params.estimatedDelivery !== undefined
        ? params.estimatedDelivery.trim()
        : String(prev.dispatchdate || prev.estimated_delivery || "");
    await crm.execute({
      sql: `UPDATE order_trackings
            SET order_id = ?,
                external_order_id = COALESCE(?, external_order_id),
                brand = ?,
                customer_name = ?,
                customer_phone = ?,
                conversation_id = COALESCE(?, conversation_id),
                items_summary = ?,
                qty = ?,
                ordamt = ?,
                paidamt = ?,
                dueamt = ?,
                salesperson = ?,
                dispatchdate = ?,
                orderstatus = ?,
                msgstatus = ?,
                provider_code = ?,
                provider_name = ?,
                awb_number = ?,
                provider_tracking_url = ?,
                shipment_status = ?,
                estimated_delivery = ?,
                notes = ?,
                updated_at = ?
            WHERE id = ?`,
      args: [
        cleanOrderId,
        params.externalOrderId ?? null,
        brand,
        params.customerName !== undefined
          ? params.customerName.trim()
          : String(prev.customer_name || ""),
        params.customerPhone !== undefined
          ? params.customerPhone.trim()
          : String(prev.customer_phone || ""),
        params.conversationId || null,
        params.itemsSummary !== undefined
          ? params.itemsSummary.trim()
          : String(prev.items_summary || ""),
        params.qty !== undefined ? params.qty.trim() || "1" : String(prev.qty || "1"),
        params.ordamt !== undefined ? params.ordamt.trim() || "0" : String(prev.ordamt || "0"),
        params.paidamt !== undefined ? params.paidamt.trim() || "0" : String(prev.paidamt || "0"),
        params.dueamt !== undefined ? params.dueamt.trim() || "0" : String(prev.dueamt || "0"),
        params.salesperson !== undefined
          ? params.salesperson.trim()
          : String(prev.salesperson || ""),
        nextDispatch,
        nextStage,
        params.msgstatus !== undefined
          ? params.msgstatus.trim() || "pending"
          : String(prev.msgstatus || "pending"),
        resolvedProvider.providerCode,
        finalProviderName,
        params.awbNumber !== undefined
          ? params.awbNumber.trim()
          : String(prev.awb_number || ""),
        resolvedProvider.providerTrackingUrl,
        resolvedShipmentStatus ||
          (String(prev.shipment_status || "DISPATCHED") as ShipmentStatus),
        nextDispatch,
        params.notes !== undefined
          ? params.notes.trim()
          : String(prev.notes || ""),
        nowIso,
        id,
      ],
    });
  } else {
    const id = `trk_${Math.random().toString(36).slice(2, 10)}`;
    const initDispatch = (params.dispatchdate ?? params.estimatedDelivery ?? "").trim();
    const initShipment = resolvedShipmentStatus || "ORDER_CONFIRMED";
    const initStage = normalizedStage || mapShipmentToOrderStage(initShipment);
    await crm.execute({
      sql: `INSERT INTO order_trackings (
        id, external_order_id, order_id, lookup_key, brand, customer_name, customer_phone, conversation_id,
        items_summary, qty, ordamt, paidamt, dueamt, salesperson, dispatchdate, orderstatus, msgstatus,
        provider_code, provider_name, awb_number, provider_tracking_url,
        shipment_status, estimated_delivery, notes, lookups_count, created_by_name, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      args: [
        id,
        params.externalOrderId ?? null,
        cleanOrderId,
        lookupKey,
        brand,
        (params.customerName || "").trim(),
        (params.customerPhone || "").trim(),
        params.conversationId || null,
        (params.itemsSummary || "").trim(),
        (params.qty || "1").trim() || "1",
        (params.ordamt || "0").trim() || "0",
        (params.paidamt || "0").trim() || "0",
        (params.dueamt || "0").trim() || "0",
        (params.salesperson || "").trim(),
        initDispatch,
        initStage,
        (params.msgstatus || "pending").trim() || "pending",
        resolvedProvider.providerCode,
        finalProviderName,
        (params.awbNumber || "").trim(),
        resolvedProvider.providerTrackingUrl,
        initShipment,
        initDispatch,
        (params.notes || "").trim(),
        (params.createdByName || "Staff").trim(),
        nowIso,
        nowIso,
      ],
    });
  }

  const finalOrderStage =
    normalizedStage ||
    (resolvedShipmentStatus ? mapShipmentToOrderStage(resolvedShipmentStatus) : null);
  const mappedFulfillment =
    finalOrderStage === "delivered"
      ? "DELIVERED"
      : finalOrderStage === "shipped"
      ? "DISPATCHED"
      : finalOrderStage === "ready to ship"
      ? "READY_TO_SHIP"
      : finalOrderStage === "under cutting"
      ? "UNDER_CUTTING"
      : finalOrderStage === "pending"
      ? "PENDING"
      : "NEW";
  const syncedCourier =
    resolvedProvider.providerCode === "WORKSHOP" && !params.courierName?.trim()
      ? ""
      : finalProviderName;
  await crm
    .execute({
      sql: `UPDATE customer_orders
            SET fulfillment_status = COALESCE(?, fulfillment_status),
                orderstatus = CASE WHEN ? IS NOT NULL THEN ? ELSE orderstatus END,
                msgstatus = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE msgstatus END,
                courier_name = CASE WHEN ? != '' THEN ? ELSE courier_name END,
                awb_no = CASE WHEN ? != '' THEN ? ELSE awb_no END,
                dispatchdate = CASE WHEN ? IS NOT NULL THEN ? ELSE dispatchdate END,
                salesperson = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE salesperson END,
                qty = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE qty END,
                ordamt = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE ordamt END,
                paidamt = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE paidamt END,
                dueamt = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE dueamt END,
                custname = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE custname END,
                itemname = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE itemname END,
                items_summary = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE items_summary END,
                updated_at = ?
            WHERE LOWER(order_number) = ? OR LOWER(orderno) = ?`,
      args: [
        finalOrderStage ? mappedFulfillment : null,
        finalOrderStage,
        finalOrderStage,
        params.msgstatus ?? null,
        (params.msgstatus || "").trim(),
        (params.msgstatus || "").trim(),
        syncedCourier,
        syncedCourier,
        (params.awbNumber || "").trim(),
        (params.awbNumber || "").trim(),
        params.dispatchdate !== undefined ? params.dispatchdate.trim() : null,
        params.dispatchdate !== undefined ? params.dispatchdate.trim() : "",
        params.salesperson ?? null,
        (params.salesperson || "").trim(),
        (params.salesperson || "").trim(),
        params.qty ?? null,
        (params.qty || "").trim(),
        (params.qty || "").trim(),
        params.ordamt ?? null,
        (params.ordamt || "").trim(),
        (params.ordamt || "").trim(),
        params.paidamt ?? null,
        (params.paidamt || "").trim(),
        (params.paidamt || "").trim(),
        params.dueamt ?? null,
        (params.dueamt || "").trim(),
        (params.dueamt || "").trim(),
        params.customerName ?? null,
        (params.customerName || "").trim(),
        (params.customerName || "").trim(),
        params.itemsSummary ?? null,
        (params.itemsSummary || "").trim(),
        (params.itemsSummary || "").trim(),
        params.itemsSummary ?? null,
        (params.itemsSummary || "").trim(),
        (params.itemsSummary || "").trim(),
        nowIso,
        cleanOrderId.toLowerCase(),
        cleanOrderId.toLowerCase(),
      ],
    })
    .catch(() => {});

  const finalRes = await crm.execute({
    sql: `SELECT t.*,
                 COALESCE(o.external_order_id, t.external_order_id) AS external_order_id,
                 COALESCE(NULLIF(o.orderno, ''), t.order_id) AS orderno,
                 COALESCE(NULLIF(o.custname, ''), t.customer_name) AS custname,
                 COALESCE(NULLIF(o.custmobile, ''), t.customer_phone) AS custmobile,
                 COALESCE(NULLIF(o.itemname, ''), NULLIF(o.items_summary, ''), t.items_summary) AS itemname,
                 COALESCE(NULLIF(o.qty, ''), NULLIF(t.qty, ''), '1') AS qty,
                 COALESCE(NULLIF(o.ordamt, ''), NULLIF(t.ordamt, ''), '0') AS ordamt,
                 COALESCE(NULLIF(o.paidamt, ''), NULLIF(t.paidamt, ''), '0') AS paidamt,
                 COALESCE(NULLIF(o.dueamt, ''), NULLIF(t.dueamt, ''), '0') AS dueamt,
                 COALESCE(NULLIF(o.salesperson, ''), t.salesperson) AS salesperson,
                 COALESCE(NULLIF(o.dispatchdate, ''), NULLIF(t.dispatchdate, ''), t.estimated_delivery) AS dispatchdate,
                 COALESCE(NULLIF(o.orderstatus, ''), NULLIF(t.orderstatus, ''), '') AS orderstatus,
                 COALESCE(NULLIF(o.msgstatus, ''), NULLIF(t.msgstatus, ''), 'pending') AS msgstatus,
                 COALESCE(NULLIF(o.courier_name, ''), t.provider_name) AS courier_name,
                 COALESCE(NULLIF(o.awb_no, ''), t.awb_number) AS awb_no
          FROM order_trackings t
          LEFT JOIN customer_orders o
            ON LOWER(t.order_id) = LOWER(COALESCE(NULLIF(o.orderno, ''), o.order_number))
          WHERE t.lookup_key = ?
          LIMIT 1`,
    args: [lookupKey],
  });
  return {
    ok: true,
    tracking: finalRes.rows[0]
      ? mapOrderTrackingRow(finalRes.rows[0] as Record<string, unknown>)
      : undefined,
  };
}

export async function deleteOrderTracking(idOrKey: string): Promise<boolean> {
  await ensureOrderTrackingTableExists();
  const crm = getRawLibSqlClient("crm_orders");
  const clean = idOrKey.trim();
  const res = await crm.execute({
    sql: `DELETE FROM order_trackings WHERE id = ? OR lookup_key = ?`,
    args: [clean, normalizeOrderLookupKey(clean)],
  });
  return Number(res.rowsAffected ?? 0) > 0;
}
