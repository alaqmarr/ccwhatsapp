"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import type { BulkRetryJob, BulkRetryJobItemStage } from "@/app/dashboard/failed-messages/types";
import { dashboardKeys } from "@/lib/dashboard-queries";
import { parseRealtimeEventPayload, subscribeRealtimeEvent } from "@/lib/realtime-client";

export const BULK_RETRY_JOB_START_EVENT = "cc:bulk-retry-job-start";
const STORAGE_KEY_JOB_ID = "cc_active_bulk_retry_job_id";
const STORAGE_KEY_MINIMIZED = "cc_active_bulk_retry_minimized";

export function dispatchBulkRetryJobStart(job: BulkRetryJob) {
  try {
    window.localStorage.setItem(STORAGE_KEY_JOB_ID, job.id);
    window.localStorage.setItem(STORAGE_KEY_MINIMIZED, "0");
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(BULK_RETRY_JOB_START_EVENT, { detail: job }));
}

function stageBadge(stage: BulkRetryJobItemStage): {
  label: string;
  cls: string;
  icon: React.ReactNode;
} {
  switch (stage) {
    case "PREPARING":
      return {
        label: "Preparing",
        cls: "bg-amber-50 text-amber-800 border-amber-200",
        icon: <Loader2 className="h-3 w-3 animate-spin" />,
      };
    case "COOLDOWN":
      return {
        label: "Safe wait",
        cls: "bg-neutral-100 text-neutral-700 border-neutral-300",
        icon: <Clock className="h-3 w-3" />,
      };
    case "SENDING":
      return {
        label: "Sending",
        cls: "bg-emerald-50 text-emerald-700 border-emerald-200",
        icon: <Loader2 className="h-3 w-3 animate-spin" />,
      };
    case "SENT":
      return {
        label: "Sent",
        cls: "bg-emerald-50 text-emerald-700 border-emerald-200",
        icon: <Check className="h-3 w-3" />,
      };
    case "DELIVERED":
      return {
        label: "Delivered",
        cls: "bg-emerald-100 text-emerald-800 border-emerald-300",
        icon: <CheckCheck className="h-3 w-3" />,
      };
    case "READ":
      return {
        label: "Read",
        cls: "bg-sky-50 text-sky-700 border-sky-200",
        icon: <CheckCheck className="h-3 w-3" />,
      };
    case "FAILED":
      return {
        label: "Failed",
        cls: "bg-rose-50 text-rose-700 border-rose-200",
        icon: <AlertCircle className="h-3 w-3" />,
      };
    case "SKIPPED":
      return {
        label: "Skipped",
        cls: "bg-neutral-100 text-neutral-600 border-neutral-200",
        icon: <Clock className="h-3 w-3" />,
      };
    default:
      return {
        label: "Queued",
        cls: "bg-neutral-50 text-neutral-600 border-neutral-200",
        icon: <Clock className="h-3 w-3" />,
      };
  }
}

