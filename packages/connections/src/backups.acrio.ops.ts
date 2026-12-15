import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import zlib from "node:zlib";
import {
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  resolveBackupDirectory,
  snapshotAllDatabasesToFolder,
} from "@cc/database";
import { socketHub } from "@cc/sockets";

const execFileAsync = promisify(execFile);

// ============================================================================
// 3. GOOGLE DRIVE MIDNIGHT MULTI-DB BACKUP CONNECTOR
// ============================================================================
async function getGoogleDriveAccessToken(cfg: {
  serviceAccountEmail: string;
  privateKey: string;
  oauthRefreshToken: string;
  clientId: string;
  clientSecret: string;
}): Promise<string | null> {
  // Option A: OAuth2 Refresh Token
  if (cfg.oauthRefreshToken && cfg.clientId && cfg.clientSecret) {
    const body = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.oauthRefreshToken,
      grant_type: "refresh_token",
    });
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const json: any = await res.json();
      if (json.access_token) return String(json.access_token);
    }
  }

  // Option B: Google Service Account JWT (RS256)
  if (cfg.serviceAccountEmail && cfg.privateKey) {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", typ: "JWT" })
    ).toString("base64url");
    const claim = Buffer.from(
      JSON.stringify({
        iss: cfg.serviceAccountEmail,
        scope: "https://www.googleapis.com/auth/drive.file",
        aud: "https://oauth2.googleapis.com/token",
        exp: nowSec + 3600,
        iat: nowSec,
      })
    ).toString("base64url");
    const normalizedKey = cfg.privateKey.replace(/\\n/g, "\n");
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(`${header}.${claim}`);
    const signature = signer.sign(normalizedKey, "base64url");
    const assertion = `${header}.${claim}.${signature}`;

    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    });
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const json: any = await res.json();
      if (json.access_token) return String(json.access_token);
    }
  }

  return null;
}

