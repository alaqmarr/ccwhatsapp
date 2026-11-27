import { getRawLibSqlClient } from "./clients";

export interface StaffPushTokenRecord {
  token: string;
  staffId: string;
  platform: string;
  deviceName: string | null;
  updatedAt: string;
}

let pushTokensTableReady = false;

async function ensurePushTokensTable(): Promise<void> {
  if (pushTokensTableReady) return;
  const authDb = getRawLibSqlClient("core_auth");
  await authDb.execute(`
    CREATE TABLE IF NOT EXISTS staff_push_tokens (
      token TEXT PRIMARY KEY,
      staff_id TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'unknown',
      device_name TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  await authDb.execute(`
    CREATE INDEX IF NOT EXISTS idx_staff_push_tokens_staff_id
    ON staff_push_tokens (staff_id)
  `);
  pushTokensTableReady = true;
}

export async function registerStaffPushToken(params: {
  staffId: string;
  token: string;
  platform?: string;
  deviceName?: string | null;
}): Promise<void> {
  const cleanToken = String(params.token || "").trim();
  const cleanStaffId = String(params.staffId || "").trim();
  if (!cleanToken || !cleanStaffId) return;
  await ensurePushTokensTable();
  const now = new Date().toISOString();
  const authDb = getRawLibSqlClient("core_auth");
  await authDb.execute({
    sql: `
      INSERT INTO staff_push_tokens (token, staff_id, platform, device_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET
        staff_id = excluded.staff_id,
        platform = excluded.platform,
        device_name = excluded.device_name,
        updated_at = excluded.updated_at
    `,
    args: [
      cleanToken,
      cleanStaffId,
      String(params.platform || "unknown").slice(0, 32),
      params.deviceName ? String(params.deviceName).slice(0, 120) : null,
      now,
      now,
    ],
  });
}

export async function unregisterStaffPushToken(token: string): Promise<void> {
  const cleanToken = String(token || "").trim();
  if (!cleanToken) return;
  await ensurePushTokensTable();
  const authDb = getRawLibSqlClient("core_auth");
  await authDb.execute({
    sql: `DELETE FROM staff_push_tokens WHERE token = ?`,
    args: [cleanToken],
  });
}

export async function listPushTokensForStaff(
  staffIds?: string[]
): Promise<StaffPushTokenRecord[]> {
  await ensurePushTokensTable();
  const authDb = getRawLibSqlClient("core_auth");
  if (staffIds && staffIds.length > 0) {
    const cleanIds = Array.from(new Set(staffIds.map((s) => String(s || "").trim()).filter(Boolean)));
    if (cleanIds.length === 0) return [];
    const placeholders = cleanIds.map(() => "?").join(", ");
    const res = await authDb.execute({
      sql: `SELECT token, staff_id, platform, device_name, updated_at FROM staff_push_tokens WHERE staff_id IN (${placeholders})`,
      args: cleanIds,
    });
    return res.rows.map((r) => ({
      token: String(r.token),
      staffId: String(r.staff_id),
      platform: String(r.platform || "unknown"),
      deviceName: r.device_name ? String(r.device_name) : null,
      updatedAt: String(r.updated_at || ""),
    }));
  }
  const res = await authDb.execute(`
    SELECT t.token, t.staff_id, t.platform, t.device_name, t.updated_at
    FROM staff_push_tokens t
    INNER JOIN staff_accounts a ON a.id = t.staff_id
    WHERE a.status = 'ACTIVE' AND a.role != 'CLIENT'
  `);
  return res.rows.map((r) => ({
    token: String(r.token),
    staffId: String(r.staff_id),
    platform: String(r.platform || "unknown"),
    deviceName: r.device_name ? String(r.device_name) : null,
    updatedAt: String(r.updated_at || ""),
  }));
}