export function BulkRetryJobTray({
  userStatus,
  userRole,
}: {
  userStatus: string;
  userRole: string;
}) {
  const queryClient = useQueryClient();
  const [job, setJob] = useState<BulkRetryJob | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const [controlErr, setControlErr] = useState<string | null>(null);
  const activeItemRef = useRef<HTMLDivElement | null>(null);

  const isEligible = userStatus === "ACTIVE" && userRole !== "CLIENT";

  const persistMinState = useCallback((nextMin: boolean) => {
    setMinimized(nextMin);
    try {
      window.localStorage.setItem(STORAGE_KEY_MINIMIZED, nextMin ? "1" : "0");
    } catch {
      // ignore
    }
  }, []);

  const dismissJob = useCallback(() => {
    setJob(null);
    setControlErr(null);
    try {
      window.localStorage.removeItem(STORAGE_KEY_JOB_ID);
      window.localStorage.removeItem(STORAGE_KEY_MINIMIZED);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!isEligible) return;
    let cancelled = false;
    let savedId = "";
    let savedMin = false;
    try {
      savedId = window.localStorage.getItem(STORAGE_KEY_JOB_ID) || "";
      savedMin = window.localStorage.getItem(STORAGE_KEY_MINIMIZED) === "1";
    } catch {
      savedId = "";
    }

    const loadInitial = async () => {
      try {
        if (savedId) {
          const r = await fetch(`/api/failed-messages?jobId=${encodeURIComponent(savedId)}`, {
            cache: "no-store",
          });
          if (r.ok) {
            const d = await r.json().catch(() => null);
            if (!cancelled && d?.ok && d?.job) {
              setJob(d.job as BulkRetryJob);
              setMinimized(savedMin);
              return;
            }
          }
        }
        const rAll = await fetch("/api/failed-messages?activeJobs=1", { cache: "no-store" });
        if (rAll.ok) {
          const dAll = await rAll.json().catch(() => null);
          const list = Array.isArray(dAll?.jobs) ? (dAll.jobs as BulkRetryJob[]) : [];
          const live = list.find(
            (it) =>
              it.status === "RUNNING" ||
              it.status === "PAUSED" ||
              it.status === "RATE_LIMITED_PAUSED"
          );
          if (!cancelled && live) {
            setJob(live);
            setMinimized(savedMin);
            try {
              window.localStorage.setItem(STORAGE_KEY_JOB_ID, live.id);
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore network errors on mount
      }
    };
    void loadInitial();

    const onStart = (ev: Event) => {
      const detail = (ev as CustomEvent<BulkRetryJob>).detail;
      if (detail && detail.id) {
        setJob(detail);
        setMinimized(false);
        setControlErr(null);
      }
    };
    window.addEventListener(BULK_RETRY_JOB_START_EVENT, onStart);
    return () => {
      cancelled = true;
      window.removeEventListener(BULK_RETRY_JOB_START_EVENT, onStart);
    };
  }, [isEligible]);

  const activeJobId = job?.id || "";
  const isJobActive =
    job?.status === "RUNNING" ||
    job?.status === "PAUSED" ||
    job?.status === "RATE_LIMITED_PAUSED";

  useEffect(() => {
    if (!isEligible || !activeJobId) return;

    const u1 = subscribeRealtimeEvent("failed_retry:job_update", (ev) => {
      const payload = parseRealtimeEventPayload(ev) as {
        jobId?: string;
        job?: BulkRetryJob;
      } | null;
      if (payload?.jobId === activeJobId && payload.job) {
        setJob(payload.job);
        void queryClient.invalidateQueries({ queryKey: dashboardKeys.failedMessagesRoot });
      }
    });

    const refreshFromServer = () => {
      fetch(`/api/failed-messages?jobId=${encodeURIComponent(activeJobId)}`, {
        cache: "no-store",
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.ok && d?.job) {
            setJob(d.job as BulkRetryJob);
          }
        })
        .catch(() => {});
    };

    const u2 = subscribeRealtimeEvent("message:status", () => {
      refreshFromServer();
    });

    // Poll every 2s while active, and 4s while completed for delivery receipts
    const intervalMs = isJobActive ? 2000 : 4000;
    let ticks = 0;
    const timer = window.setInterval(() => {
      ticks += 1;
      if (!isJobActive && ticks > 8) {
        window.clearInterval(timer);
        return;
      }
      refreshFromServer();
    }, intervalMs);

    return () => {
      u1();
      u2();
      window.clearInterval(timer);
    };
  }, [activeJobId, isEligible, isJobActive, queryClient]);

  useEffect(() => {
    if (!minimized && activeItemRef.current) {
      activeItemRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [job?.currentIndex, minimized]);

  const runJobAction = useCallback(
    async (action: "pause_bulk_retry_job" | "resume_bulk_retry_job" | "cancel_bulk_retry_job") => {
      if (!job || controlBusy) return;
      setControlBusy(true);
      setControlErr(null);
      try {
        const res = await fetch("/api/failed-messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, jobId: job.id }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok || !d?.ok || !d?.job) {
          setControlErr(String(d?.error || "Could not update retry job."));
          return;
        }
        setJob(d.job as BulkRetryJob);
        void queryClient.invalidateQueries({ queryKey: dashboardKeys.failedMessagesRoot });
      } catch {
        setControlErr("Network error while updating retry job.");
      } finally {
        setControlBusy(false);
      }
    },
    [controlBusy, job, queryClient]
  );

  const doneCount = useMemo(() => {
    if (!job) return 0;
    return (
      job.counts.sent +
      job.counts.delivered +
      job.counts.read +
      job.counts.failed +
      job.counts.skipped
    );
  }, [job]);

  if (!isEligible || !job) return null;

  const total = Math.max(1, job.counts.total);
  const progressPct = Math.min(100, Math.round((doneCount / total) * 100));
  const deliveredOrRead = job.counts.delivered + job.counts.read;
  const sentTotal = job.counts.sent + deliveredOrRead;

  if (minimized) {
    return (
      <div className="fixed bottom-4 right-4 z-50 max-w-[calc(100vw-2rem)]">
        <div className="flex items-center gap-2 rounded-full border border-neutral-200 bg-white px-3.5 py-2 shadow-lg">
          <button
            type="button"
            onClick={() => persistMinState(false)}
            className="inline-flex items-center gap-2.5 text-left cursor-pointer min-h-9"
          >
            {isJobActive ? (
              <Loader2 className="h-4 w-4 text-emerald-600 animate-spin shrink-0" />
            ) : (
              <CheckCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold text-neutral-900 truncate">
                Retry Queue {doneCount}/{total}
              </div>
              <div className="text-[11px] text-neutral-600 truncate">
                {sentTotal} sent ({deliveredOrRead} delivered)
                {job.counts.failed > 0 ? `, ${job.counts.failed} failed` : ""}
              </div>
            </div>
            <Maximize2 className="h-3.5 w-3.5 text-neutral-500 shrink-0" />
          </button>
          {!isJobActive && (
            <button
              type="button"
              onClick={dismissJob}
              aria-label="Close retry queue summary"
              className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-label="Background message retry queue"
      className="fixed bottom-3 right-3 sm:bottom-5 sm:right-5 z-50 w-[min(560px,calc(100vw-1.5rem))] rounded-2xl border border-neutral-200 bg-white shadow-2xl overflow-hidden flex flex-col max-h-[80dvh]"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-neutral-200 bg-neutral-50 flex items-center justify-between gap-3">
        <div className="min-w-0 flex items-center gap-2.5">
          {isJobActive ? (
            <span className="h-8 w-8 rounded-full bg-emerald-100 text-emerald-700 inline-flex items-center justify-center shrink-0">
              <Loader2 className="h-4 w-4 animate-spin" />
            </span>
          ) : (
            <span className="h-8 w-8 rounded-full bg-emerald-50 text-emerald-700 inline-flex items-center justify-center shrink-0">
              <ShieldCheck className="h-4 w-4" />
            </span>
          )}
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-neutral-900 truncate">
              {job.status === "RUNNING"
                ? "Sending Retries Safely in Background"
                : job.status === "PAUSED"
                ? "Retry Queue Paused"
                : job.status === "RATE_LIMITED_PAUSED"
                ? "Retry Queue Paused for Meta Safety"
                : job.status === "CANCELLED"
                ? "Retry Queue Cancelled"
                : "Retry Queue Complete"}
            </h2>
            <p className="text-[11px] text-neutral-600 truncate">
              {doneCount} of {total} processed • Safe 2.5 to 4 sec spacing prevents Meta blocking
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => persistMinState(true)}
            title="Minimize to corner pill"
            aria-label="Minimize retry queue dialog"
            className="min-w-10 min-h-10 sm:min-w-8 sm:min-h-8 inline-flex items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-900 cursor-pointer"
          >
            <Minimize2 className="h-4 w-4" />
          </button>
          {!isJobActive && (
            <button
              type="button"
              onClick={dismissJob}
              title="Close"
              aria-label="Close retry queue dialog"
              className="min-w-10 min-h-10 sm:min-w-8 sm:min-h-8 inline-flex items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-900 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Progress & Counters */}
      <div className="px-4 py-3 border-b border-neutral-100 space-y-2.5 bg-white">
        <div className="h-2 w-full rounded-full bg-neutral-100 overflow-hidden">
          <div
            className={`h-full transition-[width] duration-300 ${
              job.counts.failed > 0 && !isJobActive
                ? "bg-amber-500"
                : "bg-emerald-600"
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-neutral-100 text-neutral-700 px-2 py-0.5 font-medium tabular-nums">
              {progressPct}%
            </span>
            <span className="rounded-full bg-emerald-50 text-emerald-700 px-2 py-0.5 font-medium tabular-nums">
              Sent: {sentTotal}
            </span>
            <span className="rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 font-medium tabular-nums">
              Delivered/Read: {deliveredOrRead}
            </span>
            {job.counts.failed > 0 && (
              <span className="rounded-full bg-rose-50 text-rose-700 px-2 py-0.5 font-medium tabular-nums">
                Failed: {job.counts.failed}
              </span>
            )}
            {job.counts.skipped > 0 && (
              <span className="rounded-full bg-neutral-100 text-neutral-600 px-2 py-0.5 font-medium tabular-nums">
                Skipped: {job.counts.skipped}
              </span>
            )}
          </div>

          {job.cooldownSeconds > 0 && (
            <span className="inline-flex items-center gap-1 text-neutral-600 font-medium tabular-nums">
              <Clock className="h-3 w-3" />
              Next send in {job.cooldownSeconds}s
            </span>
          )}
        </div>

        {job.statusNote && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {job.statusNote}
          </div>
        )}
        {controlErr && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {controlErr}
          </div>
        )}
      </div>

      {/* Per-message progress list */}
      <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-neutral-100 bg-white">
        {job.items.map((item, idx) => {
          const badge = stageBadge(item.stage);
          const isCurrent =
            isJobActive &&
            (item.stage === "PREPARING" ||
              item.stage === "SENDING" ||
              item.stage === "COOLDOWN" ||
              idx === job.currentIndex);
          return (
            <div
              key={item.messageId}
              ref={isCurrent ? activeItemRef : undefined}
              className={`px-4 py-2.5 flex items-start justify-between gap-3 ${
                isCurrent ? "bg-emerald-50/40" : ""
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-neutral-900 truncate">
                    {item.customerName}
                  </span>
                  {item.customerPhone && (
                    <span className="text-[11px] font-mono text-neutral-500">
                      {item.customerPhone}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-neutral-600 truncate mt-0.5">
                  {item.preview}
                </p>
                {item.error && (
                  <p className="text-[11px] text-rose-700 mt-0.5">
                    {item.error}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}
                >
                  {badge.icon}
                  <span>{badge.label}</span>
                </span>
                <Link
                  href={`/dashboard/inbox?chat=${encodeURIComponent(item.conversationId)}`}
                  title="Open chat"
                  className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg border border-neutral-200 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer Controls */}
      <div className="px-4 py-2.5 border-t border-neutral-200 bg-neutral-50 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-neutral-500">
          You can minimize this window and keep working.
        </p>
        <div className="flex items-center gap-2">
          {job.status === "RUNNING" && (
            <button
              type="button"
              disabled={controlBusy}
              onClick={() => void runJobAction("pause_bulk_retry_job")}
              className="min-h-10 sm:min-h-8 inline-flex items-center gap-1.5 rounded-full border border-neutral-300 bg-white px-3 py-1 text-xs font-medium text-neutral-800 hover:bg-neutral-100 cursor-pointer disabled:opacity-50"
            >
              <Pause className="h-3.5 w-3.5" />
              Pause
            </button>
          )}
          {(job.status === "PAUSED" || job.status === "RATE_LIMITED_PAUSED") && (
            <button
              type="button"
              disabled={controlBusy}
              onClick={() => void runJobAction("resume_bulk_retry_job")}
              className="min-h-10 sm:min-h-8 inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              Resume
            </button>
          )}
          {isJobActive && (
            <button
              type="button"
              disabled={controlBusy}
              onClick={() => void runJobAction("cancel_bulk_retry_job")}
              className="min-h-10 sm:min-h-8 inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-white px-3 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 cursor-pointer disabled:opacity-50"
            >
              <Square className="h-3.5 w-3.5" />
              Cancel
            </button>
          )}
          {!isJobActive && (
            <button
              type="button"
              onClick={dismissJob}
              className="min-h-10 sm:min-h-8 inline-flex items-center gap-1.5 rounded-full bg-neutral-900 px-3.5 py-1 text-xs font-medium text-white hover:bg-neutral-800 cursor-pointer"
            >
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
