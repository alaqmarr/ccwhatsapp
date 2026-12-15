#!/usr/bin/env node
/**
 * Uploads a freshly generated local PostgreSQL dump to Google Drive using the
 * saved Google Drive settings in PostgreSQL (or env OAuth client credentials).
 * Safe to invoke during deploy (`update.sh`): never fails the update if Drive is
 * not configured or temporarily offline.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require("pg");

function readEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

async function getDriveAccessToken(cfg, envVars) {
  const clientId = String(cfg.google_client_id || envVars.GOOGLE_DRIVE_CLIENT_ID || "").trim();
  const clientSecret = String(cfg.google_client_secret || envVars.GOOGLE_DRIVE_CLIENT_SECRET || "").trim();
  const refreshTok = String(cfg.google_oauth_refresh_token || "").trim();

  if (refreshTok && clientId && clientSecret) {
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshTok,
      grant_type: "refresh_token",
    });
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (r.ok) {
      const d = await r.json().catch(() => ({}));
      if (d.access_token) return String(d.access_token);
    }
  }

  const svcEmail = String(cfg.google_service_account_email || "").trim();
  const privKeyRaw = String(cfg.google_private_key || "").replace(/\\n/g, "\n").trim();
  if (svcEmail && privKeyRaw) {
    const nowSec = Math.floor(Date.now() / 1000);
    const hdr = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    const claims = Buffer.from(
      JSON.stringify({
        iss: svcEmail,
        scope: "https://www.googleapis.com/auth/drive.file",
        aud: "https://oauth2.googleapis.com/token",
        exp: nowSec + 3600,
        iat: nowSec,
      })
    ).toString("base64url");
    const signingInput = `${hdr}.${claims}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(signingInput);
    const sig = signer.sign(privKeyRaw, "base64url");
    const form = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${signingInput}.${sig}`,
    });
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (r.ok) {
      const d = await r.json().catch(() => ({}));
      if (d.access_token) return String(d.access_token);
    }
  }
  return "";
}

async function main() {
  const dumpPath = process.argv[2] ? path.resolve(process.argv[2]) : "";
  const triggerSource = (process.argv[3] || "PRE_UPDATE_AUTO").trim();
  if (!dumpPath || !fs.existsSync(dumpPath)) {
    process.exit(0);
  }

  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
  const envVars = {
    ...readEnvFile(path.join(repoRoot, ".env")),
    ...readEnvFile(path.join(repoRoot, ".env.production")),
    ...process.env,
  };
  const pgUrl = String(envVars.DATABASE_URL || "").trim();
  if (!pgUrl || (!pgUrl.startsWith("postgres://") && !pgUrl.startsWith("postgresql://"))) {
    process.exit(0);
  }

  const pool = new Pool({ connectionString: pgUrl, max: 2, connectionTimeoutMillis: 8000 });
  try {
    const [cfgRes, extRes] = await Promise.all([
      pool.query("SELECT * FROM billing_ops.backup_settings WHERE id = 'default' LIMIT 1"),
      pool.query("SELECT value_json FROM core_auth.setup_state WHERE key = 'backup_schedule_ext' LIMIT 1").catch(() => ({ rows: [] })),
    ]);
    const cfg = cfgRes.rows[0];
    if (!cfg) return;

    let uploadOnUpdate = true;
    const extRaw = extRes.rows?.[0]?.value_json;
    if (extRaw) {
      try {
        const parsed = JSON.parse(String(extRaw));
        if (parsed && parsed.uploadOnUpdate === false) uploadOnUpdate = false;
      } catch {
        // ignore
      }
    }
    if (!uploadOnUpdate) return;

    const token = await getDriveAccessToken(cfg, envVars);
    if (!token) return;

    const stat = fs.statSync(dumpPath);
    const fileName = path.basename(dumpPath);
    const folderId = String(cfg.google_drive_folder_id || "").trim();
    const metaJson = JSON.stringify({
      name: fileName,
      mimeType: "application/octet-stream",
      ...(folderId ? { parents: [folderId] } : {}),
    });

    const boundary = `ccwa_gdrive_${crypto.randomBytes(12).toString("hex")}`;
    const headerPart = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n` +
        `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
      "utf8"
    );
    const fileBuf = fs.readFileSync(dumpPath);
    const footerPart = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
    const fullBody = Buffer.concat([headerPart, fileBuf, footerPart]);

    const upRes = await fetch(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body: fullBody,
      }
    );

    const nowIso = new Date().toISOString();
    const logId = `bkp_${crypto.randomBytes(4).toString("hex")}`;
    if (upRes.ok) {
      const upJson = await upRes.json().catch(() => ({}));
      const msg = `Uploaded ${fileName} (${(stat.size / 1024).toFixed(1)} KB) to Google Drive during server update.`;
      await pool.query(
        `INSERT INTO billing_ops.backup_logs (
          id, started_at, completed_at, trigger_source, status, databases_count,
          total_bytes, local_folder_path, google_drive_file_id, google_drive_link, details_message
        ) VALUES ($1, $2, $3, $4, 'UPLOADED_TO_GDRIVE', 7, $5, $6, $7, $8, $9)`,
        [logId, nowIso, nowIso, triggerSource, stat.size, dumpPath, upJson.id || null, upJson.webViewLink || null, msg]
      );
      await pool.query(
        `UPDATE billing_ops.backup_settings SET last_run_at = $1, last_run_status = 'UPLOADED_TO_GDRIVE', updated_at = $2 WHERE id = 'default'`,
        [nowIso, nowIso]
      );
      console.log(`[backup-gdrive] ${msg}`);
    } else {
      console.warn(`[backup-gdrive] Google Drive upload skipped/failed (HTTP ${upRes.status}).`);
    }
  } catch (err) {
    console.warn("[backup-gdrive] Non-fatal backup upload error:", err?.message || err);
  } finally {
    await pool.end().catch(() => {});
  }
}

main();
