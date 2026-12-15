"use client";

import React, { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ElementErrorState } from "@cc/ui";
import { CC_BACK_ONLINE_EVENT } from "@/components/AppUpdateBanner";

const ROUTE_ERR_RELOAD_GUARD_KEY = "cc_route_err_reload_v1";
const ROUTE_ERR_RESET_GUARD_KEY = "cc_route_err_reset_v1";
const RELOAD_COOLDOWN_MS = 30_000;
const RESET_COOLDOWN_MS = 15_000;

function canAttemptGuardedAction(
  storageKey: string,
  token: string,
  cooldownMs: number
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

function markGuardedAction(storageKey: string, token: string): void {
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

function isChunkOrDeployErrorMessage(msg: string): boolean {
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|Failed to find Server Action/i.test(
    msg
  );
}

function sanitizeDisplayErrorMessage(
  rawMsg: string,
  fallbackMessage: string
): string {
  if (!rawMsg) return fallbackMessage;
  if (
    /Minified React error|Server Components render|react\.dev\/errors|ChunkLoadError|Failed to fetch dynamically imported module/i.test(
      rawMsg
    )
  ) {
    return fallbackMessage;
  }
  return rawMsg;
}

export function RouteErrorRecovery({
  error,
  reset,
  title = "Could not load this workspace page",
  fallbackMessage = "Something went wrong while loading data. Reconnecting automatically or tap Try Again.",
  fullHeight = false,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  title?: string;
  fallbackMessage?: string;
  fullHeight?: boolean;
}) {
  const rawMessage = String(error?.message || "");
  const isChunkOrDeploy = isChunkOrDeployErrorMessage(rawMessage);
  const [autoRecoverMode, setAutoRecoverMode] = useState<
    "NONE" | "RELOADING" | "RESETTING"
  >(() => {
    if (typeof window === "undefined") return "NONE";
    const path = window.location.pathname || "/";
    if (isChunkOrDeploy) {
      return canAttemptGuardedAction(
        ROUTE_ERR_RELOAD_GUARD_KEY,
        path,
        RELOAD_COOLDOWN_MS
      )
        ? "RELOADING"
        : "NONE";
    }
    if (
      (typeof navigator === "undefined" || navigator.onLine !== false) &&
      canAttemptGuardedAction(ROUTE_ERR_RESET_GUARD_KEY, path, RESET_COOLDOWN_MS)
    ) {
      return "RESETTING";
    }
    return "NONE";
  });

  const resetRef = useRef(reset);
  resetRef.current = reset;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const path = window.location.pathname || "/";
    let timer: ReturnType<typeof setTimeout> | null = null;

    if (isChunkOrDeploy) {
      if (
        canAttemptGuardedAction(
          ROUTE_ERR_RELOAD_GUARD_KEY,
          path,
          RELOAD_COOLDOWN_MS
        )
      ) {
        setAutoRecoverMode("RELOADING");
        timer = setTimeout(() => {
          markGuardedAction(ROUTE_ERR_RELOAD_GUARD_KEY, path);
          window.location.reload();
        }, 700);
      } else {
        setAutoRecoverMode("NONE");
      }
    } else if (
      (typeof navigator === "undefined" || navigator.onLine !== false) &&
      canAttemptGuardedAction(ROUTE_ERR_RESET_GUARD_KEY, path, RESET_COOLDOWN_MS)
    ) {
      setAutoRecoverMode("RESETTING");
      timer = setTimeout(() => {
        markGuardedAction(ROUTE_ERR_RESET_GUARD_KEY, path);
        resetRef.current();
      }, 1_000);
    }

    const onReconnect = () => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (isChunkOrDeploy) {
        if (
          canAttemptGuardedAction(
            ROUTE_ERR_RELOAD_GUARD_KEY,
            path,
            RELOAD_COOLDOWN_MS
          )
        ) {
          markGuardedAction(ROUTE_ERR_RELOAD_GUARD_KEY, path);
          window.location.reload();
        }
        return;
      }
      resetRef.current();
    };

    window.addEventListener("online", onReconnect);
    window.addEventListener(CC_BACK_ONLINE_EVENT, onReconnect);

    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("online", onReconnect);
      window.removeEventListener(CC_BACK_ONLINE_EVENT, onReconnect);
    };
  }, [isChunkOrDeploy, error]);

  if (autoRecoverMode !== "NONE") {
    return (
      <div
        className={`w-full p-6 ${
          fullHeight ? "min-h-full bg-neutral-50 flex items-center justify-center" : ""
        }`}
      >
        <div
          role="status"
          aria-live="polite"
          className="w-full max-w-md mx-auto rounded-xl bg-white border border-neutral-200 p-5 text-center space-y-2.5 shadow-xs"
        >
          <div className="mx-auto w-9 h-9 rounded-lg bg-emerald-50 border border-emerald-200 text-[#008069] flex items-center justify-center">
            <RefreshCw className="w-4 h-4 animate-spin" />
          </div>
          <p className="text-sm font-semibold text-neutral-900">
            {autoRecoverMode === "RELOADING"
              ? "Updating your page automatically..."
              : "Reconnecting and reloading this view..."}
          </p>
          <p className="text-xs text-neutral-600">
            Please hold on for a second. Everything will continue on its own.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`w-full p-6 ${
        fullHeight ? "min-h-full bg-neutral-50 flex items-center justify-center" : ""
      }`}
    >
      <div className={fullHeight ? "w-full max-w-md" : "w-full"}>
        <ElementErrorState
          title={title}
          message={sanitizeDisplayErrorMessage(rawMessage, fallbackMessage)}
          onRetry={reset}
        />
      </div>
    </div>
  );
}
