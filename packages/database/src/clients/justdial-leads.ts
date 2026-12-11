import crypto from "node:crypto";
import { normalizeWhatsAppPhone, upsertSyncedContact } from "./contacts-sync";
import { getRawLibSqlClient } from "./handles";

export type JustdialLeadStatus =
  | "New"
  | "Contacted"
  | "Quoted"
  | "Converted"
  | "Closed";

export interface JustdialLeadPayload {
  leadid: string;
  leadtype: string;
  prefix: string;
  name: string;
  mobile: string;
  phone: string;
  email: string;
  leadDate: string;
  category: string;
  city: string;
  area: string;
  brancharea: string;
  dncmobile: 0 | 1;
  dncphone: 0 | 1;
  company: string;
  pincode: string;
  leadTime: string;
  branchpin: string;
  parentid: string;
  rawPayloadJson: string;
}

export interface JustdialLeadRecord {
  id: string;
  leadid: string;
  leadtype: string;
  prefix: string;
  name: string;
  mobile: string;
  phone: string;
  normalizedPhone: string;
  email: string;
  leadDate: string;
  leadTime: string;
  category: string;
  city: string;
  area: string;
  brancharea: string;
  dncmobile: number;
  dncphone: number;
  company: string;
  pincode: string;
  branchpin: string;
  parentid: string;
  status: JustdialLeadStatus;
  assignedStaffId: string | null;
  assignedStaffName: string;
  claimedById: string;
  claimedByName: string;
  claimedAt: string | null;
  notes: string;
  conversationId: string | null;
  requestMethod: string;
  receivedAt: string;
  updatedAt: string;
}

export interface JustdialLeadsStats {
  total: number;
  newCount: number;
  contactedCount: number;
  quotedCount: number;
  convertedCount: number;
  dndCount: number;
  todayCount: number;
}

let justdialTableChecked = false;
let justdialTablePromise: Promise<void> | null = null;

export async function ensureJustdialLeadsTable(): Promise<void> {
  if (justdialTableChecked) return;
  if (justdialTablePromise) return justdialTablePromise;
  justdialTablePromise = (async () => {
    const crm = getRawLibSqlClient("crm_orders");
    await crm.batch(
      [
        `CREATE TABLE IF NOT EXISTS justdial_leads (
        id TEXT PRIMARY KEY,
        leadid TEXT NOT NULL,
        leadtype TEXT NOT NULL DEFAULT '',
        prefix TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        mobile TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        normalized_phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        lead_date TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        city TEXT NOT NULL DEFAULT '',
        area TEXT NOT NULL DEFAULT '',
        brancharea TEXT NOT NULL DEFAULT '',
        dncmobile INTEGER NOT NULL DEFAULT 0,
        dncphone INTEGER NOT NULL DEFAULT 0,
        company TEXT NOT NULL DEFAULT '',
        pincode TEXT NOT NULL DEFAULT '',
        lead_time TEXT NOT NULL DEFAULT '',
        branchpin TEXT NOT NULL DEFAULT '',
        parentid TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'New',
        assigned_staff_id TEXT,
        assigned_staff_name TEXT NOT NULL DEFAULT '',
        claimed_by_id TEXT NOT NULL DEFAULT '',
        claimed_by_name TEXT NOT NULL DEFAULT '',
        claimed_at TEXT,
        notes TEXT NOT NULL DEFAULT '',
        conversation_id TEXT,
        raw_payload_json TEXT NOT NULL DEFAULT '{}',
        request_method TEXT NOT NULL DEFAULT 'POST',
        received_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_jd_leadid ON justdial_leads (leadid)`,
        `CREATE INDEX IF NOT EXISTS idx_jd_received ON justdial_leads (received_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_jd_status ON justdial_leads (status, received_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_jd_phone ON justdial_leads (normalized_phone)`,
      ],
      "write"
    );
    justdialTableChecked = true;
  })();
  try {
    await justdialTablePromise;
  } finally {
    if (!justdialTableChecked) {
      justdialTablePromise = null;
    }
  }
}

