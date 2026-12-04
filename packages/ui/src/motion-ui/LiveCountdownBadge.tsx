"use client";

import React, { useEffect, useState } from "react";

export interface LiveCountdownBadgeProps {
  targetIso: string | null | undefined;
  prefix?: string;
  dueNowLabel?: string;
  overduePrefix?: string;
  mode?: "sending" | "due";
  className?: string;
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

export function LiveCountdownBadge({
  targetIso,
  prefix = "Sends in",
  dueNowLabel = "Sending now...",
  overduePrefix = "Overdue by",
  mode = "sending",
  className = "",
}: LiveCountdownBadgeProps) {
  const [mounted, setMounted] = useState(false);
  const [nowMs, setNowMs] = useState(0);

  useEffect(() => {
    setMounted(true);
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  if (!targetIso) return null;
  const targetMs = Date.parse(targetIso);
  if (Number.isNaN(targetMs)) return null;

  if (!mounted) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#e8f5f0] border border-emerald-200 text-[#008069] text-[10.5px] font-semibold tabular-nums ${className}`}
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
          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#e8f5f0] border border-emerald-300 text-[#008069] text-[10.5px] font-semibold tabular-nums ${className}`}
        >
          <span className="cc-live-dot" aria-hidden="true" />
          <span>{dueNowLabel}</span>
        </span>
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-rose-100 border border-rose-200 text-rose-800 text-[10.5px] font-semibold tabular-nums ${className}`}
      >
        <span>
          {overduePrefix} {formatRemainingDuration(Math.abs(diffMs))}
        </span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#e8f5f0] border border-emerald-200 text-[#008069] text-[10.5px] font-semibold tabular-nums ${className}`}
    >
      <span className="cc-live-dot" aria-hidden="true" />
      <span>
        {prefix} {formatRemainingDuration(diffMs)}
      </span>
    </span>
  );
}
