"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  CloudOff,
  CloudUpload,
  Database,
  Download,
  ExternalLink,
  HardDrive,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { formatDateTimeIst } from "@cc/ui";
import type {
  BackupConfigData,
  BackupLog,
  DbDiag,
  DevBackupsPayload,
  LocalBackupItem,
} from "@/app/dashboard/dev/dev-types";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import { getClientSearchParams, syncUrlParams } from "@/lib/url-state";

function formatBytesLabel(bytes: number): string {
  const b = Number(bytes || 0);
  if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${b} B`;
}

function triggerLabel(src: string): { label: string; cls: string } {
  switch (src) {
    case "MANUAL_DEV":
      return { label: "Manual Backup", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    case "PRE_UPDATE_AUTO":
      return { label: "Pre-Update", cls: "bg-sky-50 text-sky-700 border-sky-200" };
    case "PRE_RESTORE_SAFETY":
      return { label: "Pre-Restore Safety", cls: "bg-amber-50 text-amber-800 border-amber-200" };
    case "MIDNIGHT_CRON":
      return { label: "Daily Schedule", cls: "bg-neutral-100 text-neutral-700 border-neutral-300" };
    case "MANUAL_RESTORE":
      return { label: "Restore", cls: "bg-rose-50 text-rose-700 border-rose-200" };
    case "MANUAL_GDRIVE_UPLOAD":
      return { label: "Drive Upload", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    default:
      if (src.startsWith("PERIODIC_")) {
        return { label: "Periodic Schedule", cls: "bg-neutral-100 text-neutral-700 border-neutral-300" };
      }
      return { label: src || "Backup", cls: "bg-neutral-100 text-neutral-700 border-neutral-200" };
  }
}

export function BackupsClient({ initialData }: { initialData: DevBackupsPayload }) {
  const [databases, setDatabases] = useState<DbDiag[]>(initialData?.databases ?? []);
  const [backupLogs, setBackupLogs] = useState<BackupLog[]>(initialData?.backupLogs ?? []);
  const [localBackups, setLocalBackups] = useState<LocalBackupItem[]>(
    initialData?.localBackups ?? []
  );
  const [backupConfig, setBackupConfig] = useState<BackupConfigData | undefined>(
    initialData?.backupConfig
  );

  const [refreshing, setRefreshing] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [testingDrive, setTestingDrive] = useState(false);
  const [disconnectingDrive, setDisconnectingDrive] = useState(false);
  const [uploadingRel, setUploadingRel] = useState<string | null>(null);
  const [deletingRel, setDeletingRel] = useState<string | null>(null);

  const [restoreTarget, setRestoreTarget] = useState<LocalBackupItem | null>(null);
  const [restoreConfirmInput, setRestoreConfirmInput] = useState("");
  const [restoring, setRestoring] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [driveTestSummary, setDriveTestSummary] = useState<string | null>(null);
  const [showServiceAccount, setShowServiceAccount] = useState(false);

  // Config form fields
  const [enabled, setEnabled] = useState<boolean>(
    backupConfig ? Boolean(backupConfig.enabled) : true
  );
  const [intervalHours, setIntervalHours] = useState<number>(
    Number(backupConfig?.intervalHours ?? 24)
  );
  const [uploadOnUpdate, setUploadOnUpdate] = useState<boolean>(
    backupConfig?.uploadOnUpdate !== false
  );
  const [midnightHourIst, setMidnightHourIst] = useState<number>(
    Number(backupConfig?.midnightHourIst ?? 0)
  );
  const [midnightMinuteIst, setMidnightMinuteIst] = useState<number>(
    Number(backupConfig?.midnightMinuteIst ?? 0)
  );
  const [retentionDays, setRetentionDays] = useState<number>(
    Number(backupConfig?.retentionDays ?? 30)
  );
  const [googleDriveFolderId, setGoogleDriveFolderId] = useState<string>(
    backupConfig?.googleDriveFolderId || ""
  );
  const [googleClientId, setGoogleClientId] = useState<string>(
    backupConfig?.googleClientId || ""
  );
  const [googleClientSecret, setGoogleClientSecret] = useState<string>("");
  const [googleOauthRefreshToken, setGoogleOauthRefreshToken] = useState<string>("");
  const [googleServiceAccountEmail, setGoogleServiceAccountEmail] = useState<string>(
    backupConfig?.googleServiceAccountEmail || ""
  );
  const [googlePrivateKey, setGooglePrivateKey] = useState<string>("");

  const applyConfigToForm = useCallback((cfg?: BackupConfigData) => {
    if (!cfg) return;
    setEnabled(Boolean(cfg.enabled));
    setIntervalHours(Number(cfg.intervalHours ?? 24));
    setUploadOnUpdate(cfg.uploadOnUpdate !== false);
    setMidnightHourIst(Number(cfg.midnightHourIst ?? 0));
    setMidnightMinuteIst(Number(cfg.midnightMinuteIst ?? 0));
    setRetentionDays(Number(cfg.retentionDays ?? 30));
    setGoogleDriveFolderId(cfg.googleDriveFolderId || "");
    setGoogleClientId(cfg.googleClientId || "");
    setGoogleServiceAccountEmail(cfg.googleServiceAccountEmail || "");
  }, []);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const res = await fetch("/api/dev/backups", { cache: "no-store" });
        const d = (await res.json().catch(() => null)) as DevBackupsPayload | null;
        if (res.ok && d?.ok) {
          setDatabases(d.databases ?? []);
          setBackupLogs(d.backupLogs ?? []);
          setLocalBackups(d.localBackups ?? []);
          setBackupConfig(d.backupConfig);
          applyConfigToForm(d.backupConfig);
        }
      } catch {
        // ignore transient refresh failure
      } finally {
        if (!silent) setRefreshing(false);
      }
    },
    [applyConfigToForm]
  );

  useEffect(() => {
    const sp = getClientSearchParams();
    const gdOk = sp.get("gdrive");
    const gdErr = sp.get("gdrive_error");
    if (gdOk === "connected") {
      setNotice("Google Drive connected cleanly. Every update and scheduled backup can now upload automatically.");
      syncUrlParams({ gdrive: null }, "replace");
      void loadAll(true);
    } else if (gdErr) {
      setErrorMsg(gdErr);
      syncUrlParams({ gdrive_error: null }, "replace");
    }
  }, [loadAll]);

  useEffect(() => {
    const unsub = subscribeRealtimeEvent("backup:completed", () => {
      void loadAll(true);
    });
    return () => unsub();
  }, [loadAll]);

  const isDriveConnected = Boolean(
    backupConfig?.hasOauthRefreshToken || backupConfig?.hasPrivateKey
  );

  const dbTotals = useMemo(() => {
    return databases.reduce(
      (acc, d) => {
        acc.tables += Number(d.tablesCount || 0);
        acc.rows += Number(d.totalRows || 0);
        acc.bytes += Number(d.sizeBytes || 0);
        return acc;
      },
      { tables: 0, rows: 0, bytes: 0 }
    );
  }, [databases]);

  const saveConfigPayload = useCallback(async () => {
    const res = await fetch("/api/dev/backups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save_config",
        enabled,
        intervalHours,
        uploadOnUpdate,
        midnightHourIst,
        midnightMinuteIst,
        retentionDays,
        googleDriveFolderId,
        googleClientId,
        googleClientSecret,
        googleOauthRefreshToken,
        googleServiceAccountEmail,
        googlePrivateKey,
        includeMainWebsiteDb: true,
      }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out?.ok) {
      throw new Error(out?.error || "Could not save backup settings.");
    }
    setGoogleClientSecret("");
    setGoogleOauthRefreshToken("");
    setGooglePrivateKey("");
    await loadAll(true);
  }, [
    enabled,
    googleClientId,
    googleClientSecret,
    googleDriveFolderId,
    googleOauthRefreshToken,
    googlePrivateKey,
    googleServiceAccountEmail,
    intervalHours,
    loadAll,
    midnightHourIst,
    midnightMinuteIst,
    retentionDays,
    uploadOnUpdate,
  ]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingConfig) return;
    setSavingConfig(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      await saveConfigPayload();
      setNotice("Saved backup schedule and Google Drive settings.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not save settings.");
    } finally {
      setSavingConfig(false);
    }
  };

  const handleConnectGoogleDrive = async () => {
    setErrorMsg(null);
    setNotice(null);
    const hasClientId =
      googleClientId.trim().length > 0 || Boolean(backupConfig?.googleClientId);
    const hasSecret =
      googleClientSecret.trim().length > 0 || Boolean(backupConfig?.hasClientSecret);
    if (!hasClientId || !hasSecret) {
      setErrorMsg(
        "Enter your Google Client ID and Client Secret below first, then click Connect Google Drive."
      );
      return;
    }
    setSavingConfig(true);
    try {
      await saveConfigPayload();
      window.location.href = "/api/dev/backups/gdrive-oauth?action=start";
    } catch (err) {
      setSavingConfig(false);
      setErrorMsg(err instanceof Error ? err.message : "Could not start Google connection.");
    }
  };

  const handleCreateBackup = async () => {
    if (creatingBackup) return;
    setCreatingBackup(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await fetch("/api/dev/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_now" }),
      });
      const out = await res.json().catch(() => ({}));
      const msg = String(out?.result?.detailsMessage || out?.error || "");
      if (res.ok && out?.ok) {
        setNotice(msg || "PostgreSQL database backup created.");
      } else {
        setErrorMsg(msg || "Database backup could not be created.");
      }
      await loadAll(true);
    } catch {
      setErrorMsg("Network error while creating backup.");
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleUploadToDrive = async (item: LocalBackupItem) => {
    if (uploadingRel) return;
    setUploadingRel(item.relativePath);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await fetch("/api/dev/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upload_to_gdrive",
          relativePath: item.relativePath,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out?.ok) {
        setNotice(out.detailsMessage || "Uploaded backup to Google Drive.");
        await loadAll(true);
      } else {
        setErrorMsg(out?.error || "Could not upload backup to Google Drive.");
      }
    } catch {
      setErrorMsg("Network error while uploading to Google Drive.");
    } finally {
      setUploadingRel(null);
    }
  };

  const handleDeleteBackup = async (item: LocalBackupItem) => {
    if (deletingRel) return;
    setDeletingRel(item.relativePath);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await fetch("/api/dev/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_backup",
          relativePath: item.relativePath,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out?.ok) {
        setNotice(`Removed local backup file ${item.fileName}.`);
        await loadAll(true);
      } else {
        setErrorMsg(out?.error || "Could not remove backup file.");
      }
    } catch {
      setErrorMsg("Network error while deleting backup.");
    } finally {
      setDeletingRel(null);
    }
  };

  const handleTestDrive = async () => {
    if (testingDrive) return;
    setTestingDrive(true);
    setDriveTestSummary(null);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/dev/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_gdrive" }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out?.ok) {
        const who = out.connectedEmail || out.displayName || "Google Drive";
        const folderPart = out.folderName ? ` • Folder: ${out.folderName}` : "";
        setDriveTestSummary(`Verified connection to ${who}${folderPart}.`);
      } else {
        setErrorMsg(out?.error || "Google Drive check failed.");
      }
    } catch {
      setErrorMsg("Network error while checking Google Drive.");
    } finally {
      setTestingDrive(false);
    }
  };

  const handleDisconnectDrive = async () => {
    if (disconnectingDrive) return;
    setDisconnectingDrive(true);
    setErrorMsg(null);
    setNotice(null);
    setDriveTestSummary(null);
    try {
      const res = await fetch("/api/dev/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "disconnect_gdrive" }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out?.ok) {
        setNotice("Disconnected Google Drive credentials.");
        await loadAll(true);
      } else {
        setErrorMsg(out?.error || "Could not disconnect Google Drive.");
      }
    } catch {
      setErrorMsg("Network error while disconnecting Google Drive.");
    } finally {
      setDisconnectingDrive(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget || restoring) return;
    if (restoreConfirmInput.trim() !== "RESTORE") {
      setErrorMsg("Type RESTORE in capital letters to confirm.");
      return;
    }
    setRestoring(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await fetch("/api/dev/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "restore_backup",
          relativePath: restoreTarget.relativePath,
          confirmPhrase: restoreConfirmInput.trim(),
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out?.ok) {
        setNotice(
          out.detailsMessage ||
            `Database restored from ${restoreTarget.fileName}. Safety copy saved first.`
        );
        setRestoreTarget(null);
        setRestoreConfirmInput("");
        await loadAll(true);
      } else {
        setErrorMsg(out?.error || "Restore could not complete.");
      }
    } catch {
      setErrorMsg("Network error while restoring backup.");
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-6 bg-neutral-50 min-h-[calc(100dvh-4rem)]">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-semibold text-neutral-900">
            Database Backups &amp; Restore
          </h1>
          <p className="text-sm text-neutral-600">
            View saved PostgreSQL backups, create a new snapshot, restore safely, and sync copies to Google Drive on every update and schedule.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={creatingBackup}
            onClick={() => void handleCreateBackup()}
            className="min-h-11 sm:min-h-9 inline-flex items-center gap-2 rounded-full bg-[#008069] px-4 py-2 text-sm font-medium text-white hover:bg-[#006b57] disabled:opacity-50 cursor-pointer transition-colors"
          >
            {creatingBackup ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Plus className="h-4 w-4" />
            )}
            <span>{creatingBackup ? "Creating Backup..." : "Create Backup Now"}</span>
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadAll(false)}
            className="min-h-11 sm:min-h-9 inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3.5 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-100 disabled:opacity-50 cursor-pointer transition-colors"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Notices */}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
            <span className="min-w-0 break-words">{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss message"
            className="min-w-9 min-h-9 inline-flex items-center justify-center rounded-lg text-emerald-700 hover:bg-emerald-100 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 text-rose-700 shrink-0" />
            <span className="min-w-0 break-words">{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            aria-label="Dismiss error"
            className="min-w-9 min-h-9 inline-flex items-center justify-center rounded-lg text-rose-700 hover:bg-rose-100 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border border-neutral-200 bg-white p-4">
          <p className="text-xs font-medium text-neutral-500">Live Database Size</p>
          <p className="mt-1 text-2xl font-semibold text-neutral-900 tabular-nums">
            {formatBytesLabel(dbTotals.bytes)}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500">
            {databases.length} schemas • {dbTotals.tables} tables
          </p>
        </div>
        <div className="rounded-2xl border border-neutral-200 bg-white p-4">
          <p className="text-xs font-medium text-neutral-500">Total Stored Records</p>
          <p className="mt-1 text-2xl font-semibold text-neutral-900 tabular-nums">
            {dbTotals.rows.toLocaleString("en-IN")}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500">
            Estimated live rows across database
          </p>
        </div>
        <div className="rounded-2xl border border-neutral-200 bg-white p-4">
          <p className="text-xs font-medium text-neutral-500">Saved Server Backups</p>
          <p className="mt-1 text-2xl font-semibold text-neutral-900 tabular-nums">
            {localBackups.length}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500">
            {localBackups.filter((b) => b.isRestorable).length} ready for 1-click restore
          </p>
        </div>
        <div className="rounded-2xl border border-neutral-200 bg-white p-4">
          <p className="text-xs font-medium text-neutral-500">Google Drive Sync</p>
          <div className="mt-1 flex items-center gap-2">
            {isDriveConnected ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-xs font-semibold text-emerald-700">
                <Cloud className="h-3.5 w-3.5" />
                Connected
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-neutral-100 border border-neutral-200 px-2.5 py-1 text-xs font-semibold text-neutral-700">
                <CloudOff className="h-3.5 w-3.5" />
                Not Connected
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-neutral-500 truncate">
            {backupConfig?.lastRunAt
              ? `Last run: ${formatDateTimeIst(backupConfig.lastRunAt)}`
              : "No automated run recorded yet"}
          </p>
        </div>
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Saved Backups List + Restore */}
        <section className="xl:col-span-7 bg-white rounded-2xl border border-neutral-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-neutral-900">
                All Saved Backups
              </h2>
              <p className="text-xs text-neutral-500">
                Every restore automatically creates a safety backup of your current database first.
              </p>
            </div>
            <span className="text-xs text-neutral-500 tabular-nums">
              {localBackups.length} file{localBackups.length === 1 ? "" : "s"}
            </span>
          </div>

          {localBackups.length === 0 ? (
            <div className="p-8 text-center space-y-3">
              <Database className="h-8 w-8 text-neutral-400 mx-auto" />
              <p className="text-sm font-medium text-neutral-800">
                No server backup files found yet
              </p>
              <p className="text-xs text-neutral-500">
                Click Create Backup Now above to take your first full PostgreSQL backup.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-neutral-100">
              {localBackups.map((item) => {
                const badge = triggerLabel(item.triggerSource);
                const isUp = uploadingRel === item.relativePath;
                const isDel = deletingRel === item.relativePath;
                return (
                  <div
                    key={item.relativePath}
                    className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-neutral-50/70"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-neutral-900 break-all">
                          {item.fileName}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500">
                        <span>{formatDateTimeIst(item.createdAt)}</span>
                        <span className="tabular-nums font-medium text-neutral-700">
                          {formatBytesLabel(item.sizeBytes)}
                        </span>
                        {item.googleDriveLink ? (
                          <a
                            href={item.googleDriveLink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[#008069] font-medium hover:underline"
                          >
                            <span>On Google Drive</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : item.googleDriveFileId ? (
                          <span className="text-emerald-700 font-medium">
                            Uploaded to Drive
                          </span>
                        ) : (
                          <span>Server disk only</span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <a
                        href={`/api/dev/backups?download=${encodeURIComponent(item.relativePath)}`}
                        className="min-h-10 sm:min-h-8 inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Download</span>
                      </a>

                      {isDriveConnected && !item.googleDriveFileId && (
                        <button
                          type="button"
                          disabled={Boolean(uploadingRel)}
                          onClick={() => void handleUploadToDrive(item)}
                          className="min-h-10 sm:min-h-8 inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
                        >
                          {isUp ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CloudUpload className="h-3.5 w-3.5" />
                          )}
                          <span>{isUp ? "Uploading..." : "Upload to Drive"}</span>
                        </button>
                      )}

                      {item.isRestorable && (
                        <button
                          type="button"
                          onClick={() => {
                            setRestoreTarget(item);
                            setRestoreConfirmInput("");
                          }}
                          className="min-h-10 sm:min-h-8 inline-flex items-center gap-1 rounded-lg bg-neutral-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Restore</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={Boolean(deletingRel)}
                        onClick={() => void handleDeleteBackup(item)}
                        aria-label={`Delete ${item.fileName}`}
                        title="Delete server copy"
                        className="min-w-10 min-h-10 sm:min-w-8 sm:min-h-8 inline-flex items-center justify-center rounded-lg border border-neutral-200 text-neutral-500 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 disabled:opacity-50 cursor-pointer"
                      >
                        {isDel ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Google Drive Connect + Schedule Settings */}
        <form
          onSubmit={(e) => void handleSaveConfig(e)}
          className="xl:col-span-5 bg-white rounded-2xl border border-neutral-200 p-5 space-y-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-neutral-900">
                Google Drive &amp; Auto Schedule
              </h2>
              <p className="text-xs text-neutral-500">
                Back up automatically on server updates and on a regular schedule.
              </p>
            </div>
            <label
              htmlFor="backups-auto-enabled"
              className="inline-flex items-center gap-2 font-medium text-neutral-800 cursor-pointer"
            >
              <input
                id="backups-auto-enabled"
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-4 w-4 rounded accent-[#008069]"
              />
              <span>Auto schedule on</span>
            </label>
          </div>

          {/* Update Auto-Upload Toggle */}
          <label
            htmlFor="backups-upload-on-update"
            className="flex items-start gap-2.5 rounded-xl border border-neutral-200 bg-neutral-50 p-3 cursor-pointer"
          >
            <input
              id="backups-upload-on-update"
              type="checkbox"
              checked={uploadOnUpdate}
              onChange={(e) => setUploadOnUpdate(e.target.checked)}
              className="h-4 w-4 mt-0.5 rounded accent-[#008069]"
            />
            <div>
              <div className="font-semibold text-neutral-900">
                Back up to Google Drive on every update
              </div>
              <div className="text-[11px] text-neutral-600 mt-0.5">
                Whenever update.sh runs, the pre-update database backup is automatically uploaded to your connected Google Drive.
              </div>
            </div>
          </label>

          {/* Periodic Schedule */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="backups-interval"
                className="block font-medium text-neutral-700 mb-1"
              >
                Periodic Backup Frequency
              </label>
              <select
                id="backups-interval"
                value={intervalHours}
                onChange={(e) => setIntervalHours(Number(e.target.value))}
                className="min-h-11 sm:min-h-9 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 focus:outline-none focus:border-[#008069]"
              >
                <option value={24}>Once a day (at IST time)</option>
                <option value={6}>Every 6 hours</option>
                <option value={12}>Every 12 hours</option>
                <option value={168}>Once every 7 days</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="backups-retention"
                className="block font-medium text-neutral-700 mb-1"
              >
                Keep Server Copies (Days)
              </label>
              <input
                id="backups-retention"
                type="number"
                min={1}
                max={365}
                value={retentionDays}
                onChange={(e) => setRetentionDays(Number(e.target.value))}
                className="min-h-11 sm:min-h-9 w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus:outline-none focus:border-[#008069]"
              />
            </div>
          </div>

          {(intervalHours === 24 || intervalHours === 0) && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="backups-hour-ist"
                  className="block font-medium text-neutral-700 mb-1"
                >
                  Daily Hour (IST, 0 = 12 AM)
                </label>
                <input
                  id="backups-hour-ist"
                  type="number"
                  min={0}
                  max={23}
                  value={midnightHourIst}
                  onChange={(e) => setMidnightHourIst(Number(e.target.value))}
                  className="min-h-11 sm:min-h-9 w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus:outline-none focus:border-[#008069]"
                />
              </div>
              <div>
                <label
                  htmlFor="backups-min-ist"
                  className="block font-medium text-neutral-700 mb-1"
                >
                  Minute (IST)
                </label>
                <input
                  id="backups-min-ist"
                  type="number"
                  min={0}
                  max={59}
                  value={midnightMinuteIst}
                  onChange={(e) => setMidnightMinuteIst(Number(e.target.value))}
                  className="min-h-11 sm:min-h-9 w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus:outline-none focus:border-[#008069]"
                />
              </div>
            </div>
          )}

          {/* Google Drive Connection Card */}
          <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-neutral-900">
                Connect Google Drive
              </span>
              <div className="flex items-center gap-1.5">
                {isDriveConnected && (
                  <>
                    <button
                      type="button"
                      disabled={testingDrive}
                      onClick={() => void handleTestDrive()}
                      className="min-h-9 sm:min-h-7 rounded-lg border border-neutral-300 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-800 hover:bg-neutral-100 cursor-pointer disabled:opacity-50"
                    >
                      {testingDrive ? "Checking..." : "Test Connection"}
                    </button>
                    <button
                      type="button"
                      disabled={disconnectingDrive}
                      onClick={() => void handleDisconnectDrive()}
                      className="min-h-9 sm:min-h-7 inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 cursor-pointer disabled:opacity-50"
                    >
                      <Unlink className="h-3 w-3" />
                      <span>Disconnect</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {driveTestSummary && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800">
                {driveTestSummary}
              </div>
            )}

            <div>
              <label
                htmlFor="backups-folder-id"
                className="block font-medium text-neutral-700 mb-1"
              >
                Google Drive Folder ID (optional)
              </label>
              <input
                id="backups-folder-id"
                type="text"
                value={googleDriveFolderId}
                onChange={(e) => setGoogleDriveFolderId(e.target.value)}
                placeholder="Paste the folder ID from your Drive URL"
                className="min-h-10 sm:min-h-8 w-full rounded-lg border border-neutral-300 bg-white px-3 py-1.5 font-mono focus:outline-none focus:border-[#008069]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="backups-client-id"
                  className="block font-medium text-neutral-700 mb-1"
                >
                  Google Client ID
                </label>
                <input
                  id="backups-client-id"
                  type="text"
                  value={googleClientId}
                  onChange={(e) => setGoogleClientId(e.target.value)}
                  placeholder="...apps.googleusercontent.com"
                  className="min-h-10 sm:min-h-8 w-full rounded-lg border border-neutral-300 bg-white px-3 py-1.5 font-mono focus:outline-none focus:border-[#008069]"
                />
              </div>
              <div>
                <label
                  htmlFor="backups-client-secret"
                  className="block font-medium text-neutral-700 mb-1"
                >
                  Client Secret{" "}
                  {backupConfig?.hasClientSecret && (
                    <span className="text-emerald-700">(Saved)</span>
                  )}
                </label>
                <input
                  id="backups-client-secret"
                  type="password"
                  value={googleClientSecret}
                  onChange={(e) => setGoogleClientSecret(e.target.value)}
                  placeholder={
                    backupConfig?.hasClientSecret
                      ? "Leave blank to keep saved"
                      : "Google Client Secret"
                  }
                  className="min-h-10 sm:min-h-8 w-full rounded-lg border border-neutral-300 bg-white px-3 py-1.5 font-mono focus:outline-none focus:border-[#008069]"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={savingConfig}
              onClick={() => void handleConnectGoogleDrive()}
              className="w-full min-h-11 sm:min-h-9 inline-flex items-center justify-center gap-2 rounded-xl border border-[#008069] bg-white px-4 py-2 text-xs font-semibold text-[#008069] hover:bg-[#e8f5f0] disabled:opacity-50 cursor-pointer transition-colors"
            >
              <Cloud className="h-4 w-4" />
              <span>
                {backupConfig?.hasOauthRefreshToken
                  ? "Reconnect Personal Google Drive"
                  : "Connect with Google Account (1-Click Sign-In)"}
              </span>
            </button>

            <input
              type="password"
              aria-label="Manual Google Refresh Token"
              value={googleOauthRefreshToken}
              onChange={(e) => setGoogleOauthRefreshToken(e.target.value)}
              placeholder={
                backupConfig?.hasOauthRefreshToken
                  ? "Google Drive token saved (leave blank to keep)"
                  : "Or paste a Google Refresh Token manually"
              }
              className="min-h-10 sm:min-h-8 w-full rounded-lg border border-neutral-300 bg-white px-3 py-1.5 font-mono focus:outline-none focus:border-[#008069]"
            />

            <button
              type="button"
              onClick={() => setShowServiceAccount((p) => !p)}
              className="text-[11px] font-medium text-neutral-600 hover:text-neutral-900 underline cursor-pointer"
            >
              {showServiceAccount
                ? "Hide Google Service Account options"
                : "Use a Google Service Account instead"}
            </button>

            {showServiceAccount && (
              <div className="space-y-2.5 pt-2 border-t border-neutral-200">
                <input
                  type="email"
                  aria-label="Service Account Email"
                  value={googleServiceAccountEmail}
                  onChange={(e) => setGoogleServiceAccountEmail(e.target.value)}
                  placeholder="backup@your-project.iam.gserviceaccount.com"
                  className="min-h-10 sm:min-h-8 w-full rounded-lg border border-neutral-300 bg-white px-3 py-1.5 font-mono focus:outline-none focus:border-[#008069]"
                />
                <textarea
                  rows={2}
                  aria-label="Service Account Private Key"
                  value={googlePrivateKey}
                  onChange={(e) => setGooglePrivateKey(e.target.value)}
                  placeholder={
                    backupConfig?.hasPrivateKey
                      ? "Private key saved (leave blank to keep)"
                      : "Paste PEM private key (BEGIN PRIVATE KEY)"
                  }
                  className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-1.5 font-mono focus:outline-none focus:border-[#008069]"
                />
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={savingConfig}
            className="w-full min-h-11 sm:min-h-9 inline-flex items-center justify-center gap-2 rounded-xl bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800 disabled:opacity-50 cursor-pointer"
          >
            <Save className="h-4 w-4" />
            <span>{savingConfig ? "Saving..." : "Save Schedule & Drive Settings"}</span>
          </button>
        </form>
      </div>

      {/* Bottom Grid: Schema Health & Activity History */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section className="xl:col-span-5 bg-white rounded-2xl border border-neutral-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-neutral-200 flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-[#008069]" />
            <h2 className="text-sm font-semibold text-neutral-900">
              PostgreSQL Schemas Included
            </h2>
          </div>
          <div className="divide-y divide-neutral-100">
            {databases.map((db) => (
              <div
                key={db.domain}
                className="px-5 py-3 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-neutral-900">{db.domain}</div>
                  <div className="text-[11px] text-neutral-500 truncate">
                    {db.description}
                  </div>
                </div>
                <div className="text-right shrink-0 tabular-nums">
                  <div className="font-semibold text-neutral-900">
                    {formatBytesLabel(db.sizeBytes)}
                  </div>
                  <div className="text-[11px] text-neutral-500">
                    {db.tablesCount} tables • {Number(db.totalRows).toLocaleString("en-IN")} rows
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="xl:col-span-7 bg-white rounded-2xl border border-neutral-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-neutral-200">
            <h2 className="text-sm font-semibold text-neutral-900">
              Recent Backup &amp; Restore History
            </h2>
          </div>
          {backupLogs.length === 0 ? (
            <div className="p-6 text-xs text-neutral-500 text-center">
              No backup activity logs recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-neutral-100 max-h-[380px] overflow-y-auto">
              {backupLogs.map((log) => {
                const badge = triggerLabel(log.triggerSource);
                const isErr =
                  log.status.includes("FAILED") || log.status.includes("ERROR");
                return (
                  <div key={log.id} className="px-5 py-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                        <span
                          className={`font-semibold ${
                            isErr ? "text-rose-700" : "text-emerald-700"
                          }`}
                        >
                          {log.status}
                        </span>
                      </div>
                      <span className="text-[11px] text-neutral-500">
                        {formatDateTimeIst(log.completedAt || log.startedAt)}
                      </span>
                    </div>
                    <p className="text-neutral-700">{log.detailsMessage}</p>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Restore Confirmation Dialog */}
      {restoreTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm database restore"
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white border border-neutral-200 shadow-2xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="h-9 w-9 rounded-full bg-amber-50 text-amber-700 inline-flex items-center justify-center shrink-0">
                  <ShieldAlert className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-neutral-900">
                    Restore Database Backup
                  </h3>
                  <p className="text-xs text-neutral-500">
                    This replaces live database tables with the selected backup.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={restoring}
                onClick={() => setRestoreTarget(null)}
                aria-label="Close restore dialog"
                className="min-w-9 min-h-9 inline-flex items-center justify-center rounded-lg text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 text-xs space-y-1">
              <div className="font-semibold text-neutral-900 break-all">
                {restoreTarget.fileName}
              </div>
              <div className="text-neutral-600">
                Created {formatDateTimeIst(restoreTarget.createdAt)} •{" "}
                {formatBytesLabel(restoreTarget.sizeBytes)}
              </div>
              <div className="text-emerald-700 font-medium pt-1">
                Safety guarantee: a fresh backup of your current live database is saved automatically before restoring.
              </div>
            </div>

            <div>
              <label
                htmlFor="restore-confirm-phrase"
                className="block text-xs font-medium text-neutral-700 mb-1"
              >
                Type <span className="font-mono font-bold">RESTORE</span> to proceed
              </label>
              <input
                id="restore-confirm-phrase"
                type="text"
                value={restoreConfirmInput}
                onChange={(e) => setRestoreConfirmInput(e.target.value)}
                placeholder="RESTORE"
                className="min-h-11 w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm font-mono uppercase focus:outline-none focus:border-neutral-900"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={restoring}
                onClick={() => setRestoreTarget(null)}
                className="min-h-11 sm:min-h-9 rounded-xl border border-neutral-200 bg-white px-4 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoring || restoreConfirmInput.trim() !== "RESTORE"}
                onClick={() => void handleConfirmRestore()}
                className="min-h-11 sm:min-h-9 inline-flex items-center gap-1.5 rounded-xl bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50 cursor-pointer"
              >
                {restoring ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                <span>{restoring ? "Restoring..." : "Restore Now"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