function cleanStr(val: unknown, maxLen = 255): string {
  if (val === null || val === undefined) return "";
  return String(val).trim().slice(0, maxLen);
}

function parseDncFlag(val: unknown): 0 | 1 {
  if (val === 1 || val === "1" || val === true || String(val).toLowerCase() === "true") {
    return 1;
  }
  return 0;
}

export function parseJustdialLeadPayload(
  raw: Record<string, unknown>
): { ok: true; payload: JustdialLeadPayload } | { ok: false; error: string } {
  const leadidRaw = cleanStr(raw.leadid ?? raw.leadId, 255);
  const leadtype = cleanStr(raw.leadtype ?? raw.leadType, 255);
  const prefix = cleanStr(raw.prefix, 10);
  const name = cleanStr(raw.name, 255);
  const mobile = cleanStr(raw.mobile, 50);
  const phone = cleanStr(raw.phone, 50);
  const email = cleanStr(raw.email, 255);
  const leadDate = cleanStr(raw.date ?? raw.leadDate, 40);
  const category = cleanStr(raw.category, 255);
  const city = cleanStr(raw.city, 255);
  const area = cleanStr(raw.area, 255);
  const brancharea = cleanStr(raw.brancharea ?? raw.branchArea, 255);
  const dncmobile = parseDncFlag(raw.dncmobile);
  const dncphone = parseDncFlag(raw.dncphone);
  const company = cleanStr(raw.company, 255);
  const pincode = cleanStr(raw.pincode, 50);
  const leadTime = cleanStr(raw.time ?? raw.leadTime, 40);
  const branchpin = cleanStr(raw.branchpin ?? raw.branchPin, 50);
  const parentid = cleanStr(raw.parentid ?? raw.parentId, 255);

  if (!leadidRaw && !mobile && !phone && !name) {
    return {
      ok: false,
      error: "Missing required Justdial caller or leadid fields.",
    };
  }

  const fallbackLeadId =
    leadidRaw ||
    `JD_AUTO_${crypto
      .createHash("sha1")
      .update(`${mobile}|${phone}|${name}|${leadDate}|${leadTime}|${category}`)
      .digest("hex")
      .slice(0, 14)
      .toUpperCase()}`;

  return {
    ok: true,
    payload: {
      leadid: fallbackLeadId,
      leadtype,
      prefix,
      name,
      mobile,
      phone,
      email,
      leadDate,
      category,
      city,
      area,
      brancharea,
      dncmobile,
      dncphone,
      company,
      pincode,
      leadTime,
      branchpin,
      parentid,
      rawPayloadJson: JSON.stringify(raw).slice(0, 4000),
    },
  };
}

