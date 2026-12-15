import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { ensureDatabasesBootstrapped, getRawLibSqlClient } from "@cc/database";
import {
  createSessionForUser,
  invalidateUserSessionCache,
} from "./sessions";
import { type AuthenticatedUser, mapUserRow } from "./types";

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(
  password: string,
  passwordHash: string
): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export function hashOtp(code: string, salt: string): string {
  return crypto.createHash("sha256").update(`${salt}:${code}`).digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export async function loginWithPassword(params: {
  email: string;
  password: string;
}): Promise<{
  ok: boolean;
  sessionToken?: string;
  user?: AuthenticatedUser;
  needsEmailVerify?: boolean;
  error?: string;
}> {
  await ensureDatabasesBootstrapped();
  const auth = getRawLibSqlClient("core_auth");

  const cleanEmail = params.email.trim().toLowerCase();
  const res = await auth.execute({
    sql: `SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1`,
    args: [cleanEmail],
  });

  if (res.rows.length === 0) {
    return { ok: false, error: "Invalid email or password." };
  }

  const row = res.rows[0] as Record<string, unknown>;
  const valid = await verifyPassword(params.password, String(row.password_hash));
  if (!valid) {
    return { ok: false, error: "Invalid email or password." };
  }

  const user = mapUserRow(row);
  if (user.status === "UNVERIFIED_EMAIL") {
    return {
      ok: false,
      needsEmailVerify: true,
      error: "Please verify your company email OTP before signing in.",
    };
  }

  if (user.status === "REJECTED" || user.status === "SUSPENDED") {
    return {
      ok: false,
      error: `This account is ${user.status.toLowerCase()}${
        user.rejectionReason ? `: ${user.rejectionReason}` : "."
      }`,
    };
  }

  const sessionToken = await createSessionForUser(user.id);
  return { ok: true, sessionToken, user };
}

export async function changeOwnPassword(params: {
  userId: string;
  currentPassword: string;
  newPassword: string;
  keepSessionToken?: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!params.currentPassword) {
    return { ok: false, error: "Please enter your current password." };
  }
  if (!params.newPassword || params.newPassword.length < 8) {
    return { ok: false, error: "New password must be at least 8 characters long." };
  }
  if (Buffer.byteLength(params.newPassword, "utf8") > 72) {
    return { ok: false, error: "New password must be 72 characters or fewer." };
  }
  if (params.currentPassword === params.newPassword) {
    return { ok: false, error: "New password must be different from your current password." };
  }

  await ensureDatabasesBootstrapped();
  const auth = getRawLibSqlClient("core_auth");
  const res = await auth.execute({
    sql: `SELECT id, password_hash FROM users WHERE id = ? LIMIT 1`,
    args: [params.userId],
  });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return { ok: false, error: "Account not found." };
  }
  const valid = await verifyPassword(
    params.currentPassword,
    String(row.password_hash || "")
  );
  if (!valid) {
    return { ok: false, error: "Current password is incorrect." };
  }

  const nextHash = await hashPassword(params.newPassword);
  await auth.execute({
    sql: `UPDATE users SET password_hash = ? WHERE id = ?`,
    args: [nextHash, params.userId],
  });
  const keepTok = String(params.keepSessionToken || "").trim();
  if (keepTok) {
    await auth
      .execute({
        sql: `DELETE FROM sessions WHERE user_id = ? AND token != ?`,
        args: [params.userId, keepTok],
      })
      .catch(() => {});
  } else {
    await auth
      .execute({
        sql: `DELETE FROM sessions WHERE user_id = ?`,
        args: [params.userId],
      })
      .catch(() => {});
  }
  invalidateUserSessionCache(params.userId);
  return { ok: true };
}
