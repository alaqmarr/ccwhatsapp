"use client";

import React from "react";
import { Activity, AlertTriangle, CheckCircle2, Loader2, RefreshCw, RotateCcw } from "lucide-react";
import { formatDateTimeShortIst } from "@cc/ui";
import type { EcosystemSystemHealth } from "./issues-types";

export type IssuesAutoFixType =
  | "SYNC_SHORTLINKS"
  | "REFRESH_CATALOG_CACHE"
  | "RETRY_FAILED_JOBS"
  | "RECOVER_STUCK_JOBS";

function formatHeartbeatAge(ageSeconds: number): string {
  if (!Number.isFinite(ageSeconds) || ageSeconds < 0) return "Unknown";
  if (ageSeconds < 60) return `${Math.round(ageSeconds)}s ago`;
  const mins = Math.floor(ageSeconds / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
}

export const IssuesSystemHealthPanel = React.memo(function IssuesSystemHealthPanel({
  systemHealth,
  fixing,
  onAutoFix,
}: {
  systemHealth?: EcosystemSystemHealth;
  fixing: string | null;
  onAutoFix: (fixType: IssuesAutoFixType) => void;
}) {
  if (!systemHealth) return null;

  const { workers, queueCounts, recentFailedJobs, metaErrors24h } = systemHealth;
  const anyStaleWorker = workers.some((w) => w.isStale);

  return (
    <div className="bg-white border border-neutral-200 rounded-xl p-4 sm:p-5 shadow-2xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#008069]" />
            <h2 className="text-sm font-bold text-neutral-900">
              Live Worker, Queue &amp; Meta Delivery Health
            </h2>
            {anyStaleWorker || queueCounts.stuckProcessing > 0 ? (
              <span className="px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200 text-[11px] font-semibold">
                Needs Attention
              </span>
            ) : (
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold">
                Healthy
              </span>
            )}
          </div>
          <p className="text-xs text-neutral-600">
            Real-time background worker status, pending and failed job counts, and last 24 hour Meta delivery blocks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {queueCounts.stuckProcessing > 0 && (
            <button
              type="button"
              disabled={Boolean(fixing)}
              onClick={() => onAutoFix("RECOVER_STUCK_JOBS")}
              className="cc-btn cc-btn-sm bg-red-600 hover:bg-red-700 text-white min-h-10 sm:min-h-8 disabled:opacity-50 cursor-pointer"
            >
              {fixing === "RECOVER_STUCK_JOBS" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>Recover Stuck Jobs ({queueCounts.stuckProcessing})</span>
            </button>
          )}
          {queueCounts.failed > 0 && (
            <button
              type="button"
              disabled={Boolean(fixing)}
              onClick={() => onAutoFix("RETRY_FAILED_JOBS")}
              className="cc-btn cc-btn-sm cc-btn-primary min-h-10 sm:min-h-8 disabled:opacity-50 cursor-pointer"
            >
              {fixing === "RETRY_FAILED_JOBS" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              <span>Retry Failed Jobs ({queueCounts.failed})</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3 space-y-2">
          <div className="text-xs font-bold text-neutral-700">Background Workers</div>
          {workers.length === 0 ? (
            <div className="text-xs text-amber-700 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>No worker heartbeat recorded yet.</span>
            </div>
          ) : (
            <div className="space-y-1.5">
              {workers.map((w) => (
                <div
                  key={w.workerName}
                  className="flex items-center justify-between gap-2 text-xs bg-white border border-neutral-200 rounded-md px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-neutral-800 truncate">
                      {w.workerName}
                    </div>
                    <div className="text-[11px] text-neutral-500">
                      Last beat {formatHeartbeatAge(w.ageSeconds)} ({w.processedCount} processed)
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border shrink-0 ${
                      w.isStale
                        ? "bg-red-50 text-red-700 border-red-200"
                        : "bg-emerald-50 text-emerald-700 border-emerald-200"
                    }`}
                  >
                    {w.isStale ? "Stalled" : "Online"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3 space-y-2">
          <div className="text-xs font-bold text-neutral-700">Job Queue Counts</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
            <div className="bg-white border border-neutral-200 rounded-md px-2.5 py-1.5">
              <div className="text-[11px] text-neutral-500">Pending</div>
              <div className="font-bold text-neutral-900 tabular-nums">{queueCounts.pending}</div>
            </div>
            <div className="bg-white border border-neutral-200 rounded-md px-2.5 py-1.5">
              <div className="text-[11px] text-neutral-500">Active</div>
              <div className="font-bold text-neutral-900 tabular-nums">{queueCounts.processing}</div>
            </div>
            <div className="bg-white border border-neutral-200 rounded-md px-2.5 py-1.5">
              <div className="text-[11px] text-neutral-500">Stuck (&gt;90s)</div>
              <div
                className={`font-bold tabular-nums ${
                  queueCounts.stuckProcessing > 0 ? "text-red-700" : "text-neutral-900"
                }`}
              >
                {queueCounts.stuckProcessing}
              </div>
            </div>
            <div className="bg-white border border-neutral-200 rounded-md px-2.5 py-1.5">
              <div className="text-[11px] text-neutral-500">Failed</div>
              <div
                className={`font-bold tabular-nums ${
                  queueCounts.failed > 0 ? "text-amber-700" : "text-neutral-900"
                }`}
              >
                {queueCounts.failed}
              </div>
            </div>
            <div className="bg-white border border-neutral-200 rounded-md px-2.5 py-1.5 col-span-2 sm:col-span-2">
              <div className="text-[11px] text-neutral-500">Completed</div>
              <div className="font-bold text-emerald-700 tabular-nums">{queueCounts.completed}</div>
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3 space-y-2">
          <div className="text-xs font-bold text-neutral-700">Meta Delivery Alerts (24h)</div>
          <div className="space-y-1.5 text-xs">
            <div className="flex items-center justify-between bg-white border border-neutral-200 rounded-md px-2.5 py-1.5">
              <span className="text-neutral-700">Marketing Cap (Code 131049)</span>
              <span
                className={`font-bold tabular-nums ${
                  metaErrors24h.code131049 > 0 ? "text-amber-700" : "text-neutral-900"
                }`}
              >
                {metaErrors24h.code131049}
              </span>
            </div>
            <div className="flex items-center justify-between bg-white border border-neutral-200 rounded-md px-2.5 py-1.5">
              <span className="text-neutral-700">Media Format Block (Code 131053)</span>
              <span
                className={`font-bold tabular-nums ${
                  metaErrors24h.code131053 > 0 ? "text-amber-700" : "text-neutral-900"
                }`}
              >
                {metaErrors24h.code131053}
              </span>
            </div>
            <div className="flex items-center justify-between bg-white border border-neutral-200 rounded-md px-2.5 py-1.5">
              <span className="text-neutral-700">Total Outbound Failures (24h)</span>
              <span className="font-bold text-neutral-900 tabular-nums">
                {metaErrors24h.totalFailed}
              </span>
            </div>
          </div>
        </div>
      </div>

      {recentFailedJobs.length > 0 ? (
        <div className="rounded-lg border border-red-200 bg-red-50/40 p-3 space-y-2">
          <div className="text-xs font-bold text-red-900">
            Recent Failed or Stuck Jobs ({recentFailedJobs.length})
          </div>
          <div className="divide-y divide-red-100 bg-white rounded-md border border-red-200/80">
            {recentFailedJobs.map((job) => (
              <div
                key={job.id}
                className="px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-neutral-900">{job.queueName}</span>
                    <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-700 text-[11px] font-medium">
                      {job.status} (tries: {job.attempts})
                    </span>
                  </div>
                  {job.errorText && (
                    <div className="text-[11px] text-red-700 break-words">{job.errorText}</div>
                  )}
                </div>
                <span className="text-[11px] text-neutral-500 shrink-0 tabular-nums">
                  {job.createdAt ? formatDateTimeShortIst(job.createdAt) : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-1.5 text-xs text-emerald-700 font-medium">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>Zero failed or stalled jobs in the queue right now.</span>
        </div>
      )}
    </div>
  );
});