function mapJustdialLeadRow(r: Record<string, unknown>): JustdialLeadRecord {
  const rawStatus = String(r.status || "New");
  const status: JustdialLeadStatus = (
    ["New", "Contacted", "Quoted", "Converted", "Closed"].includes(rawStatus)
      ? rawStatus
      : "New"
  ) as JustdialLeadStatus;

  return {
    id: String(r.id),
    leadid: String(r.leadid || ""),
    leadtype: String(r.leadtype || ""),
    prefix: String(r.prefix || ""),
    name: String(r.name || ""),
    mobile: String(r.mobile || ""),
    phone: String(r.phone || ""),
    normalizedPhone: String(r.normalized_phone || ""),
    email: String(r.email || ""),
    leadDate: String(r.lead_date || ""),
    leadTime: String(r.lead_time || ""),
    category: String(r.category || ""),
    city: String(r.city || ""),
    area: String(r.area || ""),
    brancharea: String(r.brancharea || ""),
    dncmobile: Number(r.dncmobile || 0),
    dncphone: Number(r.dncphone || 0),
    company: String(r.company || ""),
    pincode: String(r.pincode || ""),
    branchpin: String(r.branchpin || ""),
    parentid: String(r.parentid || ""),
    status,
    assignedStaffId: r.assigned_staff_id ? String(r.assigned_staff_id) : null,
    assignedStaffName: String(r.assigned_staff_name || ""),
    claimedById: String(r.claimed_by_id || ""),
    claimedByName: String(r.claimed_by_name || ""),
    claimedAt: r.claimed_at ? String(r.claimed_at) : null,
    notes: String(r.notes || ""),
    conversationId: r.conversation_id ? String(r.conversation_id) : null,
    requestMethod: String(r.request_method || "POST"),
    receivedAt: String(r.received_at || new Date().toISOString()),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
}

export async function upsertJustdialLead(
  payload: JustdialLeadPayload,
  requestMethod = "POST"
): Promise<{ ok: true; action: "inserted" | "updated"; lead: JustdialLeadRecord }> {
  await ensureJustdialLeadsTable();
  const crm = getRawLibSqlClient("crm_orders");
  const nowIso = new Date().toISOString();

  const normalizedPhone =
    normalizeWhatsAppPhone(payload.mobile) ||
    normalizeWhatsAppPhone(payload.phone) ||
    "";

  const existingRes = await crm.execute({
    sql: `SELECT id FROM justdial_leads WHERE leadid = ? LIMIT 1`,
    args: [payload.leadid],
  });
  const existingId = existingRes.rows[0]?.id ? String(existingRes.rows[0].id) : "";

  let recordId = existingId;
  let action: "inserted" | "updated" = existingId ? "updated" : "inserted";

  if (existingId) {
    await crm.execute({
      sql: `UPDATE justdial_leads
            SET leadtype = CASE WHEN ? != '' THEN ? ELSE leadtype END,
                prefix = CASE WHEN ? != '' THEN ? ELSE prefix END,
                name = CASE WHEN ? != '' THEN ? ELSE name END,
                mobile = CASE WHEN ? != '' THEN ? ELSE mobile END,
                phone = CASE WHEN ? != '' THEN ? ELSE phone END,
                normalized_phone = CASE WHEN ? != '' THEN ? ELSE normalized_phone END,
                email = CASE WHEN ? != '' THEN ? ELSE email END,
                lead_date = CASE WHEN ? != '' THEN ? ELSE lead_date END,
                category = CASE WHEN ? != '' THEN ? ELSE category END,
                city = CASE WHEN ? != '' THEN ? ELSE city END,
                area = CASE WHEN ? != '' THEN ? ELSE area END,
                brancharea = CASE WHEN ? != '' THEN ? ELSE brancharea END,
                dncmobile = ?,
                dncphone = ?,
                company = CASE WHEN ? != '' THEN ? ELSE company END,
                pincode = CASE WHEN ? != '' THEN ? ELSE pincode END,
                lead_time = CASE WHEN ? != '' THEN ? ELSE lead_time END,
                branchpin = CASE WHEN ? != '' THEN ? ELSE branchpin END,
                parentid = CASE WHEN ? != '' THEN ? ELSE parentid END,
                raw_payload_json = ?,
                request_method = ?,
                updated_at = ?
            WHERE id = ?`,
      args: [
        payload.leadtype, payload.leadtype,
        payload.prefix, payload.prefix,
        payload.name, payload.name,
        payload.mobile, payload.mobile,
        payload.phone, payload.phone,
        normalizedPhone, normalizedPhone,
        payload.email, payload.email,
        payload.leadDate, payload.leadDate,
        payload.category, payload.category,
        payload.city, payload.city,
        payload.area, payload.area,
        payload.brancharea, payload.brancharea,
        payload.dncmobile,
        payload.dncphone,
        payload.company, payload.company,
        payload.pincode, payload.pincode,
        payload.leadTime, payload.leadTime,
        payload.branchpin, payload.branchpin,
        payload.parentid, payload.parentid,
        payload.rawPayloadJson,
        requestMethod,
        nowIso,
        existingId,
      ],
    });
  } else {
    recordId = `jd_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    action = "inserted";
    await crm.execute({
      sql: `INSERT INTO justdial_leads (
        id, leadid, leadtype, prefix, name, mobile, phone, normalized_phone,
        email, lead_date, category, city, area, brancharea, dncmobile, dncphone,
        company, pincode, lead_time, branchpin, parentid, status,
        raw_payload_json, request_method, received_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New', ?, ?, ?, ?)`,
      args: [
        recordId,
        payload.leadid,
        payload.leadtype,
        payload.prefix,
        payload.name,
        payload.mobile,
        payload.phone,
        normalizedPhone,
        payload.email,
        payload.leadDate,
        payload.category,
        payload.city,
        payload.area,
        payload.brancharea,
        payload.dncmobile,
        payload.dncphone,
        payload.company,
        payload.pincode,
        payload.leadTime,
        payload.branchpin,
        payload.parentid,
        payload.rawPayloadJson,
        requestMethod,
        nowIso,
        nowIso,
      ],
    });
  }

  if (normalizedPhone) {
    const fullName = [payload.prefix, payload.name]
      .filter(Boolean)
      .join(" ")
      .trim();
    await upsertSyncedContact({
      phone: normalizedPhone,
      name: fullName || payload.company || normalizedPhone,
      email: payload.email || undefined,
      companyName: payload.company || undefined,
      city: payload.city || undefined,
      source: "JUSTDIAL",
      optInMarketing: payload.dncmobile === 1 ? false : undefined,
      optOutReason:
        payload.dncmobile === 1 ? "Justdial DND flag (dncmobile=1)" : undefined,
      tags: payload.category ? [`Justdial: ${payload.category}`] : ["Justdial"],
    }).catch(() => {});
  }

  const saved = await getJustdialLeadById(recordId);
  return {
    ok: true,
    action,
    lead: saved!,
  };
}

