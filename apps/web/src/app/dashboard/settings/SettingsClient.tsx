"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileUp,
  Link2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  ConfirmDialog,
  MetricStatCard,
  RATING_PUBLIC_DOMAIN,
  RATING_PUBLIC_ORIGIN,
  RATING_SECONDARY_DOMAIN,
  WhatsAppLogoIcon,
} from "@cc/ui";
import { formatDateTimeIst } from "@cc/ui/dates";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import { VoiceSttKeysCard } from "./VoiceSttKeysCard";

export interface PlatformSettingsState {
  ratingRedirectUrl: string;
  ratingClickCount: number;
  lastRatingClickAt: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
}

export function SettingsClient({
  initialData,
}: {
  initialData: {
    ratingOrigin: string;
    settings: PlatformSettingsState;
  };
}) {
  const [settings, setSettings] = useState<PlatformSettingsState>(
    initialData.settings
  );
  const [ratingOrigin, setRatingOrigin] = useState<string>(
    initialData.ratingOrigin || RATING_PUBLIC_ORIGIN
  );
  const [ratingUrlInput, setRatingUrlInput] = useState<string>(
    initialData.settings.ratingRedirectUrl || ""
  );
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const ratingDirtyRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // WhatsApp Chat Export (.txt / .zip) Importer state
  const [importPhone, setImportPhone] = useState("");
  const [importName, setImportName] = useState("");
  const [importBizSenders, setImportBizSenders] = useState("Classic Concepts, You");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const [importResult, setImportResult] = useState<{
    conversationId: string;
    customerName: string;
    customerPhone: string;
    importedCount: number;
    skippedDuplicates: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(""), 3200);
  }, []);

  const fetchSettings = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    setError("");
    try {
      const res = await fetch("/api/settings", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.settings) {
        setError(data.error || "Could not load settings.");
        return;
      }
      setSettings(data.settings);
      if (isManual || !ratingDirtyRef.current) {
        setRatingUrlInput(data.settings.ratingRedirectUrl || "");
        ratingDirtyRef.current = false;
      }
      if (data.ratingOrigin) setRatingOrigin(String(data.ratingOrigin));
    } catch {
      setError("Network error while loading settings.");
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const unsub = subscribeRealtimeEvent("settings:updated", (ev) => {
      try {
        const parsed = JSON.parse(ev.data || "{}") as {
          payload?: { settings?: PlatformSettingsState };
        };
        if (parsed.payload?.settings) {
          setSettings(parsed.payload.settings);
          if (!ratingDirtyRef.current) {
            setRatingUrlInput(parsed.payload.settings.ratingRedirectUrl || "");
          }
        }
      } catch {
        void fetchSettings(false);
      }
    });
    return unsub;
  }, [fetchSettings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ratingRedirectUrl: ratingUrlInput }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.settings) {
        setError(data.error || "Could not save rating link.");
        return;
      }
      setSettings(data.settings);
      setRatingUrlInput(data.settings.ratingRedirectUrl || "");
      ratingDirtyRef.current = false;
      showToast(
        data.settings.ratingRedirectUrl
          ? "Rating link saved. All visits to rate.ccapl.cc now redirect there."
          : "Rating link cleared."
      );
    } catch {
      setError("Network error while saving rating link.");
    } finally {
      setSaving(false);
    }
  };

  const handleClearLink = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ratingRedirectUrl: "" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.settings) {
        setError(data.error || "Could not clear rating link.");
        return;
      }
      setSettings(data.settings);
      setRatingUrlInput("");
      ratingDirtyRef.current = false;
      setConfirmClearOpen(false);
      showToast("Rating destination link cleared.");
    } catch {
      setError("Network error while clearing rating link.");
    } finally {
      setSaving(false);
    }
  };

  const handleResetClicks = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resetRatingClicks: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.settings) {
        setError(data.error || "Could not reset click count.");
        return;
      }
      setSettings(data.settings);
      setConfirmResetOpen(false);
      showToast("Customer click count reset to 0.");
    } catch {
      setError("Network error while resetting click count.");
    } finally {
      setSaving(false);
    }
  };

  const copyRatingUrl = async () => {
    try {
      await navigator.clipboard.writeText(ratingOrigin);
      setCopied(true);
      showToast(`Copied ${ratingOrigin}`);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast(`Copy link: ${ratingOrigin}`);
    }
  };

  const handleImportChat = async (e: React.FormEvent) => {
    e.preventDefault();
    setImportError("");
    setImportResult(null);
    if (!importPhone.trim()) {
      setImportError("Please enter the customer's WhatsApp phone number.");
      return;
    }
    if (!importFile) {
      setImportError("Please choose a WhatsApp Export Chat (.txt or .zip) file.");
      return;
    }

    setImporting(true);
    try {
      const form = new FormData();
      form.append("customerPhone", importPhone.trim());
      if (importName.trim()) form.append("customerName", importName.trim());
      if (importBizSenders.trim()) {
        form.append("businessSenderNames", importBizSenders.trim());
      }
      form.append("file", importFile);

      const res = await fetch("/api/chats/import", {
        method: "POST",
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setImportError(data.error || "Could not import WhatsApp chat.");
        return;
      }
      setImportResult({
        conversationId: String(data.conversationId),
        customerName: String(data.customerName || importName || importPhone),
        customerPhone: String(data.customerPhone || importPhone),
        importedCount: Number(data.importedCount ?? 0),
        skippedDuplicates: Number(data.skippedDuplicates ?? 0),
      });
      showToast(`Imported ${data.importedCount ?? 0} messages.`);
    } catch {
      setImportError("Network error while importing WhatsApp chat.");
    } finally {
      setImporting(false);
    }
  };

  const isConfigured = Boolean(settings.ratingRedirectUrl);
  const ratingUnchanged =
    ratingUrlInput.trim() === (settings.ratingRedirectUrl || "").trim();
  const lastUpdatedLabel = settings.updatedAt
    ? formatDateTimeIst(settings.updatedAt)
    : "Not updated yet";
  const lastClickLabel = settings.lastRatingClickAt
    ? `Last tap ${formatDateTimeIst(settings.lastRatingClickAt)}`
    : "Waiting for first customer tap";

  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-5">
      {(refreshing || saving) && (
        <div
          aria-hidden="true"
          className="cc-progress-indeterminate rounded-full -mt-2"
        />
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm z-50 rounded-xl bg-neutral-900 text-white px-4 py-2.5 text-xs font-medium shadow-lg flex items-center justify-center sm:justify-start gap-2 [overflow-wrap:anywhere] cc-toast-in"
        >
          <Check className="w-4 h-4 text-[#00a884] shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-200 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-neutral-900">
            Settings
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Control public link redirects ({RATING_PUBLIC_DOMAIN} &amp; {RATING_SECONDARY_DOMAIN}), trusted team desk numbers, and WhatsApp chat imports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isConfigured && (
            <a
              href="/rate?preview=1"
              target="_blank"
              rel="noreferrer"
              className="cc-press cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8"
            >
              <ExternalLink className="w-3.5 h-3.5 text-[#008069]" />
              <span>Test Redirect</span>
            </a>
          )}
          <button
            type="button"
            onClick={() => void fetchSettings(true)}
            disabled={refreshing}
            className="cc-press cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </button>
        </div>
      </div>

      {/* Stat Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricStatCard
          label="Rating Link"
          value={RATING_PUBLIC_DOMAIN}
          subtext="Share this fixed link in WhatsApp messages"
          accent="emerald"
        />
        <MetricStatCard
          label="Status"
          value={isConfigured ? "Active" : "Not Set"}
          subtext={
            isConfigured
              ? "Customers redirect right away"
              : "Add your review page link below"
          }
          accent={isConfigured ? "blue" : "amber"}
        />
        <MetricStatCard
          label="Customer Taps"
          value={String(settings.ratingClickCount || 0)}
          subtext={lastClickLabel}
          accent="emerald"
        />
        <MetricStatCard
          label="Last Saved"
          value={settings.updatedByName || "System"}
          subtext={lastUpdatedLabel}
          accent="blue"
        />
      </div>

      {/* Main Rating Redirect Settings Card */}
      <section className="rounded-2xl border border-neutral-200/85 bg-white p-5 sm:p-6 space-y-5 shadow-2xs">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-100 pb-4">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-neutral-900 flex items-center gap-2">
              <Link2 className="w-4 h-4 text-[#008069]" />
              <span>Customer Rating Redirect</span>
            </h2>
            <p className="text-xs text-neutral-600">
              Anyone who opens <strong>{ratingOrigin}</strong> is sent straight to the link saved below.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 flex items-center gap-2 text-xs">
              <span className="font-mono font-semibold text-neutral-900">
                {ratingOrigin}
              </span>
              <button
                type="button"
                onClick={copyRatingUrl}
                className="cc-press inline-flex items-center gap-1 rounded-lg bg-white border border-neutral-200 px-2.5 py-1 min-h-11 sm:min-h-7 text-[11px] font-semibold text-neutral-800 hover:bg-neutral-50 cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="w-3 h-3 text-[#008069]" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3 text-neutral-600" />
                    <span>Copy Link</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSave} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="rating-redirect-url"
              className="block text-xs font-semibold text-neutral-800"
            >
              Destination Review or Rating Link
            </label>
            <input
              id="rating-redirect-url"
              type="text"
              value={ratingUrlInput}
              onChange={(e) => {
                const next = e.target.value;
                setRatingUrlInput(next);
                ratingDirtyRef.current =
                  next !== (settings.ratingRedirectUrl || "");
                if (error) setError("");
              }}
              placeholder="https://g.page/r/your-google-review-link/review"
              className="w-full rounded-xl border border-neutral-300 bg-white px-3.5 py-2.5 text-sm text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
            />
            <p className="text-xs text-neutral-600">
              Paste your Google Review link, feedback form link, or survey link starting with https://. You can change it anytime without editing WhatsApp templates.
            </p>
          </div>

          <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-3 text-xs text-neutral-700 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 [overflow-wrap:anywhere]">
              <span className="font-semibold text-neutral-900 block">
                Current Active Destination
              </span>
              {isConfigured ? (
                <a
                  href={settings.ratingRedirectUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[#008069] hover:underline font-mono break-all"
                >
                  {settings.ratingRedirectUrl}
                </a>
              ) : (
                <span className="text-amber-700 font-medium">
                  No link set yet. Visitors see a friendly placeholder page until you save a link.
                </span>
              )}
            </div>

            {settings.ratingClickCount > 0 && (
              <button
                type="button"
                onClick={() => setConfirmResetOpen(true)}
                disabled={saving}
                className="cc-press cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-60"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Tap Count</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={saving || ratingUnchanged}
                className="cc-press cc-btn cc-btn-primary min-h-11 sm:min-h-9 px-4 py-2 cursor-pointer disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? "Saving..." : "Save Rating Link"}</span>
              </button>

              {isConfigured && (
                <button
                  type="button"
                  onClick={() => setConfirmClearOpen(true)}
                  disabled={saving}
                  className="cc-press cc-btn cc-btn-sm min-h-11 sm:min-h-9 border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 px-3.5 py-2 cursor-pointer disabled:opacity-60"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear Link</span>
                </button>
              )}
            </div>

            <span className="text-[11px] text-neutral-500">
              Updates go live right away without restarting.
            </span>
          </div>
        </form>
      </section>

      <VoiceSttKeysCard onToast={showToast} />

      {/* Trusted Desk Numbers & WhatsApp Export Chat Importer */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-5 rounded-2xl border border-neutral-200/85 bg-white p-5 sm:p-6 space-y-4 shadow-2xs">
          <div className="space-y-1 border-b border-neutral-100 pb-3.5">
            <h2 className="text-base font-bold text-neutral-900 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#008069]" />
              <span>Trusted WhatsApp Desk Numbers</span>
            </h2>
            <p className="text-xs text-neutral-600">
              These owner and team phone numbers have full desk access and are excluded from automated customer bot replies.
            </p>
          </div>

          <div className="space-y-2">
            {[
              { phone: "+91 89777 65660", label: "Owner / Team Desk" },
              { phone: "+91 73372 22874", label: "Owner / Team Desk" },
              { phone: "+91 98490 50752", label: "Primary Owner Desk" },
              { phone: "+91 96184 43558", label: "Secondary Owner Desk" },
            ].map((entry) => (
              <div
                key={entry.phone}
                className="flex items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 text-xs"
              >
                <div>
                  <div className="font-mono font-semibold text-neutral-900">
                    {entry.phone}
                  </div>
                  <div className="text-[11px] text-neutral-500">{entry.label}</div>
                </div>
                <span className="cc-pill cc-pill-sm bg-[#e8f5f0] text-[#008069] border border-[#a7dfd0] text-[11px] font-semibold">
                  Trusted Desk
                </span>
              </div>
            ))}
          </div>

          <p className="text-[11px] text-neutral-500 leading-relaxed">
            When your WhatsApp Business account is live, any valid customer number can message you. If you switch to test mode, add test recipient numbers once in your WhatsApp Business settings.
          </p>
        </section>

        <section className="xl:col-span-7 rounded-2xl border border-neutral-200/85 bg-white p-5 sm:p-6 space-y-4 shadow-2xs">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-100 pb-3.5">
            <div className="space-y-1 max-w-xl">
              <h2 className="text-base font-bold text-neutral-900 flex items-center gap-2">
                <FileUp className="w-4 h-4 text-[#008069]" />
                <span>Import WhatsApp Chat History (.txt / .zip)</span>
              </h2>
              <p className="text-xs text-neutral-600">
                WhatsApp does not pull old chat history automatically after initial setup. Upload an exported chat here to bring customer history straight into your inbox.
              </p>
            </div>
            <a
              href="/downloads/Classic-Concepts-Staff-Import-Export-Guide.pdf"
              target="_blank"
              rel="noreferrer"
              className="cc-press cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 shrink-0"
            >
              <Download className="w-3.5 h-3.5 text-[#008069]" />
              <span>Staff Guide (PDF)</span>
            </a>
          </div>

          {importError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
            >
              {importError}
            </div>
          )}

          {importResult && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-xl border border-emerald-200 bg-emerald-50/75 px-4 py-3 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-3"
            >
              <div>
                <div className="font-semibold">
                  Imported {importResult.importedCount} message
                  {importResult.importedCount === 1 ? "" : "s"} for {importResult.customerName}
                </div>
                <div className="text-[11px] text-emerald-800">
                  {importResult.customerPhone}
                  {importResult.skippedDuplicates > 0
                    ? ` (${importResult.skippedDuplicates} duplicates skipped)`
                    : ""}
                </div>
              </div>
              <Link
                href={`/dashboard/inbox?chat=${encodeURIComponent(importResult.conversationId)}`}
                className="cc-press cc-btn cc-btn-sm bg-[#008069] hover:bg-[#006e5a] text-white min-h-11 sm:min-h-8"
              >
                <WhatsAppLogoIcon className="w-3.5 h-3.5" />
                <span>Open Chat</span>
              </Link>
            </div>
          )}

          <form onSubmit={handleImportChat} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="import-phone"
                  className="block text-xs font-semibold text-neutral-800"
                >
                  Customer WhatsApp Number
                </label>
                <input
                  id="import-phone"
                  type="tel"
                  value={importPhone}
                  onChange={(e) => setImportPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="import-name"
                  className="block text-xs font-semibold text-neutral-800"
                >
                  Customer Name (optional)
                </label>
                <input
                  id="import-name"
                  type="text"
                  value={importName}
                  onChange={(e) => setImportName(e.target.value)}
                  placeholder="Detected from export if empty"
                  className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="import-biz-senders"
                  className="block text-xs font-semibold text-neutral-800"
                >
                  Your Business Name in Export
                </label>
                <input
                  id="import-biz-senders"
                  type="text"
                  value={importBizSenders}
                  onChange={(e) => setImportBizSenders(e.target.value)}
                  placeholder="Classic Concepts, You"
                  className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="import-file"
                  className="block text-xs font-semibold text-neutral-800"
                >
                  WhatsApp Export File (.txt or .zip)
                </label>
                <input
                  id="import-file"
                  type="file"
                  accept=".txt,.zip,text/plain,application/zip"
                  onChange={(e) => setImportFile(e.target.files?.[0] || null)}
                  className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-xs text-neutral-700 file:mr-3 file:rounded-lg file:border-0 file:bg-neutral-100 file:px-2.5 file:py-1 file:text-xs file:font-semibold file:text-neutral-800 hover:file:bg-neutral-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 cursor-pointer"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-[11px] text-neutral-500">
                On phone: Open WhatsApp chat, tap Menu &rarr; More &rarr; Export Chat &rarr; Without Media.
              </span>
              <button
                type="submit"
                disabled={importing}
                className="cc-press cc-btn bg-neutral-900 hover:bg-neutral-800 text-white min-h-11 sm:min-h-9 px-4 py-2 cursor-pointer disabled:opacity-60"
              >
                <FileUp className="w-3.5 h-3.5" />
                <span>{importing ? "Importing..." : "Import Chat History"}</span>
              </button>
            </div>
          </form>
        </section>
      </div>

      <ConfirmDialog
        open={confirmClearOpen}
        title="Clear customer rating link?"
        description="Customers who open rate.ccapl.cc will see a placeholder page until a new destination link is saved."
        confirmLabel="Clear Link"
        destructive
        busy={saving}
        onConfirm={() => void handleClearLink()}
        onCancel={() => setConfirmClearOpen(false)}
      />

      <ConfirmDialog
        open={confirmResetOpen}
        title="Reset rating click count?"
        description="This sets the customer tap counter back to zero. Your destination link will stay the same."
        confirmLabel="Reset Count"
        busy={saving}
        onConfirm={() => void handleResetClicks()}
        onCancel={() => setConfirmResetOpen(false)}
      />
    </div>
  );
}
