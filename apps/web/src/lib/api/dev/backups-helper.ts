import { NextResponse } from "next/server";
import { executeMultiDatabaseBackup } from "@cc/connections";
import {
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
} from "@cc/database";
import { isDevRole } from "@cc/rbac";
import { loadDevBackupsPayload } from "@/lib/loaders/crm";
import { getCurrentUser } from "@/lib/session";

export async function GET() {
  const user = await getCurrentUser();
  if (!user || !isDevRole(user.role)) {
    return NextResponse.json(
      { ok: false, error: "DEV role required for infrastructure & backup controls." },
      { status: 403 }
    );
  }

  const payload = await loadDevBackupsPayload();
  return NextResponse.json(payload);
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user || !isDevRole(user.role)) {
    return NextResponse.json({ ok: false, error: "DEV role required." }, { status: 403 });
  }

  await ensureDatabasesBootstrapped();
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "save_config");

  if (action === "run_now") {
    const result = await executeMultiDatabaseBackup("MANUAL_DEV");
    return NextResponse.json({ ok: result.ok, result });
  }

  const bill = getRawLibSqlClient("billing_ops");
  await bill.execute({
    sql: `UPDATE backup_settings
          SET enabled = ?,
              midnight_hour_ist = ?,
              midnight_minute_ist = ?,
              google_drive_folder_id = ?,
              google_service_account_email = ?,
              google_private_key = CASE WHEN ? != '' THEN ? ELSE google_private_key END,
              google_oauth_refresh_token = CASE WHEN ? != '' THEN ? ELSE google_oauth_refresh_token END,
              google_client_id = ?,
              google_client_secret = CASE WHEN ? != '' THEN ? ELSE google_client_secret END,
              retention_days = ?,
              include_main_website_db = ?,
              updated_by = ?,
              updated_at = ?
          WHERE id = 'default'`,
    args: [
      body.enabled === false ? 0 : 1,
      Number(body.midnightHourIst ?? 0),
      Number(body.midnightMinuteIst ?? 0),
      String(body.googleDriveFolderId ?? "").trim(),
      String(body.googleServiceAccountEmail ?? "").trim(),
      String(body.googlePrivateKey ?? "").trim(),
      String(body.googlePrivateKey ?? "").trim(),
      String(body.googleOauthRefreshToken ?? "").trim(),
      String(body.googleOauthRefreshToken ?? "").trim(),
      String(body.googleClientId ?? "").trim(),
      String(body.googleClientSecret ?? "").trim(),
      String(body.googleClientSecret ?? "").trim(),
      Math.max(1, Number(body.retentionDays ?? 30)),
      body.includeMainWebsiteDb === false ? 0 : 1,
      user.name,
      new Date().toISOString(),
    ],
  });

  return NextResponse.json({ ok: true });
}