export async function getJustdialLeadById(
  id: string
): Promise<JustdialLeadRecord | null> {
  await ensureJustdialLeadsTable();
  const crm = getRawLibSqlClient("crm_orders");
  const res = await crm.execute({
    sql: `SELECT * FROM justdial_leads WHERE id = ? LIMIT 1`,
    args: [id],
  });
  return res.rows[0]
    ? mapJustdialLeadRow(res.rows[0] as Record<string, unknown>)
    : null;
}

export async function listJustdialLeads(filters?: {
  status?: string;
  search?: string;
  dndOnly?: boolean;
  limit?: number;
}): Promise<JustdialLeadRecord[]> {
  await ensureJustdialLeadsTable();
  const crm = getRawLibSqlClient("crm_orders");
  const where: string[] = [];
  const args: (string | number)[] = [];

  if (filters?.status && filters.status !== "ALL") {
    where.push(`status = ?`);
    args.push(filters.status);
  }
  if (filters?.dndOnly) {
    where.push(`(dncmobile = 1 OR dncphone = 1)`);
  }
  if (filters?.search?.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    where.push(
      `(LOWER(leadid) LIKE ? OR LOWER(name) LIKE ? OR LOWER(mobile) LIKE ? OR LOWER(phone) LIKE ? OR LOWER(company) LIKE ? OR LOWER(category) LIKE ? OR LOWER(city) LIKE ? OR LOWER(area) LIKE ?)`
    );
    args.push(q, q, q, q, q, q, q, q);
  }

  const limit = Math.min(500, Math.max(1, Number(filters?.limit ?? 250)));
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const res = await crm.execute({
    sql: `SELECT * FROM justdial_leads ${whereSql} ORDER BY received_at DESC LIMIT ${limit}`,
    args,
  });

  return res.rows.map((r) => mapJustdialLeadRow(r as Record<string, unknown>));
}

