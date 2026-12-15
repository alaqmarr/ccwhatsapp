"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { RefreshCw, Wifi, WifiOff } from "lucide-react";
import { getBrowserQueryClient } from "@/components/QueryProvider";
import {
  forceRealtimeReconnect,
  parseRealtimeEventPayload,
  subscribeRealtimeConnectionStatus,
  subscribeRealtimeEvent,
} from "@/lib/realtime-client";

const ONLINE_POLL_INTERVAL_MS = 30_000;
const OFFLINE_POLL_INTERVAL_MS = 2_500;
const CONFIRM_PROBE_DELAY_MS = 1_500;
const VERSION_FETCH_TIMEOUT_MS = 6_000;
const AUTO_RELOAD_SETTLE_MS = 900;
const AUTO_RELOAD_MUTATION_WAIT_MS = 4_000;
const AUTO_RELOAD_COOLDOWN_MS = 30_000;
const BACK_ONLINE_TOAST_MS = 2_500;

export const CC_BACK_ONLINE_EVENT = "cc:back-online";
export const CC_AUTO_RELOAD_GUARD_KEY = "cc_auto_reload_guard_v1";
export const CC_CHUNK_RELOAD_GUARD_KEY = "cc_chunk_reload_guard_v1";

type OverlayMode =
  | "NONE"
  | "OFFLINE"
  | "AUTO_UPDATING"
  | "UPDATE_MANUAL_FALLBACK";
type OfflineReason = "NO_INTERNET" | "SERVER_UNREACHABLE";

function canAutoReloadForKey(
  storageKey: string,
  token: string,
  cooldownMs = AUTO_RELOAD_COOLDOWN_MS
): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return true;
    const parsed = JSON.parse(raw) as { token?: string; at?: number } | null;
    if (
      parsed &&
      parsed.token === token &&
      Date.now() - Number(parsed.at || 0) < cooldownMs
    ) {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

function markAutoReloadForKey(storageKey: string, token: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({ token, at: Date.now() })
    );
  } catch {
    // ignore storage quota errors
  }
}

