"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { RefreshCw, Wifi, WifiOff } from "lucide-react";
import {
  forceRealtimeReconnect,
  parseRealtimeEventPayload,
  subscribeRealtimeConnectionStatus,
  subscribeRealtimeEvent,
} from "@/lib/realtime-client";

const ONLINE_POLL_INTERVAL_MS = 30_000;
const OFFLINE_POLL_INTERVAL_MS = 3_000;
const CONFIRM_PROBE_DELAY_MS = 1_500;
const VERSION_FETCH_TIMEOUT_MS = 6_000;

type OverlayMode = "NONE" | "OFFLINE" | "BACK_ONLINE" | "UPDATE_REQUIRED";
type OfflineReason = "NO_INTERNET" | "SERVER_UNREACHABLE";

export function AppUpdateBanner() {
  const pathname = usePathname();
  const isDashboard = Boolean(pathname && pathname.startsWith("/dashboard"));
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const baselineBuildRef = useRef<string | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const wasOfflineRef = useRef<boolean>(false);
  const consecutiveFailuresRef = useRef<number>(0);
  const retryTimerRef = useRef<number | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOverlayOpenRef = useRef<boolean>(false);

  const [overlayMode, setOverlayMode] = useState<OverlayMode>("NONE");
  const [offlineReason, setOfflineReason] =
    useState<OfflineReason>("NO_INTERNET");
  const [reloading, setReloading] = useState<boolean>(false);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const enterOfflineLock = useCallback(
    (reason: OfflineReason) => {
      clearRetryTimer();
      wasOfflineRef.current = true;
      setOfflineReason(reason);
      if (typeof document !== "undefined") {
        const active = document.activeElement as HTMLElement | null;
        if (!wasOverlayOpenRef.current && active && active !== document.body) {
          previousFocusRef.current = active;
        }
        active?.blur?.();
      }
      setOverlayMode("OFFLINE");
    },
    [clearRetryTimer]
  );

  const observeBuildId = useCallback((observed: unknown) => {
    const clean = typeof observed === "string" ? observed.trim() : "";
    if (!clean) return false;
    if (!baselineBuildRef.current) {
      baselineBuildRef.current = clean;
      return false;
    }
    if (baselineBuildRef.current !== clean) {
      wasOfflineRef.current = false;
      setOverlayMode("UPDATE_REQUIRED");
      return true;
    }
    return false;
  }, []);

  const checkServerHealthAndVersion = useCallback(async () => {
    if (typeof window === "undefined") return;

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      enterOfflineLock("NO_INTERNET");
      return;
    }

    if (inFlightRef.current) return;
    inFlightRef.current = true;

    const controller = new AbortController();
    activeAbortRef.current = controller;
    const timeoutId = window.setTimeout(() => {
      controller.abort();
    }, VERSION_FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(`/api/version?t=${Date.now()}`, {
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        buildId?: string;
      } | null;

      if (!json?.ok || !json.buildId) {
        throw new Error("Invalid version response");
      }

      clearRetryTimer();
      consecutiveFailuresRef.current = 0;

      const changed = observeBuildId(json.buildId);
      if (!changed && wasOfflineRef.current) {
        wasOfflineRef.current = false;
        if (pathnameRef.current && pathnameRef.current.startsWith("/dashboard")) {
          forceRealtimeReconnect();
        }
        setOverlayMode("BACK_ONLINE");
      }
    } catch {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        enterOfflineLock("NO_INTERNET");
      } else {
        consecutiveFailuresRef.current += 1;
        if (consecutiveFailuresRef.current >= 2 || wasOfflineRef.current) {
          enterOfflineLock("SERVER_UNREACHABLE");
        } else if (retryTimerRef.current === null) {
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = null;
            void checkServerHealthAndVersion();
          }, CONFIRM_PROBE_DELAY_MS);
        }
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
      }
      inFlightRef.current = false;
    }
  }, [clearRetryTimer, enterOfflineLock, observeBuildId]);

  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      enterOfflineLock("NO_INTERNET");
    } else {
      void checkServerHealthAndVersion();
    }

    const intervalMs =
      overlayMode === "OFFLINE"
        ? OFFLINE_POLL_INTERVAL_MS
        : ONLINE_POLL_INTERVAL_MS;

    const timer = window.setInterval(() => {
      if (
        overlayMode !== "OFFLINE" &&
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      void checkServerHealthAndVersion();
    }, intervalMs);

    const onOffline = () => {
      enterOfflineLock("NO_INTERNET");
    };

    const onWakeOrOnline = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        enterOfflineLock("NO_INTERNET");
        return;
      }
      void checkServerHealthAndVersion();
    };

    const onChunkOrDeployError = (event: ErrorEvent | PromiseRejectionEvent) => {
      const text =
        event instanceof ErrorEvent
          ? String(event.message || "")
          : String(event.reason?.message || event.reason || "");
      if (
        /ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module/i.test(
          text
        )
      ) {
        void checkServerHealthAndVersion();
      }
    };

    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onWakeOrOnline);
    window.addEventListener("focus", onWakeOrOnline);
    document.addEventListener("visibilitychange", onWakeOrOnline);
    window.addEventListener("error", onChunkOrDeployError);
    window.addEventListener("unhandledrejection", onChunkOrDeployError);

    return () => {
      window.clearInterval(timer);
      clearRetryTimer();
      activeAbortRef.current?.abort();
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onWakeOrOnline);
      window.removeEventListener("focus", onWakeOrOnline);
      document.removeEventListener("visibilitychange", onWakeOrOnline);
      window.removeEventListener("error", onChunkOrDeployError);
      window.removeEventListener("unhandledrejection", onChunkOrDeployError);
    };
  }, [checkServerHealthAndVersion, clearRetryTimer, enterOfflineLock, overlayMode]);

  useEffect(() => {
    if (!isDashboard) return;
    const unsubConnected = subscribeRealtimeEvent("connected", (ev) => {
      const payload = parseRealtimeEventPayload(ev);
      if (payload.buildId) {
        observeBuildId(payload.buildId);
      }
    });
    const unsubStatus = subscribeRealtimeConnectionStatus((nextStatus) => {
      if (nextStatus === "OFFLINE") {
        enterOfflineLock("NO_INTERNET");
      } else if (nextStatus === "RECONNECTING") {
        void checkServerHealthAndVersion();
      } else if (nextStatus === "CONNECTED" && wasOfflineRef.current) {
        void checkServerHealthAndVersion();
      }
    });
    return () => {
      unsubConnected();
      unsubStatus();
    };
  }, [
    isDashboard,
    observeBuildId,
    enterOfflineLock,
    checkServerHealthAndVersion,
  ]);

  useEffect(() => {
    if (overlayMode === "NONE") {
      if (wasOverlayOpenRef.current) {
        wasOverlayOpenRef.current = false;
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        if (prev && prev.isConnected) {
          prev.focus();
        }
      }
      return;
    }

    if (!wasOverlayOpenRef.current) {
      wasOverlayOpenRef.current = true;
      if (
        !previousFocusRef.current &&
        typeof document !== "undefined" &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
      ) {
        previousFocusRef.current = document.activeElement;
      }
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    if (overlayMode !== "OFFLINE") {
      modalRef.current?.focus();
    }

    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (overlayMode === "OFFLINE") {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (overlayMode === "BACK_ONLINE" && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOverlayMode("NONE");
        return;
      }
      if (e.key === "Tab" && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);

        e.preventDefault();
        e.stopPropagation();
        if (focusables.length === 0) {
          modalRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || !modalRef.current.contains(active) || active === first || active === modalRef.current) {
            last.focus();
          } else {
            const idx = focusables.indexOf(active);
            (idx > 0 ? focusables[idx - 1] : last).focus();
          }
        } else {
          if (!active || !modalRef.current.contains(active) || active === last || active === modalRef.current) {
            first.focus();
          } else {
            const idx = focusables.indexOf(active);
            (idx >= 0 && idx < focusables.length - 1 ? focusables[idx + 1] : first).focus();
          }
        }
        return;
      }
      const targetNode = e.target as Node | null;
      if (modalRef.current && targetNode && modalRef.current.contains(targetNode)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };

    window.addEventListener("keydown", handleKeyDownCapture, { capture: true });
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDownCapture, {
        capture: true,
      });
    };
  }, [overlayMode]);

  function handleRefreshPage() {
    setReloading(true);
    window.location.reload();
  }

  function handleContinueWorking() {
    setOverlayMode("NONE");
  }

  if (overlayMode === "NONE") return null;

  const liveAnnouncement =
    overlayMode === "OFFLINE"
      ? offlineReason === "NO_INTERNET"
        ? "You Are Offline. Everything is paused until your connection comes back."
        : "Site Temporarily Unavailable. Everything is paused until it comes back online."
      : overlayMode === "UPDATE_REQUIRED"
      ? "New update released. Refresh the page to continue your work."
      : "Back Online. Your connection is back and live updates are syncing.";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cc-connection-overlay-title"
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-neutral-900/55 backdrop-blur-[2px]"
    >
      <div aria-live="assertive" className="sr-only">
        {liveAnnouncement}
      </div>
      <div
        ref={modalRef}
        tabIndex={-1}
        className="w-full max-w-md bg-white border border-neutral-200 rounded-lg shadow-xl p-6 text-center space-y-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
      >
        {overlayMode === "OFFLINE" && (
          <>
            <div
              className={`mx-auto w-11 h-11 rounded-lg border flex items-center justify-center ${
                offlineReason === "NO_INTERNET"
                  ? "bg-rose-50 border-rose-200 text-rose-700"
                  : "bg-amber-50 border-amber-200 text-amber-700"
              }`}
            >
              <WifiOff className="w-5 h-5" />
            </div>
            <div className="space-y-1.5">
              <h2
                id="cc-connection-overlay-title"
                className="font-display text-lg font-semibold text-neutral-900"
              >
                {offlineReason === "NO_INTERNET"
                  ? "You Are Offline"
                  : "Site Temporarily Unavailable"}
              </h2>
              <p className="text-sm text-neutral-600 leading-relaxed">
                {offlineReason === "NO_INTERNET"
                  ? "Your internet connection is down. Everything is paused until your connection comes back."
                  : "The site is restarting or being updated right now. Everything is paused until it comes back online."}
              </p>
            </div>
            <div className="border-t border-neutral-100 pt-3 flex items-center justify-center gap-2 text-xs font-medium text-neutral-500">
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-neutral-500" />
              <span>Waiting for connection...</span>
            </div>
          </>
        )}

        {overlayMode === "UPDATE_REQUIRED" && (
          <>
            <div className="mx-auto w-11 h-11 rounded-lg bg-emerald-50 border border-emerald-200 text-[#008069] flex items-center justify-center">
              <RefreshCw
                className={`w-5 h-5 ${reloading ? "animate-spin" : ""}`}
              />
            </div>
            <div className="space-y-1.5">
              <h2
                id="cc-connection-overlay-title"
                className="font-display text-lg font-semibold text-neutral-900"
              >
                New update released
              </h2>
              <p className="text-sm text-neutral-600 leading-relaxed">
                The site has been updated with the latest changes. Refresh the
                page to continue your work.
              </p>
            </div>
            <div className="pt-1 flex items-center justify-center">
              <button
                type="button"
                onClick={handleRefreshPage}
                disabled={reloading}
                className="w-full rounded-lg bg-[#008069] hover:bg-[#006b57] text-white px-4 py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70 transition-colors"
              >
                <RefreshCw
                  className={`w-4 h-4 ${reloading ? "animate-spin" : ""}`}
                />
                <span>{reloading ? "Refreshing..." : "Refresh Page"}</span>
              </button>
            </div>
          </>
        )}

        {overlayMode === "BACK_ONLINE" && (
          <>
            <div className="mx-auto w-11 h-11 rounded-lg bg-emerald-50 border border-emerald-200 text-[#008069] flex items-center justify-center">
              <Wifi className="w-5 h-5" />
            </div>
            <div className="space-y-1.5">
              <h2
                id="cc-connection-overlay-title"
                className="font-display text-lg font-semibold text-neutral-900"
              >
                Back Online
              </h2>
              <p className="text-sm text-neutral-600 leading-relaxed">
                Your connection is back and live updates are syncing. Continue
                your work or refresh the page.
              </p>
            </div>
            <div className="pt-1 flex flex-col sm:flex-row items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={handleContinueWorking}
                className="w-full sm:w-auto flex-1 rounded-lg bg-[#008069] hover:bg-[#006b57] text-white px-4 py-2.5 text-sm font-semibold inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <span>Continue Working</span>
              </button>
              <button
                type="button"
                onClick={handleRefreshPage}
                disabled={reloading}
                className="w-full sm:w-auto flex-1 rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 px-4 py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-70 transition-colors"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${reloading ? "animate-spin" : ""}`}
                />
                <span>{reloading ? "Refreshing..." : "Refresh Page"}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
