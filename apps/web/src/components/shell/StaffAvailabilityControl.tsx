"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
    dot: "bg-neutral-400",
    pill: "bg-neutral-100 text-neutral-700 border-neutral-200 hover:bg-neutral-200",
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({
    top: 80,
    left: 12,
  });
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/profile/availability", { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        if (!r.ok || !d?.ok) {
          throw new Error(d?.error || "Could not load availability status.");
        }
        return d;
      })
      .then((d) => {
        if (!cancelled && d?.status) {
          setStatus(d.status);
          setUntilIso(d.untilIso || null);
          setErrorMsg(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error && err.message
              ? err.message
              : "Could not load availability status."
          );
        }
      });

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
          setErrorMsg(null);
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

  const updatePosition = useCallback(() => {
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r || typeof window === "undefined") return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popWidth = 240;
    const popHeight = popoverRef.current?.offsetHeight || 260;

    let left = compactRail ? r.right + 8 : r.left;
    if (compactRail && left + popWidth > vw - 8) {
      const leftSide = r.left - popWidth - 8;
      if (leftSide >= 8) left = leftSide;
    }
    left = Math.min(Math.max(8, left), Math.max(8, vw - popWidth - 8));

    let top = compactRail ? r.top : r.bottom + 4;
    if (!compactRail && top + popHeight > vh - 8 && r.top - popHeight - 4 >= 8) {
      top = r.top - popHeight - 4;
    }
    top = Math.min(Math.max(8, top), Math.max(8, vh - popHeight - 8));
    setPos({ top, left });
  }, [compactRail]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const rafId = window.requestAnimationFrame(updatePosition);
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        wrapRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, { capture: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, { capture: true });
    };
  }, [open, updatePosition]);

  async function applyStatus(
    nextStatus: AvailabilityStatus,
    returnInMinutes?: number | null
  ) {
    setSaving(true);
    setErrorMsg(null);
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
      if (!res.ok || !data?.ok) {
        throw new Error(
          data?.error || "Could not update availability. Please try again."
        );
      }
      setStatus(data.status);
      setUntilIso(data.untilIso || null);
      setOpen(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : "Could not update availability. Check your connection and try again."
      );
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
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((p) => !p)}
          title={`My status: ${meta.label}${untilLabel ? ` (${untilLabel})` : ""}`}
          aria-label={`Availability status: ${meta.label}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          className="mt-1.5 min-w-11 min-h-11 lg:min-w-9 lg:min-h-8 rounded-md border border-neutral-200 bg-white hover:bg-neutral-50 flex items-center justify-center cursor-pointer"
        >
          <span className={`w-2.5 h-2.5 rounded-full ${meta.dot}`} />
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((p) => !p)}
          disabled={saving}
          title={meta.hint}
          aria-expanded={open}
          aria-haspopup="dialog"
          className={`w-full mt-1 min-h-11 lg:min-h-0 px-2.5 py-2 lg:px-2 lg:py-1.5 rounded-lg border text-[11px] font-semibold flex items-center justify-between gap-1.5 transition-colors cursor-pointer ${meta.pill}`}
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

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Shift availability"
            style={{ top: pos.top, left: pos.left }}
            className="fixed z-[1000] w-60 rounded-xl bg-white border border-neutral-200 shadow-xl p-2 space-y-1.5 cc-popover-in"
          >
            <div className="px-2 py-1 text-[11px] font-semibold text-[#54656f]">
              My Shift Availability
            </div>
            {errorMsg && (
              <div
                role="alert"
                className="rounded-lg bg-rose-50 border border-rose-200 px-2.5 py-1.5 text-[11px] text-rose-800"
              >
                {errorMsg}
              </div>
            )}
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
                    className={`w-full min-h-11 lg:min-h-0 px-2.5 py-2.5 lg:py-1.5 rounded-lg text-left flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                      active
                        ? "bg-[#e8f5f0] text-[#008069] font-semibold"
                        : "text-neutral-700 hover:bg-neutral-50"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${item.dot}`} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    <span className="text-[11px] text-neutral-500 shrink-0">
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
                <div className="flex items-center gap-1 text-[11px] font-medium text-neutral-600 px-1">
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
                      className="min-h-11 lg:min-h-0 px-1.5 py-2 lg:py-1 rounded-md border border-neutral-200 bg-neutral-50 hover:bg-neutral-100 text-[11px] font-semibold text-neutral-700 cursor-pointer"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}
