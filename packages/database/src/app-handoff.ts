import crypto from "node:crypto";
import { getRawLibSqlClient } from "./clients";

let handoffTableReady = false;

async function ensureAppHandoffTable(): Promise<void> {
  if (handoffTableReady) return;
  const db = getRawLibSqlClient("core_auth");
  await db.execute(`
    CREATE TABLE IF NOT EXISTS app_handoff_codes (
      code TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      client TEXT NOT NULL DEFAULT 'desktop',
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL
    )
  `);
  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_app_handoff_expires
    ON app_handoff_codes(expires_at)
  `);
  handoffTableReady = true;
}

export async function createAppHandoffCode(
  userId: string,
  client = "desktop"
): Promise<string> {
  await ensureAppHandoffTable();
  const db = getRawLibSqlClient("core_auth");
  const now = new Date();
  const expires = new Date(now.getTime() + 5 * 60 * 1000);
  const code = crypto.randomBytes(32).toString("hex");

  // Clean up stale codes
  await db.execute({
    sql: `DELETE FROM app_handoff_codes WHERE expires_at < ? OR consumed_at IS NOT NULL`,
    args: [now.toISOString()],
  });

  await db.execute({
    sql: `INSERT INTO app_handoff_codes (code, user_id, client, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
    args: [
      code,
      userId,
      client === "mobile" ? "mobile" : "desktop",
      expires.toISOString(),
      now.toISOString(),
    ],
  });

  return code;
}

export async function consumeAppHandoffCode(
  code: string
): Promise<{ userId: string; client: string } | null> {
  const trimmed = String(code || "").trim();
  if (!trimmed || trimmed.length < 16) return null;
  await ensureAppHandoffTable();
  const db = getRawLibSqlClient("core_auth");
  const nowIso = new Date().toISOString();

  const res = await db.execute({
    sql: `
      SELECT user_id, client, expires_at, consumed_at
      FROM app_handoff_codes
      WHERE code = ?
      LIMIT 1
    `,
    args: [trimmed],
  });

  const row = res.rows[0];
  if (!row) return null;
  if (row.consumed_at) return null;
  if (String(row.expires_at || "") < nowIso) return null;

  const upd = await db.execute({
    sql: `UPDATE app_handoff_codes SET consumed_at = ? WHERE code = ? AND (consumed_at IS NULL OR consumed_at = '')`,
    args: [nowIso, trimmed],
  });
  if ((upd.rowsAffected ?? 0) === 0) {
    return null;
  }

  return {
    userId: String(row.user_id),
    client: String(row.client || "desktop"),
  };
}
