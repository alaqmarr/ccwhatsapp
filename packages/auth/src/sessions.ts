import crypto from "node:crypto";
import { ensureDatabasesBootstrapped, getRawLibSqlClient } from "@cc/database";
import { type AuthenticatedUser, mapUserRow } from "./types";

const SESSION_RAM_CACHE_TTL_MS = 10_000;
const SESSION_RAM_CACHE_MAX_ENTRIES = 500;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_RENEW_THRESHOLD_MS = 25 * 24 * 60 * 60 * 1000;

interface CachedSessionEntry {
  user: AuthenticatedUser;
  expiresAtMs: number;
}

const sessionCacheByClient = new WeakMap<
  object,
  Map<string, CachedSessionEntry>
>();

function hashSessionToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function getSessionCacheForClient(
  client: object,
  createIfMissing = false
): Map<string, CachedSessionEntry> | undefined {
  let map = sessionCacheByClient.get(client);
  if (!map && createIfMissing) {
    map = new Map<string, CachedSessionEntry>();
    sessionCacheByClient.set(client, map);
  }
  return map;
}

function pruneSessionCacheMap(
  map: Map<string, CachedSessionEntry>,
  nowMs: number
): void {
  for (const [key, entry] of map.entries()) {
    if (entry.expiresAtMs <= nowMs) {
      map.delete(key);
    }
  }
  while (map.size >= SESSION_RAM_CACHE_MAX_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
}

export function invalidateSessionTokenCache(token: string): void {
  if (!token) return;
  try {
    const auth = getRawLibSqlClient("core_auth");
    const map = getSessionCacheForClient(auth, false);
    if (!map) return;
    map.delete(hashSessionToken(token));
  } catch {
    // Ignore when DB client is not initialized yet
  }
}

export function invalidateUserSessionCache(userId: string): void {
  if (!userId) return;
  try {
    const auth = getRawLibSqlClient("core_auth");
    const map = getSessionCacheForClient(auth, false);
    if (!map) return;
    for (const [key, entry] of map.entries()) {
      if (entry.user.id === userId) {
        map.delete(key);
      }
    }
  } catch {
    // Ignore when DB client is not initialized yet
  }
}

export function clearSessionCache(): void {
  try {
    const auth = getRawLibSqlClient("core_auth");
    const map = getSessionCacheForClient(auth, false);
    map?.clear();
  } catch {
    // Ignore when DB client is not initialized yet
  }
}

export async function createSessionForUser(userId: string): Promise<string> {
  const auth = getRawLibSqlClient("core_auth");
  const token = `ccsess_${crypto.randomUUID().replace(/-/g, "")}${crypto.randomBytes(12).toString("hex")}`;
  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + SESSION_TTL_MS
  ).toISOString();

  await auth.batch(
    [
      {
        sql: `INSERT INTO sessions (id, token, user_id, expires_at, created_at)
              VALUES (?, ?, ?, ?, ?)`,
        args: [
          `ses_${crypto.randomUUID().slice(0, 8)}`,
          token,
          userId,
          expiresAt,
          now.toISOString(),
        ],
      },
      {
        sql: `UPDATE users SET last_active_at = ? WHERE id = ?`,
        args: [now.toISOString(), userId],
      },
    ],
    "write"
  );

  return token;
}

export async function deleteSessionToken(token: string): Promise<void> {
  if (!token) return;
  invalidateSessionTokenCache(token);
  await ensureDatabasesBootstrapped();
  const auth = getRawLibSqlClient("core_auth");
  await auth.execute({
    sql: `DELETE FROM sessions WHERE token = ?`,
    args: [token],
  });
}

export async function getSessionUserByToken(
  token: string | undefined | null
): Promise<AuthenticatedUser | null> {
  if (!token) return null;
  await ensureDatabasesBootstrapped();
  const auth = getRawLibSqlClient("core_auth");
  const cacheEnabled = process.env.CC_DISABLE_SESSION_CACHE !== "1";
  const tokenHash = cacheEnabled ? hashSessionToken(token) : "";
  const nowMs = Date.now();

  if (cacheEnabled) {
    const cacheMap = getSessionCacheForClient(auth, false);
    const cached = cacheMap?.get(tokenHash);
    if (cached && cached.expiresAtMs > nowMs) {
      return structuredClone(cached.user);
    }
    if (cached) {
      cacheMap?.delete(tokenHash);
    }
  }

  const nowIso = new Date(nowMs).toISOString();

  const res = await auth.execute({
    sql: `SELECT u.*, s.expires_at AS session_expires_at
          FROM sessions s
          JOIN users u ON u.id = s.user_id
          WHERE s.token = ? AND s.expires_at > ?
          LIMIT 1`,
    args: [token, nowIso],
  });

  if (!res.rows[0]) return null;
  const rawRow = res.rows[0] as Record<string, unknown>;
  const user = mapUserRow(rawRow);

  // Security guard: immediately invalidate sessions if user was rejected, suspended, or unverified
  if (
    user.status === "REJECTED" ||
    user.status === "SUSPENDED" ||
    user.status === "UNVERIFIED_EMAIL"
  ) {
    invalidateUserSessionCache(user.id);
    await auth
      .execute({
        sql: `DELETE FROM sessions WHERE user_id = ?`,
        args: [user.id],
      })
      .catch(() => {});
    return null;
  }

  const parsedSessionExp = rawRow.session_expires_at
    ? Date.parse(String(rawRow.session_expires_at))
    : NaN;
  if (
    Number.isFinite(parsedSessionExp) &&
    parsedSessionExp - nowMs < SESSION_RENEW_THRESHOLD_MS
  ) {
    const nextExpIso = new Date(nowMs + SESSION_TTL_MS).toISOString();
    const nowActiveIso = new Date(nowMs).toISOString();
    void auth
      .execute({
        sql: `UPDATE sessions SET expires_at = ? WHERE token = ?`,
        args: [nextExpIso, token],
      })
      .catch(() => {});
    void auth
      .execute({
        sql: `UPDATE users SET last_active_at = ? WHERE id = ?`,
        args: [nowActiveIso, user.id],
      })
      .catch(() => {});
  }

  if (cacheEnabled) {
    const ttlCapMs = Date.now() + SESSION_RAM_CACHE_TTL_MS;
    const expiresAtMs = Number.isFinite(parsedSessionExp)
      ? Math.min(ttlCapMs, parsedSessionExp)
      : ttlCapMs;
    if (expiresAtMs > Date.now()) {
      const cacheMap = getSessionCacheForClient(auth, true)!;
      if (cacheMap.size >= SESSION_RAM_CACHE_MAX_ENTRIES) {
        pruneSessionCacheMap(cacheMap, Date.now());
      }
      cacheMap.set(tokenHash, {
        user: structuredClone(user),
        expiresAtMs,
      });
    }
  }

  return user;
}

export async function pruneExpiredSessions(): Promise<number> {
  await ensureDatabasesBootstrapped();
  const auth = getRawLibSqlClient("core_auth");
  const nowMs = Date.now();
  const cacheMap = getSessionCacheForClient(auth, false);
  if (cacheMap) {
    pruneSessionCacheMap(cacheMap, nowMs);
  }
  const nowIso = new Date(nowMs).toISOString();
  const res = await auth.execute({
    sql: `DELETE FROM sessions WHERE expires_at <= ?`,
    args: [nowIso],
  });
  return Number(res.rowsAffected ?? 0);
}