export async function getJustdialLeadsStats(): Promise<JustdialLeadsStats> {
  await ensureJustdialLeadsTable();
  const crm = getRawLibSqlClient("crm_orders");
  const todayUtcPrefix = new Date(Date.now() + 19_800_000)
    .toISOString()
    .slice(0, 10);

  const res = await crm.execute({
    sql: `SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'New' THEN 1 ELSE 0 END) AS new_cnt,
            SUM(CASE WHEN status = 'Contacted' THEN 1 ELSE 0 END) AS contacted_cnt,
            SUM(CASE WHEN status = 'Quoted' THEN 1 ELSE 0 END) AS quoted_cnt,
            SUM(CASE WHEN status = 'Converted' THEN 1 ELSE 0 END) AS converted_cnt,
            SUM(CASE WHEN dncmobile = 1 OR dncphone = 1 THEN 1 ELSE 0 END) AS dnd_cnt,
            SUM(CASE WHEN lead_date = ? OR substr(received_at, 1, 10) = ? THEN 1 ELSE 0 END) AS today_cnt
          FROM justdial_leads`,
    args: [todayUtcPrefix, new Date().toISOString().slice(0, 10)],
  });

  const row = res.rows[0] || {};
  return {
    total: Number(row.total || 0),
    newCount: Number(row.new_cnt || 0),
    contactedCount: Number(row.contacted_cnt || 0),
    quotedCount: Number(row.quoted_cnt || 0),
    convertedCount: Number(row.converted_cnt || 0),
    dndCount: Number(row.dnd_cnt || 0),
    todayCount: Number(row.today_cnt || 0),
  };
}

export async function updateJustdialLead(
  id: string,
  patch: {
    status?: JustdialLeadStatus;
    assignedStaffId?: string | null;
    assignedStaffName?: string;
    claimedById?: string;
    claimedByName?: string;
    claimedAt?: string | null;
    notes?: string;
    conversationId?: string | null;
  }
): Promise<JustdialLeadRecord | null> {
  await ensureJustdialLeadsTable();
  const crm = getRawLibSqlClient("crm_orders");
  const sets: string[] = [];
  const args: (string | number | null)[] = [];

  if (patch.status !== undefined) {
    sets.push(`status = ?`);
    args.push(patch.status);
  }
  if (patch.assignedStaffId !== undefined) {
    sets.push(`assigned_staff_id = ?`);
    args.push(patch.assignedStaffId);
  }
  if (patch.assignedStaffName !== undefined) {
    sets.push(`assigned_staff_name = ?`);
    args.push(patch.assignedStaffName);
  }
  if (patch.claimedById !== undefined) {
    sets.push(`claimed_by_id = ?`);
    args.push(patch.claimedById);
  }
  if (patch.claimedByName !== undefined) {
    sets.push(`claimed_by_name = ?`);
    args.push(patch.claimedByName);
  }
  if (patch.claimedAt !== undefined) {
    sets.push(`claimed_at = ?`);
    args.push(patch.claimedAt);
  }
  if (patch.notes !== undefined) {
    sets.push(`notes = ?`);
    args.push(patch.notes);
  }
  if (patch.conversationId !== undefined) {
    sets.push(`conversation_id = ?`);
    args.push(patch.conversationId);
  }
  if (sets.length === 0) return getJustdialLeadById(id);

  sets.push(`updated_at = ?`);
  args.push(new Date().toISOString());
  args.push(id);

  await crm.execute({
    sql: `UPDATE justdial_leads SET ${sets.join(", ")} WHERE id = ?`,
    args,
  });
  return getJustdialLeadById(id);
}

export async function deleteJustdialLead(id: string): Promise<void> {
  await ensureJustdialLeadsTable();
  const crm = getRawLibSqlClient("crm_orders");
  await crm.execute({
    sql: `DELETE FROM justdial_leads WHERE id = ?`,
    args: [id],
  });
}
