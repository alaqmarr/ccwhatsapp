"use client";

import React, { useMemo, useSyncExternalStore } from "react";

export interface LiveCountdownBadgeProps {
  targetIso: string | null | undefined;
  prefix?: string;
  dueNowLabel?: string;
  overduePrefix?: string;
  mode?: "sending" | "due";
  className?: string;
}

// Single shared 1-second clock store so 200+ mounted badges use 1 timer instead of 200.
const listeners = new Set<() => void>();
let sharedNowMs = 0;
let intervalId: number | null = null;
let visibilityBound = false;

function emitClockTick() {
  sharedNowMs = Date.now();
  listeners.forEach((listener) => listener());
}

function handleVisibilityChange() {
  if (typeof document === "undefined") return;
  if (document.visibilityState === "hidden") {
    if (intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
    return;
  }
  emitClockTick();
  if (listeners.size > 0 && intervalId === null) {
    intervalId = window.setInterval(emitClockTick, 1000);
  }
}

function startClockIfNeeded() {
  if (typeof window === "undefined") return;
  if (sharedNowMs === 0) {
    sharedNowMs = Date.now();
  }
  if (!visibilityBound && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    visibilityBound = true;
  }
  const hidden =
    typeof document !== "undefined" && document.visibilityState === "hidden";
  if (!hidden && intervalId === null && listeners.size > 0) {
    intervalId = window.setInterval(emitClockTick, 1000);
  }
}

function stopClockIfIdle() {
  if (listeners.size > 0) return;
  if (intervalId !== null) {
    window.clearInterval(intervalId);
    intervalId = null;
  }
  if (visibilityBound && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    visibilityBound = false;
  }
}

function subscribeClock(listener: () => void): () => void {
  listeners.add(listener);
  startClockIfNeeded();
  return () => {
    listeners.delete(listener);
    stopClockIfIdle();
  };
}

function subscribeNoop(): () => void {
  return () => {};
}

function getClockSnapshot(): number {
  if (sharedNowMs === 0 && typeof window !== "undefined") {
    sharedNowMs = Date.now();
  }
  return sharedNowMs;
}

function getServerClockSnapshot(): number {
  return 0;
}

function formatRemainingDuration(diffMs: number): string {
  const totalSecs = Math.max(0, Math.floor(diffMs / 1000));
  const days = Math.floor(totalSecs / 86400);
  const hours = Math.floor((totalSecs % 86400) / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (days > 0) {
    return `${days}d ${pad(hours)}h ${pad(mins)}m`;
  }
  if (hours > 0) {
    return `${hours}h ${pad(mins)}m ${pad(secs)}s`;
  }
  if (mins > 0) {
    return `${mins}m ${pad(secs)}s`;
  }
  return `${secs}s`;
}

export const LiveCountdownBadge = React.memo(function LiveCountdownBadge({
  targetIso,
  prefix = "Sends in",
  dueNowLabel = "Sending now...",
  overduePrefix = "Overdue by",
  mode = "sending",
  className = "",
}: LiveCountdownBadgeProps) {
  const targetMs = useMemo(() => {
    if (!targetIso) return NaN;
    return Date.parse(targetIso);
  }, [targetIso]);

  const hasValidTarget = !Number.isNaN(targetMs);
  const expiredSending =
    hasValidTarget &&
    mode === "sending" &&
    sharedNowMs > 0 &&
    targetMs - sharedNowMs <= 0;

  const subscribe = useMemo(
    () => (hasValidTarget && !expiredSending ? subscribeClock : subscribeNoop),
    [expiredSending, hasValidTarget]
  );

  const nowMs = useSyncExternalStore(
    subscribe,
    getClockSnapshot,
    getServerClockSnapshot
  );

  if (!hasValidTarget) return null;

  if (nowMs === 0) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#e8f5f0] border border-emerald-200 text-[#008069] text-[11px] font-semibold tabular-nums ${className}`}
      >
        <span>{prefix}...</span>
      </span>
    );
  }

  const diffMs = targetMs - nowMs;
  const isPast = diffMs <= 0;

  if (isPast) {
    if (mode === "sending") {
      return (
        <span
          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#e8f5f0] border border-emerald-300 text-[#008069] text-[11px] font-semibold tabular-nums ${className}`}
        >
          <span className="cc-live-dot" aria-hidden="true" />
          <span>{dueNowLabel}</span>
        </span>
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-rose-100 border border-rose-200 text-rose-800 text-[11px] font-semibold tabular-nums ${className}`}
      >
        <span>
          {overduePrefix} {formatRemainingDuration(Math.abs(diffMs))}
        </span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#e8f5f0] border border-emerald-200 text-[#008069] text-[11px] font-semibold tabular-nums ${className}`}
    >
      <span className="cc-live-dot" aria-hidden="true" />
      <span>
        {prefix} {formatRemainingDuration(diffMs)}
      </span>
    </span>
  );
});
