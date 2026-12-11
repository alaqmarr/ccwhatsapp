"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Activity, CheckCircle2, Mail, Send, ShieldCheck } from "lucide-react";
import {
  ClassicConceptsMark,
  ClassicEdgeMark,
  formatDateTimeShortIst,
} from "@cc/ui";
import {
  formatDispatchTypeLabel,
  formatEmailStatusLabel,
  type EcosystemHealth,
  type EmailDispatchLog,
  type SmtpSummary,
  type SyncInfo,
} from "@/app/dashboard/teams/types";

export const EmailDispatchPanel = React.memo(function EmailDispatchPanel({
  canManage,
  canManageSmtp,
  smtpSummary,
  emailLogs,
  savingSmtp,
  sendingTestEmail,
  onSaveSmtpConfig,
  onSendTestEmail,
  onReload,
}: {
  canManage: boolean;
  canManageSmtp?: boolean;
  smtpSummary: SmtpSummary | null;
  emailLogs: EmailDispatchLog[];
  savingSmtp: boolean;
  sendingTestEmail: boolean;
  onSaveSmtpConfig: (input: {
    host: string;
    port: number;
    user: string;
    pass: string;
    from: string;
  }) => Promise<boolean>;
  onSendTestEmail: (toEmail: string) => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const [smtpHost, setSmtpHost] = useState<string>(
    smtpSummary?.host && !String(smtpSummary.host).includes("Shared Ecosystem")
      ? smtpSummary.host
      : "smtp.gmail.com"
  );
  const [smtpPort, setSmtpPort] = useState<number>(
    Number(smtpSummary?.port || 587)
  );
  const [smtpUser, setSmtpUser] = useState<string>("");
  const [smtpPass, setSmtpPass] = useState<string>("");
  const [smtpFrom, setSmtpFrom] = useState<string>(
    smtpSummary?.from || "Classic Concepts WhatsApp <noreply@classicconcepts.in>"
  );
  const [testEmailTarget, setTestEmailTarget] = useState<string>("");

  useEffect(() => {
    if (!smtpSummary) return;
    if (
      smtpSummary.host &&
      !String(smtpSummary.host).includes("Shared Ecosystem")
    ) {
      setSmtpHost(smtpSummary.host);
      setSmtpPort(Number(smtpSummary.port || 587));
    }
    if (smtpSummary.from) {
      setSmtpFrom(smtpSummary.from);
    }
  }, [smtpSummary]);

  const handleSaveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await onSaveSmtpConfig({
      host: smtpHost,
      port: smtpPort,
      user: smtpUser,
      pass: smtpPass,
      from: smtpFrom,
    });
    if (ok) setSmtpPass("");
  };

  const handleSendTestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSendTestEmail(testEmailTarget);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <div className="lg:col-span-5 space-y-4">
        <div className="bg-white rounded-xl border border-neutral-200 p-4 sm:p-5 space-y-4 shadow-2xs">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-neutral-900 flex items-center gap-1.5">
                <Mail className="w-4 h-4 text-[#008069]" />
                <span>Assignment Email Settings</span>
              </h2>
              <p className="text-xs text-neutral-600 mt-1">
                Whenever a chat is assigned or escalated to a staff member, we send an instant email with customer details and a 1-click Inbox link. If custom email settings are blank, alerts automatically relay through Classic Concepts or Classic Edge.
              </p>
            </div>
            <span
              className={`px-2 py-0.5 rounded text-[11px] font-semibold shrink-0 ${
                smtpSummary?.configured
                  ? "bg-emerald-100 text-emerald-900"
                  : "bg-amber-100 text-amber-900"
              }`}
            >
              {smtpSummary?.configured
                ? `Active (${smtpSummary.source})`
                : "Not Set"}
            </span>
          </div>

          {smtpSummary?.configured && (
            <div className="rounded-lg bg-emerald-50/70 border border-emerald-200 p-3 text-xs text-emerald-950 space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                <span>Connected: {smtpSummary.host}</span>
              </div>
              <div className="text-[11px] text-emerald-900">
                Account: {smtpSummary.userMasked} • From: {smtpSummary.from}
              </div>
            </div>
          )}

          {(canManageSmtp ?? canManage) && (
            <form onSubmit={(e) => void handleSaveSubmit(e)} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="sm:col-span-2">
                  <label htmlFor="smtp-host" className="block font-medium text-neutral-700 mb-1">
                    Mail Server Host
                  </label>
                  <input
                    id="smtp-host"
                    type="text"
                    required
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="smtp.gmail.com"
                    className="w-full rounded-lg border border-neutral-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label htmlFor="smtp-port" className="block font-medium text-neutral-700 mb-1">
                    Port
                  </label>
                  <input
                    id="smtp-port"
                    type="number"
                    required
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(Number(e.target.value))}
                    className="w-full rounded-lg border border-neutral-300 px-3 py-2"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="smtp-user" className="block font-medium text-neutral-700 mb-1">
                  Email Account / Username
                </label>
                <input
                  id="smtp-user"
                  type="text"
                  required
                  value={smtpUser}
                  onChange={(e) => setSmtpUser(e.target.value)}
                  placeholder="notifications@classicconcepts.in"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2"
                />
              </div>

              <div>
                <label htmlFor="smtp-pass" className="block font-medium text-neutral-700 mb-1">
                  Email App Password (leave blank to keep existing)
                </label>
                <input
                  id="smtp-pass"
                  type="password"
                  value={smtpPass}
                  onChange={(e) => setSmtpPass(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2"
                />
              </div>

              <div>
                <label htmlFor="smtp-from" className="block font-medium text-neutral-700 mb-1">
                  Sender Name &amp; Email
                </label>
                <input
                  id="smtp-from"
                  type="text"
                  value={smtpFrom}
                  onChange={(e) => setSmtpFrom(e.target.value)}
                  placeholder="Classic Concepts WhatsApp <noreply@classicconcepts.in>"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2"
                />
              </div>

              <button
                type="submit"
                disabled={savingSmtp}
                className="cc-btn cc-btn-primary w-full min-h-11 sm:min-h-9 cursor-pointer"
              >
                {savingSmtp ? "Saving..." : "Save Email Settings"}
              </button>
            </form>
          )}

          <form
            onSubmit={(e) => void handleSendTestSubmit(e)}
            className="pt-3 border-t border-neutral-100 space-y-2 text-xs"
          >
            <label htmlFor="test-email-target" className="block font-semibold text-neutral-800">
              Send Live Test Assignment Email
            </label>
            <div className="flex gap-2">
              <input
                id="test-email-target"
                type="email"
                value={testEmailTarget}
                onChange={(e) => setTestEmailTarget(e.target.value)}
                placeholder="Staff email (blank sends to your email)"
                className="flex-1 rounded-lg border border-neutral-300 px-3 py-2"
              />
              <button
                type="submit"
                disabled={sendingTestEmail}
                className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 cursor-pointer shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{sendingTestEmail ? "Sending..." : "Send Test"}</span>
              </button>
            </div>
          </form>
        </div>
      </div>

      <div className="lg:col-span-7 bg-white rounded-xl border border-neutral-200 p-4 sm:p-5 space-y-3 shadow-2xs">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-neutral-900">
            Recent Assignment & System Email Dispatches
          </h2>
          <button
            type="button"
            onClick={() => void onReload()}
            className="text-xs font-medium text-[#008069] hover:underline cursor-pointer"
          >
            Refresh Log
          </button>
        </div>

        {emailLogs.length === 0 ? (
          <div className="p-8 text-center text-xs text-neutral-500 border border-dashed border-neutral-200 rounded-lg">
            No email dispatches recorded yet. Assign a chat or click Send Test on the left to verify delivery.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[560px]">
              <thead>
                <tr className="border-b border-neutral-200 text-neutral-500">
                  <th className="py-2 pr-3 font-semibold">Type</th>
                  <th className="py-2 pr-3 font-semibold">Recipient</th>
                  <th className="py-2 pr-3 font-semibold">Subject</th>
                  <th className="py-2 pr-3 font-semibold">Status</th>
                  <th className="py-2 font-semibold">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {emailLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-2.5 pr-3 text-[11px] font-medium text-neutral-700">
                      {formatDispatchTypeLabel(log.dispatchType)}
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-neutral-900">
                        {log.recipientName || "Staff"}
                      </div>
                      <div className="text-[11px] text-neutral-500">
                        {log.recipientEmail}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 max-w-[230px]">
                      <div className="truncate text-neutral-800" title={log.subject}>
                        {log.subject}
                      </div>
                      {log.conversationId && (
                        <Link
                          href={`/dashboard/inbox?chat=${encodeURIComponent(log.conversationId)}`}
                          className="text-[11px] text-[#008069] hover:underline"
                        >
                          Open Chat →
                        </Link>
                      )}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                          log.status === "SENT"
                            ? "bg-emerald-100 text-emerald-900"
                            : log.status === "FAILED"
                            ? "bg-red-100 text-red-900"
                            : "bg-amber-100 text-amber-900"
                        }`}
                      >
                        {formatEmailStatusLabel(log.status)}
                      </span>
                      {log.errorMessage && (
                        <div
                          className="text-[11px] text-red-600 truncate max-w-[160px]"
                          title={log.errorMessage}
                        >
                          {log.errorMessage}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 text-[11px] text-neutral-500 whitespace-nowrap">
                      {formatDateTimeShortIst(log.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
});

export const EcosystemBridgesPanel = React.memo(function EcosystemBridgesPanel({
  ecosystemHealth,
  syncInfo,
}: {
  ecosystemHealth: EcosystemHealth | null;
  syncInfo: SyncInfo;
}) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
      <div className="bg-white rounded-2xl border border-neutral-200/80 p-4 space-y-2.5 cc-card-surface">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-neutral-900 flex items-center gap-1.5">
            <ClassicConceptsMark size={18} />
            <span>Classic Concepts</span>
          </span>
          <span
            className={`cc-pill cc-pill-sm text-[11px] font-semibold ${
              ecosystemHealth?.classicConcepts3003.online
                ? "bg-emerald-100 text-emerald-900"
                : "bg-amber-100 text-amber-900"
            }`}
          >
            <span>
              {ecosystemHealth?.classicConcepts3003.online
                ? "Connected"
                : ecosystemHealth?.classicConcepts3003.dbFallbackAvailable
                ? "Ready (Offline Backup)"
                : "Standby"}
            </span>
          </span>
        </div>
        <p className="text-xs text-neutral-600">
          Syncs acrylic product short links (ccapl.cc), live customer orders, contact form enquiries (reviewed by ACRIO), and shared email alerts.
        </p>
        <div className="text-[11px] text-neutral-500">
          classicconcepts.in • {syncInfo.classicConceptsCount} products cached
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-neutral-200/80 p-4 space-y-2.5 cc-card-surface">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-neutral-900 flex items-center gap-1.5">
            <ClassicEdgeMark size={18} />
            <span>Classic Edge 53</span>
          </span>
          <span
            className={`cc-pill cc-pill-sm text-[11px] font-semibold ${
              ecosystemHealth?.classicEdge3002.online
                ? "bg-emerald-100 text-emerald-900"
                : "bg-amber-100 text-amber-900"
            }`}
          >
            <span>
              {ecosystemHealth?.classicEdge3002.online
                ? "Connected"
                : ecosystemHealth?.classicEdge3002.dbFallbackAvailable
                ? "Ready (Offline Backup)"
                : "Standby"}
            </span>
          </span>
        </div>
        <p className="text-xs text-neutral-600">
          Syncs diamond polishing machines, consumables, machine order status lookups, and quote form enquiries into Sales Team Inbox.
        </p>
        <div className="text-[11px] text-neutral-500">
          classicedge53.com • {syncInfo.classicEdgeMachinesCount} machines cached
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-neutral-200/80 p-4 space-y-2.5 cc-card-surface">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-neutral-900 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#008069]" />
            <span>WhatsApp Hub</span>
          </span>
          <span className="cc-pill cc-pill-sm bg-[#e8f5f0] text-[#008069] text-[11px] font-semibold">
            <span>Online</span>
          </span>
        </div>
        <p className="text-xs text-neutral-600">
          Powers chat.ccapl.cc, track.ccapl.cc/{"{id}"} live order redirects, and ultra-short ccapl.cc/{"{6-char}"} shareable links.
        </p>
        <div className="text-[11px] text-neutral-500">
          Website enquiry bridge active • Live chat sync enabled
        </div>
      </div>
    </div>
  );
});
