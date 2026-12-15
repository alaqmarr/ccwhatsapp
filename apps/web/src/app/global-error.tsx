"use client";

import React, { useEffect, useRef, useState } from "react";

const GLOBAL_RELOAD_GUARD_KEY = "cc_global_err_reload_v1";
const GLOBAL_RESET_GUARD_KEY = "cc_global_err_reset_v1";

function canAttempt(key: string, token: string, cooldownMs: number): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.sessionStorage.getItem(key);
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

function markAttempt(key: string, token: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      key,
      JSON.stringify({ token, at: Date.now() })
    );
  } catch {
    // ignore storage errors
  }
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const rawMessage = String(error?.message || "");
  const isChunkOrDeploy =
    /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|Failed to find Server Action/i.test(
      rawMessage
    );

  const [recovering, setRecovering] = useState<boolean>(true);
  const resetRef = useRef(reset);
  resetRef.current = reset;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const path = window.location.pathname || "/";
    let timer: ReturnType<typeof setTimeout> | null = null;

    if (
      isChunkOrDeploy &&
      canAttempt(GLOBAL_RELOAD_GUARD_KEY, path, 30_000)
    ) {
      setRecovering(true);
      timer = setTimeout(() => {
        markAttempt(GLOBAL_RELOAD_GUARD_KEY, path);
        window.location.reload();
      }, 700);
    } else if (
      (typeof navigator === "undefined" || navigator.onLine !== false) &&
      canAttempt(GLOBAL_RESET_GUARD_KEY, path, 15_000)
    ) {
      setRecovering(true);
      timer = setTimeout(() => {
        markAttempt(GLOBAL_RESET_GUARD_KEY, path);
        resetRef.current();
      }, 1_000);
    } else {
      setRecovering(false);
    }

    const onOnline = () => {
      if (isChunkOrDeploy && canAttempt(GLOBAL_RELOAD_GUARD_KEY, path, 30_000)) {
        markAttempt(GLOBAL_RELOAD_GUARD_KEY, path);
        window.location.reload();
        return;
      }
      resetRef.current();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("cc:back-online", onOnline);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("cc:back-online", onOnline);
    };
  }, [isChunkOrDeploy, error]);

  return (
    <html lang="en">
      <body className="min-h-dvh w-full bg-neutral-50 text-neutral-900 font-sans antialiased flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-xl border border-neutral-200 bg-white p-6 text-center shadow-sm space-y-3">
          <h2 className="text-base font-semibold text-neutral-900">
            {recovering
              ? "Updating and reconnecting your workspace..."
              : "Could not load this page"}
          </h2>
          <p className="text-sm text-neutral-600">
            {recovering
              ? "Please hold on for a second. It will continue automatically."
              : "A temporary issue stopped this page from loading. It will retry automatically when online."}
          </p>
          {!recovering && (
            <div className="pt-2 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => reset()}
                className="rounded-lg bg-[#008069] px-4 py-2 text-sm font-semibold text-white hover:bg-[#006b57] cursor-pointer"
              >
                Try Again
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-semibold text-neutral-800 hover:bg-neutral-50 cursor-pointer"
              >
                Refresh Page
              </button>
            </div>
          )}
        </div>
      </body>
    </html>
  );
}