export async function executeMultiDatabaseBackup(
  triggerSource: "MIDNIGHT_CRON" | "MANUAL_DEV"
): Promise<{
  ok: boolean;
  status: "UPLOADED_TO_GDRIVE" | "SAVED_LOCAL_SNAPSHOT" | "FAILED";
  databasesCount: number;
  totalBytes: number;
  localFolderPath: string;
  googleDriveFileId?: string;
  googleDriveLink?: string;
  detailsMessage: string;
}> {
  await ensureDatabasesBootstrapped();
  const bill = getRawLibSqlClient("billing_ops");
  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, "-");
  const backupRoot = resolveBackupDirectory();
  const runFolder = path.join(/*turbopackIgnore: true*/ backupRoot, `snapshot_${stamp}`);

  try {
    const cfgRes = await bill.execute(
      `SELECT * FROM backup_settings WHERE id = 'default' LIMIT 1`
    );
    const cfg = (cfgRes.rows[0] || {}) as Record<string, unknown>;
    const includeMain = Number(cfg.include_main_website_db ?? 1) === 1;
    const retentionDays = Math.max(1, Number(cfg.retention_days ?? 30));

    const snap = await snapshotAllDatabasesToFolder(runFolder, includeMain);

    // Stream backup archive on disk directly (avoid loading entire DB dump + base64 into RAM)
    let archiveName = "";
    let archivePath = "";
    let archiveMimeType = "application/gzip";
    if (snap.files.length === 1 && snap.files[0].filePath.endsWith(".dump")) {
      archiveName = `ccwhatsapp_pg_backup_${stamp}.dump`;
      archivePath = path.join(/*turbopackIgnore: true*/ runFolder, archiveName);
      await fs.promises.rename(/*turbopackIgnore: true*/ snap.files[0].filePath, archivePath);
      archiveMimeType = "application/octet-stream";
    } else if (snap.files.length > 0) {
      archiveName = `ccwhatsapp_libsql_backup_${stamp}.tar.gz`;
      archivePath = path.join(/*turbopackIgnore: true*/ runFolder, archiveName);
      const fileNames = snap.files.map((f) => path.basename(/*turbopackIgnore: true*/ f.filePath));
      try {
        await execFileAsync("tar", ["-czf", archivePath, "-C", runFolder, ...fileNames], {
          timeout: 120_000,
        });
      } catch {
        // Fallback when tar is unavailable on host: gzip first snapshot file via streams
        archiveName = `${fileNames[0]}.gz`;
        archivePath = path.join(/*turbopackIgnore: true*/ runFolder, archiveName);
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(/*turbopackIgnore: true*/ snap.files[0].filePath);
          const gz = zlib.createGzip();
          const ws = fs.createWriteStream(/*turbopackIgnore: true*/ archivePath);
          rs.on("error", reject);
          gz.on("error", reject);
          ws.on("error", reject);
          ws.on("finish", resolve);
          rs.pipe(gz).pipe(ws);
        });
      }
    }
    const archiveStat = archivePath ? await fs.promises.stat(/*turbopackIgnore: true*/ archivePath) : null;
    const archiveBytes = archiveStat?.size ?? snap.totalBytes;

    let status: "UPLOADED_TO_GDRIVE" | "SAVED_LOCAL_SNAPSHOT" =
      "SAVED_LOCAL_SNAPSHOT";
    let gdriveFileId: string | undefined;
    let gdriveLink: string | undefined;
    let detailsMessage = `Saved backup of ${snap.files.length} databases (${(
      snap.totalBytes / 1024
    ).toFixed(1)} KB) on server. Add Google Drive settings below to upload automatically every midnight.`;

    const token = await getGoogleDriveAccessToken({
      serviceAccountEmail: String(cfg.google_service_account_email || "").trim(),
      privateKey: String(cfg.google_private_key || "").trim(),
      oauthRefreshToken: String(cfg.google_oauth_refresh_token || "").trim(),
      clientId: String(cfg.google_client_id || "").trim(),
      clientSecret: String(cfg.google_client_secret || "").trim(),
    }).catch(() => null);

    if (token && archivePath && archiveStat) {
      const folderId = String(cfg.google_drive_folder_id || "").trim();
      const metadata = {
        name: archiveName,
        mimeType: archiveMimeType,
        ...(folderId ? { parents: [folderId] } : {}),
      };
      const initRes = await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Type": archiveMimeType,
            "X-Upload-Content-Length": String(archiveStat.size),
          },
          body: JSON.stringify(metadata),
          signal: AbortSignal.timeout(15000),
        }
      );
      const uploadLocation = initRes.headers.get("location");
      let upRes: Response | null = null;
      if (initRes.ok && uploadLocation) {
        const readStream = Readable.toWeb(fs.createReadStream(/*turbopackIgnore: true*/ archivePath)) as unknown as BodyInit;
        upRes = await fetch(uploadLocation, {
          method: "PUT",
          headers: {
            "Content-Type": archiveMimeType,
            "Content-Length": String(archiveStat.size),
          },
          body: readStream,
          // @ts-expect-error Node fetch requires duplex="half" for readable stream bodies
          duplex: "half",
          signal: AbortSignal.timeout(120000),
        });
      }

      if (upRes && upRes.ok) {
        const upJson: any = await upRes.json();
        gdriveFileId = String(upJson.id || "");
        gdriveLink = upJson.webViewLink ? String(upJson.webViewLink) : undefined;
        status = "UPLOADED_TO_GDRIVE";
        detailsMessage = `Uploaded ${snap.files.length} databases (${(
          archiveBytes / 1024
        ).toFixed(1)} KB) to Google Drive.`;
      } else {
        const statusCode = upRes ? upRes.status : initRes.status;
        const errTxt = upRes
          ? await upRes.text().catch(() => "")
          : await initRes.text().catch(() => "");
        detailsMessage = `Saved local backup (${snap.files.length} databases), but Google Drive upload returned HTTP ${statusCode}: ${errTxt.slice(0, 140)}`;
      }
    }

    // Prune local snapshots older than retentionDays
    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const backupEntries = await fs.promises.readdir(/*turbopackIgnore: true*/ backupRoot, {
      withFileTypes: true,
    });
    for (const entry of backupEntries) {
      if (entry.isDirectory() && entry.name.startsWith("snapshot_")) {
        const full = path.join(/*turbopackIgnore: true*/ backupRoot, entry.name);
        const st = await fs.promises.stat(/*turbopackIgnore: true*/ full);
        if (st.mtimeMs < cutoffMs) {
          await fs.promises.rm(/*turbopackIgnore: true*/ full, {
            recursive: true,
            force: true,
          });
        }
      }
    }

    const completedAt = new Date().toISOString();
    await bill.batch(
      [
        {
          sql: `INSERT INTO backup_logs (
            id, started_at, completed_at, trigger_source, status, databases_count,
            total_bytes, local_folder_path, google_drive_file_id, google_drive_link, details_message
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            `bkp_${crypto.randomUUID().slice(0, 8)}`,
            startedAt,
            completedAt,
            triggerSource,
            status,
            snap.files.length,
            snap.totalBytes,
            runFolder,
            gdriveFileId || null,
            gdriveLink || null,
            detailsMessage,
          ],
        },
        {
          sql: `UPDATE backup_settings SET last_run_at = ?, last_run_status = ?, updated_at = ? WHERE id = 'default'`,
          args: [completedAt, status, completedAt],
        },
      ],
      "write"
    );

    socketHub.emit("backup:completed", {
      status,
      databasesCount: snap.files.length,
      totalBytes: snap.totalBytes,
      completedAt,
    });

    return {
      ok: true,
      status,
      databasesCount: snap.files.length,
      totalBytes: snap.totalBytes,
      localFolderPath: runFolder,
      googleDriveFileId: gdriveFileId,
      googleDriveLink: gdriveLink,
      detailsMessage,
    };
  } catch (err: any) {
    const completedAt = new Date().toISOString();
    const msg = err?.message || "Backup error";
    await bill.execute({
      sql: `INSERT INTO backup_logs (
        id, started_at, completed_at, trigger_source, status, databases_count,
        total_bytes, local_folder_path, details_message
      ) VALUES (?, ?, ?, ?, 'FAILED', 0, 0, ?, ?)`,
      args: [
        `bkp_${crypto.randomUUID().slice(0, 8)}`,
        startedAt,
        completedAt,
        triggerSource,
        runFolder,
        msg,
      ],
    });
    return {
      ok: false,
      status: "FAILED",
      databasesCount: 0,
      totalBytes: 0,
      localFolderPath: runFolder,
      detailsMessage: msg,
    };
  }
}