export function AppUpdateBanner() {
  const pathname = usePathname();
  const isDashboard = Boolean(pathname && pathname.startsWith("/dashboard"));
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const baselineBuildRef = useRef<string | null>(null);
  const pendingBuildIdRef = useRef<string | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const wasOfflineRef = useRef<boolean>(false);
  const isUnloadingRef = useRef<boolean>(false);
  const consecutiveFailuresRef = useRef<number>(0);

  const retryTimerRef = useRef<number | null>(null);
  const autoReloadTimerRef = useRef<number | null>(null);
  const chunkReloadTimerRef = useRef<number | null>(null);
  const backOnlineToastTimerRef = useRef<number | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOverlayOpenRef = useRef<boolean>(false);

  const [overlayMode, setOverlayMode] = useState<OverlayMode>("NONE");
  const overlayModeRef = useRef<OverlayMode>("NONE");
  overlayModeRef.current = overlayMode;

  const [offlineReason, setOfflineReason] =
    useState<OfflineReason>("NO_INTERNET");
  const [reloading, setReloading] = useState<boolean>(false);
  const [backOnlineNotice, setBackOnlineNotice] = useState<boolean>(false);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const clearReloadTimers = useCallback(() => {
    if (typeof window === "undefined") return;
    if (autoReloadTimerRef.current !== null) {
      window.clearTimeout(autoReloadTimerRef.current);
      autoReloadTimerRef.current = null;
    }
    if (chunkReloadTimerRef.current !== null) {
      window.clearTimeout(chunkReloadTimerRef.current);
      chunkReloadTimerRef.current = null;
    }
  }, []);

  const triggerAutoReloadWithGuard = useCallback(
    (storageKey: string, token: string) => {
      if (typeof window === "undefined" || isUnloadingRef.current) return;
      clearRetryTimer();
      clearReloadTimers();
      wasOfflineRef.current = false;

      if (!canAutoReloadForKey(storageKey, token)) {
        setReloading(false);
        setOverlayMode("UPDATE_MANUAL_FALLBACK");
        return;
      }

      setOverlayMode("AUTO_UPDATING");
      const startedAt = Date.now();

      const attemptReload = () => {
        if (isUnloadingRef.current) return;
        const elapsed = Date.now() - startedAt;
        const mutating = getBrowserQueryClient().isMutating();
        if (
          elapsed < AUTO_RELOAD_SETTLE_MS ||
          (mutating > 0 && elapsed < AUTO_RELOAD_MUTATION_WAIT_MS)
        ) {
          autoReloadTimerRef.current = window.setTimeout(attemptReload, 250);
          return;
        }
        autoReloadTimerRef.current = null;
        markAutoReloadForKey(storageKey, token);
        isUnloadingRef.current = true;
        setReloading(true);
        window.location.reload();
      };

      autoReloadTimerRef.current = window.setTimeout(
        attemptReload,
        AUTO_RELOAD_SETTLE_MS
      );
    },
    [clearReloadTimers, clearRetryTimer]
  );

  const enterOfflineLock = useCallback(
    (reason: OfflineReason) => {
      if (isUnloadingRef.current) return;
      if (
        overlayModeRef.current === "AUTO_UPDATING" ||
        overlayModeRef.current === "UPDATE_MANUAL_FALLBACK"
      ) {
        return;
      }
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

  const observeBuildId = useCallback(
    (observed: unknown) => {
      const clean = typeof observed === "string" ? observed.trim() : "";
      if (!clean) return false;
      if (!baselineBuildRef.current) {
        baselineBuildRef.current = clean;
        return false;
      }
      if (baselineBuildRef.current !== clean) {
        if (pendingBuildIdRef.current === clean) {
          return true;
        }
        pendingBuildIdRef.current = clean;
        triggerAutoReloadWithGuard(CC_AUTO_RELOAD_GUARD_KEY, clean);
        return true;
      }
      return false;
    },
    [triggerAutoReloadWithGuard]
  );

  const resumeWorkspaceAfterReconnect = useCallback(() => {
    wasOfflineRef.current = false;
    setOverlayMode("NONE");

    if (pathnameRef.current && pathnameRef.current.startsWith("/dashboard")) {
      forceRealtimeReconnect();
    }

    const qc = getBrowserQueryClient();
    void qc.resumePausedMutations().catch(() => {});
    void qc.refetchQueries({ type: "active" }).catch(() => {});

    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(CC_BACK_ONLINE_EVENT));
      if (backOnlineToastTimerRef.current !== null) {
        window.clearTimeout(backOnlineToastTimerRef.current);
      }
      setBackOnlineNotice(true);
      backOnlineToastTimerRef.current = window.setTimeout(() => {
        backOnlineToastTimerRef.current = null;
        setBackOnlineNotice(false);
      }, BACK_ONLINE_TOAST_MS);
    }
  }, []);

  const checkServerHealthAndVersion = useCallback(async () => {
    if (typeof window === "undefined" || isUnloadingRef.current) return;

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
        resumeWorkspaceAfterReconnect();
      }
    } catch {
      if (isUnloadingRef.current) return;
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
  }, [
    clearRetryTimer,
    enterOfflineLock,
    observeBuildId,
    resumeWorkspaceAfterReconnect,
  ]);

  useEffect(() => {
    const onBeforeUnload = () => {
      isUnloadingRef.current = true;
      activeAbortRef.current?.abort();
    };
    const onPageShow = () => {
      isUnloadingRef.current = false;
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onBeforeUnload);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onBeforeUnload);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  useEffect(() => {
    return () => {
      clearReloadTimers();
      if (
        backOnlineToastTimerRef.current !== null &&
        typeof window !== "undefined"
      ) {
        window.clearTimeout(backOnlineToastTimerRef.current);
      }
    };
  }, [clearReloadTimers]);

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
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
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
        !/ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module|Importing a module script failed/i.test(
          text
        )
      ) {
        return;
      }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        enterOfflineLock("NO_INTERNET");
        return;
      }
      void checkServerHealthAndVersion();
      if (chunkReloadTimerRef.current === null) {
        chunkReloadTimerRef.current = window.setTimeout(() => {
          chunkReloadTimerRef.current = null;
          if (
            overlayModeRef.current === "NONE" &&
            !isUnloadingRef.current &&
            (typeof navigator === "undefined" || navigator.onLine !== false)
          ) {
            triggerAutoReloadWithGuard(
              CC_CHUNK_RELOAD_GUARD_KEY,
              pathnameRef.current || "/"
            );
          }
        }, 800);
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
  }, [
    checkServerHealthAndVersion,
    clearRetryTimer,
    enterOfflineLock,
    overlayMode,
    triggerAutoReloadWithGuard,
  ]);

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

    if (overlayMode === "UPDATE_MANUAL_FALLBACK") {
      modalRef.current?.focus();
    }

    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (overlayMode === "OFFLINE" || overlayMode === "AUTO_UPDATING") {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key === "Tab" && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter(
          (el) => el.offsetParent !== null || el === document.activeElement
        );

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
          if (
            !active ||
            !modalRef.current.contains(active) ||
            active === first ||
            active === modalRef.current
          ) {
            last.focus();
          } else {
            const idx = focusables.indexOf(active);
            (idx > 0 ? focusables[idx - 1] : last).focus();
          }
        } else {
          if (
            !active ||
            !modalRef.current.contains(active) ||
            active === last ||
            active === modalRef.current
          ) {
            first.focus();
          } else {
            const idx = focusables.indexOf(active);
            (idx >= 0 && idx < focusables.length - 1
              ? focusables[idx + 1]
              : first
            ).focus();
          }
        }
        return;
      }
      const targetNode = e.target as Node | null;
      if (
        modalRef.current &&
        targetNode &&
        modalRef.current.contains(targetNode)
      ) {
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
    isUnloadingRef.current = true;
    setReloading(true);
    window.location.reload();
  }

  const liveAnnouncement =
    overlayMode === "OFFLINE"
      ? offlineReason === "NO_INTERNET"
        ? "You are offline. We will continue automatically as soon as you are back online."
        : "Reconnecting to Classic Concepts. We will continue automatically as soon as the site is ready."
      : overlayMode === "AUTO_UPDATING"
      ? "New update ready. Updating your workspace automatically."
      : overlayMode === "UPDATE_MANUAL_FALLBACK"
      ? "Update needs a quick refresh. Tap Refresh Page to load the latest version."
      : "";

  return (
    <>
      {overlayMode !== "NONE" && (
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
                      ? "You are offline"
                      : "Reconnecting to Classic Concepts"}
                  </h2>
                  <p className="text-sm text-neutral-600 leading-relaxed">
                    {offlineReason === "NO_INTERNET"
                      ? "Your internet connection is down. We will continue automatically as soon as you are back online."
                      : "The server is restarting or updating right now. We will continue automatically as soon as it is ready."}
                  </p>
                </div>
                <div className="border-t border-neutral-100 pt-3 flex items-center justify-center gap-2 text-xs font-medium text-neutral-500">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-neutral-500" />
                  <span>Checking connection automatically...</span>
                </div>
              </>
            )}

            {overlayMode === "AUTO_UPDATING" && (
              <>
                <div className="mx-auto w-11 h-11 rounded-lg bg-emerald-50 border border-emerald-200 text-[#008069] flex items-center justify-center">
                  <RefreshCw className="w-5 h-5 animate-spin" />
                </div>
                <div className="space-y-1.5">
                  <h2
                    id="cc-connection-overlay-title"
                    className="font-display text-lg font-semibold text-neutral-900"
                  >
                    New update ready
                  </h2>
                  <p className="text-sm text-neutral-600 leading-relaxed">
                    Updating your workspace automatically. Your open chat and
                    drafts are saved.
                  </p>
                </div>
                <div className="border-t border-neutral-100 pt-3 flex items-center justify-center gap-2 text-xs font-medium text-[#008069]">
                  <span>{reloading ? "Refreshing..." : "Refreshing now..."}</span>
                </div>
              </>
            )}

            {overlayMode === "UPDATE_MANUAL_FALLBACK" && (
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
                    Update needs a quick refresh
                  </h2>
                  <p className="text-sm text-neutral-600 leading-relaxed">
                    A new version is ready. Tap below to finish loading the
                    latest page.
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
          </div>
        </div>
      )}

      {overlayMode === "NONE" && backOnlineNotice && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed bottom-4 right-4 z-[9998] flex items-center gap-2 rounded-lg border border-emerald-200 bg-white px-3.5 py-2.5 text-xs font-medium text-neutral-900 shadow-lg"
        >
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-emerald-50 text-[#008069]">
            <Wifi className="h-3.5 w-3.5" />
          </span>
          <span>Back online. Your workspace is synced.</span>
        </div>
      )}
    </>
  );
}
