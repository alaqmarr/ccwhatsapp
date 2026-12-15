import crypto from "node:crypto";
import { ensureDatabasesBootstrapped, getRawLibSqlClient } from "@cc/database";
import {
  type UserRole,
  isAllowedStaffEmail,
  normalizeWhatsAppNumber,
} from "@cc/rbac";
import { invalidatePendingApprovalsCache } from "./cache";
import { hashPassword } from "./passwords";
import { createSessionForUser } from "./sessions";
import type { AuthenticatedUser } from "./types";
import { getUserById } from "./users-management";

export async function registerStaffAccount(params: {
  name: string;
  email: string;
  whatsappNumber: string;
  password: string;
  department?: string;
  requestedRole?: "STAFF" | "ADMIN" | "MANAGER";
}): Promise<{
  ok: boolean;
  userId?: string;
  email?: string;
  otpCodeForDelivery?: string;
  error?: string;
}> {
  await ensureDatabasesBootstrapped();
  const auth = getRawLibSqlClient("core_auth");

  const cleanName = params.name.trim();
  const cleanEmail = params.email.trim().toLowerCase();

  if (!cleanName) {
    return { ok: false, error: "Full name is required." };
  }

  if (!isAllowedStaffEmail(cleanEmail)) {
    return {
      ok: false,
      error: "Please enter a valid email address.",
    };
  }

  const phoneCheck = normalizeWhatsAppNumber(params.whatsappNumber);
  if (!phoneCheck.valid) {
    return { ok: false, error: phoneCheck.error };
  }

  if (!params.password || params.password.length < 6) {
    return { ok: false, error: "Password must be at least 6 characters." };
  }

  const existing = await auth.execute({
    sql: `SELECT id, status FROM users WHERE LOWER(email) = ? LIMIT 1`,
    args: [cleanEmail],
  });

  const now = new Date();
  const isoNow = now.toISOString();
  const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
  const otpCode = String(crypto.randomInt(100000, 1000000));

  if (existing.rows.length > 0) {
    const existingStatus = String(existing.rows[0].status);
    const existingUserId = String(existing.rows[0].id);
    if (existingStatus === "UNVERIFIED_EMAIL") {
      await auth.execute({
        sql: `UPDATE email_verifications
              SET expires_at = ?
              WHERE LOWER(email) = ? AND verified_at IS NULL AND expires_at > ?`,
        args: [isoNow, cleanEmail, isoNow],
      });
      await auth.execute({
        sql: `INSERT INTO email_verifications (id, user_id, email, otp_code, expires_at, failed_attempts, created_at)
              VALUES (?, ?, ?, ?, ?, 0, ?)`,
        args: [
          `otp_${crypto.randomUUID().slice(0, 8)}`,
          existingUserId,
          cleanEmail,
          otpCode,
          expiresAt,
          isoNow,
        ],
      });
      return {
        ok: true,
        userId: existingUserId,
        email: cleanEmail,
        otpCodeForDelivery: otpCode,
      };
    }
    return {
      ok: false,
      error: "An account with this email already exists. Please sign in.",
    };
  }

  const userId = `usr_${crypto.randomUUID().slice(0, 8)}`;
  const passwordHash = await hashPassword(params.password);
  const role: UserRole =
    params.requestedRole === "MANAGER"
      ? "MANAGER"
      : params.requestedRole === "ADMIN"
      ? "ADMIN"
      : "STAFF";

  await auth.batch(
    [
      {
        sql: `INSERT INTO users (
          id, name, email, whatsapp_number, password_hash, role, status, department, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'UNVERIFIED_EMAIL', ?, ?)`,
        args: [
          userId,
          cleanName,
          cleanEmail,
          phoneCheck.e164,
          passwordHash,
          role,
          params.department?.trim() || "Sales & Support",
          isoNow,
        ],
      },
      {
        sql: `INSERT INTO email_verifications (id, user_id, email, otp_code, expires_at, created_at)
              VALUES (?, ?, ?, ?, ?, ?)`,
        args: [
          `otp_${crypto.randomUUID().slice(0, 8)}`,
          userId,
          cleanEmail,
          otpCode,
          expiresAt,
          isoNow,
        ],
      },
    ],
    "write"
  );

  invalidatePendingApprovalsCache();

  return {
    ok: true,
    userId,
    email: cleanEmail,
    otpCodeForDelivery: otpCode,
  };
}

export async function verifyStaffEmailOtp(params: {
  email: string;
  otpCode: string;
}): Promise<{
  ok: boolean;
  sessionToken?: string;
  user?: AuthenticatedUser;
  error?: string;
}> {
  await ensureDatabasesBootstrapped();
  const auth = getRawLibSqlClient("core_auth");

  const cleanEmail = params.email.trim().toLowerCase();
  const cleanOtp = params.otpCode.trim();

  const res = await auth.execute({
    sql: `SELECT id, user_id, otp_code, expires_at, verified_at, COALESCE(failed_attempts, 0) AS failed_attempts
          FROM email_verifications
          WHERE LOWER(email) = ?
          ORDER BY created_at DESC
          LIMIT 5`,
    args: [cleanEmail],
  });

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const latestActive = res.rows.find((r) => {
    if (r.verified_at) return false;
    const expMs = Date.parse(String(r.expires_at || ""));
    return Number.isFinite(expMs) && expMs >= nowMs;
  });
  if (latestActive && Number(latestActive.failed_attempts ?? 0) >= 5) {
    return {
      ok: false,
      error: "Too many wrong attempts. Please request a new 6-digit verification code.",
    };
  }

  const cleanOtpBuf = Buffer.from(cleanOtp, "utf8");
  const match = res.rows.find((r) => {
    if (r.verified_at) return false;
    if (Number(r.failed_attempts ?? 0) >= 5) return false;
    const expMs = Date.parse(String(r.expires_at || ""));
    if (!Number.isFinite(expMs) || expMs < nowMs) return false;
    const rowOtpBuf = Buffer.from(String(r.otp_code || ""), "utf8");
    return (
      rowOtpBuf.length === cleanOtpBuf.length &&
      crypto.timingSafeEqual(rowOtpBuf, cleanOtpBuf)
    );
  });

  if (!match) {
    if (latestActive) {
      const nextAttempts = Number(latestActive.failed_attempts ?? 0) + 1;
      await auth
        .execute({
          sql: `UPDATE email_verifications
                SET failed_attempts = ?,
                    expires_at = CASE WHEN ? >= 5 THEN ? ELSE expires_at END
                WHERE id = ?`,
          args: [nextAttempts, nextAttempts, nowIso, String(latestActive.id)],
        })
        .catch(() => {});
      if (nextAttempts >= 5) {
        return {
          ok: false,
          error: "Too many wrong attempts. Please request a new 6-digit verification code.",
        };
      }
    }
    return {
      ok: false,
      error: "Invalid or expired 6-digit verification code.",
    };
  }

  const userId = String(match.user_id);

  await auth.batch(
    [
      {
        sql: `UPDATE email_verifications SET verified_at = ? WHERE id = ?`,
        args: [nowIso, String(match.id)],
      },
      {
        sql: `UPDATE users
              SET email_verified_at = ?,
                  status = CASE WHEN status = 'UNVERIFIED_EMAIL' THEN 'PENDING_APPROVAL' ELSE status END
              WHERE id = ?`,
        args: [nowIso, userId],
      },
    ],
    "write"
  );

  invalidatePendingApprovalsCache();

  const sessionToken = await createSessionForUser(userId);
  const user = await getUserById(userId);
  return { ok: true, sessionToken, user: user ?? undefined };
}
