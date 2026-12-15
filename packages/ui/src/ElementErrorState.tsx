"use client";

import React, { useEffect, useRef } from "react";

const BACK_ONLINE_EVENT = "cc:back-online";

export const ElementErrorState = React.memo(function ElementErrorState({
  title = "Could not load this section",
  message = "Please check your connection and try again.",
  onRetry,
  retrying = false,
  compact = false,
  autoRetryOnReconnect = true,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
  retrying?: boolean;
  compact?: boolean;
  autoRetryOnReconnect?: boolean;
}) {
  const onRetryRef = useRef(onRetry);
  onRetryRef.current = onRetry;
  const retryingRef = useRef(retrying);
  retryingRef.current = retrying;

  useEffect(() => {
    if (!autoRetryOnReconnect || !onRetry || typeof window === "undefined") {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handleReconnect = () => {
      if (retryingRef.current) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (!retryingRef.current) {
          onRetryRef.current?.();
        }
      }, 250);
    };
    window.addEventListener("online", handleReconnect);
    window.addEventListener(BACK_ONLINE_EVENT, handleReconnect);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("online", handleReconnect);
      window.removeEventListener(BACK_ONLINE_EVENT, handleReconnect);
    };
  }, [autoRetryOnReconnect, onRetry]);

  const displayMessage =
    /Minified React error|Server Components render|react\.dev\/errors/i.test(
      message || ""
    )
      ? "A temporary problem stopped this page from loading. It will retry automatically, or you can tap Try Again."
      : message;

  return (
    <div
      role="alert"
      className={`rounded-lg bg-red-50/80 border border-red-200 text-red-950 ${
        compact ? "p-3" : "p-4"
      } flex flex-wrap items-center justify-between gap-3`}
    >
      <div className="space-y-0.5 min-w-0">
        <p className="text-xs font-semibold text-red-900">{title}</p>
        <p className="text-xs text-red-800">{displayMessage}</p>
      </div>
      {onRetry && (
        <button
          type="button"
          disabled={retrying}
          onClick={onRetry}
          className="cc-btn cc-btn-sm bg-white hover:bg-red-100/70 border border-red-300 text-red-900 cursor-pointer disabled:opacity-60 shrink-0"
        >
          {retrying ? "Retrying..." : "Try Again"}
        </button>
      )}
    </div>
  );
});
