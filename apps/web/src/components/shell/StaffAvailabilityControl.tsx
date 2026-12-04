"use client";

import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, Clock } from "lucide-react";
import { formatTimeIst } from "@cc/ui";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";

export type AvailabilityStatus = "ONLINE" | "LUNCH" | "AWAY" | "ON_LEAVE";

const STATUS_META: Record<
  AvailabilityStatus,
  { label: string; dot: string; pill: string; hint: string }
> = {
  ONLINE: {
    label: "Online",
    dot: "bg-emerald-500",
    pill: "bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100",
    hint: "Receiving new chats & calls",
  },
  LUNCH: {
    label: "On Lunch",
    dot: "bg-amber-500",
    pill: "bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100",
    hint: "Auto-routing paused",
  },
  AWAY: {
    label: "Away",
    dot: "bg-orange-500",
    pill: "bg-orange-50 text-orange-900 border-orange-200 hover:bg-orange-100",
    hint: "Auto-routing paused",
  },
  ON_LEAVE: {
    label: "On Leave",
    dot: "bg-slate-400",
    pill: "bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200",
    hint: "Off duty today",
  },
};

export function StaffAvailabilityControl({
  userId,
  compactRail,
}: {
  userId: string;
  compactRail: boolean;
}) {
  const [status, setStatus] = useState<AvailabilityStatus>("ONLINE");
  const [untilIso, setUntilIso] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/profile/availability", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.ok && d.status) {
          setStatus(d.status);
          setUntilIso(d.untilIso || null);
        }
      })
      .catch(() => {});

    const unsub = subscribeRealtimeEvent("staff:availability_changed", (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data || "{}"));
        const p = (parsed?.payload ?? parsed) as {
          userId?: string;
          status?: AvailabilityStatus;
          untilIso?: string | null;
        };
        if (p?.userId === userId && p.status) {
          setStatus(p.status);
          setUntilIso(p.untilIso || null);
        }
      } catch {
        // ignore malformed payload
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [userId]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function applyStatus(
    nextStatus: AvailabilityStatus,
    returnInMinutes?: number | null
  ) {
    setSaving(true);
    try {
      const res = await fetch("/api/profile/availability", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: nextStatus,
          returnInMinutes: returnInMinutes ?? null,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setStatus(data.status);
        setUntilIso(data.untilIso || null);
        setOpen(false);
      }
    } finally {
      setSaving(false);
    }
  }

  const meta = STATUS_META[status];
  const untilLabel =
    status !== "ONLINE" && untilIso ? `until ${formatTimeIst(untilIso)}` : "";

  return (
    <div ref={wrapRef} className="relative">
      {compactRail ? (
        <button
          type="button"
          onClick={() => setOpen((p) => !p)}
          title={`My status: ${meta.label}${untilLabel ? ` (${untilLabel})` : ""}`}
          aria-label={`Availability status: ${meta.label}`}
          className="mt-1.5 w-8 h-6 rounded-md border border-neutral-200 bg-white hover:bg-neutral-50 flex items-center justify-center cursor-pointer"
        >
          <span className={`w-2.5 h-2.5 rounded-full ${meta.dot}`} />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen((p) => !p)}
          disabled={saving}
          title={meta.hint}
          className={`w-full mt-1 px-2 py-1 rounded-lg border text-[11px] font-semibold flex items-center justify-between gap-1.5 transition-colors cursor-pointer ${meta.pill}`}
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            <span className={`w-2 h-2 rounded-full shrink-0 ${meta.dot}`} />
            <span>{meta.label}</span>
            {untilLabel && (
              <span className="font-normal opacity-80 truncate">({untilLabel})</span>
            )}
          </span>
          <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
        </button>
      )}

      {open && (
        <div
          className={`absolute z-[70] ${
            compactRail ? "left-10 top-0" : "left-0 top-full mt-1"
          } w-60 rounded-xl bg-white border border-neutral-200 shadow-xl p-2 space-y-1.5`}
        >
          <div className="px-2 py-1 text-[11px] font-semibold text-[#54656f]">
            My Shift Availability
          </div>
          {(["ONLINE", "LUNCH", "AWAY", "ON_LEAVE"] as AvailabilityStatus[]).map(
            (key) => {
              const item = STATUS_META[key];
              const active = status === key;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    void applyStatus(key, key === "LUNCH" ? 45 : null)
                  }
                  className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                    active
                      ? "bg-[#e8f5f0] text-[#008069] font-semibold"
                      : "text-slate-700 hover:bg-neutral-50"
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${item.dot}`} />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="text-[10.5px] text-slate-400 shrink-0">
                    {key === "ONLINE"
                      ? "Active"
                      : key === "LUNCH"
                      ? "45m"
                      : key === "ON_LEAVE"
                      ? "All day"
                      : "Paused"}
                  </span>
                </button>
              );
            }
          )}

          {status !== "ONLINE" && (
            <div className="pt-1.5 border-t border-neutral-100 px-1 space-y-1">
              <div className="flex items-center gap-1 text-[10.5px] font-medium text-slate-500 px-1">
                <Clock className="w-3 h-3" />
                <span>Auto-return to Online in:</span>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {[
                  { label: "30m", mins: 30 },
                  { label: "1h", mins: 60 },
                  { label: "2h", mins: 120 },
                  { label: "Manual", mins: null },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    disabled={saving}
                    onClick={() => void applyStatus(status, opt.mins)}
                    className="px-1.5 py-1 rounded-md border border-neutral-200 bg-neutral-50 hover:bg-neutral-100 text-[11px] font-semibold text-slate-700 cursor-pointer"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
