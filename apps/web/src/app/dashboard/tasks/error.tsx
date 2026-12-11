"use client";

import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

export default function TasksError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const rawMsg = error?.message || "";
  const displayMessage =
    /Minified React error|Server Components render|react\.dev\/errors/i.test(
      rawMsg
    )
      ? "Something went wrong while loading follow-ups. Please click Try Again."
      : rawMsg || "Something went wrong while loading follow-ups.";
  return (
    <div className="w-full min-h-full bg-neutral-50 p-6 flex items-center justify-center">
      <div className="max-w-md w-full rounded-xl bg-white border border-rose-200 p-6 text-center space-y-3 shadow-xs">
        <div className="mx-auto w-10 h-10 rounded-full bg-rose-50 text-rose-700 flex items-center justify-center">
          <AlertTriangle className="w-5 h-5" />
        </div>
        <h2 className="text-base font-semibold text-neutral-900">
          Could not load your tasks
        </h2>
        <p className="text-xs text-neutral-600">{displayMessage}</p>
        <button
          type="button"
          onClick={reset}
          className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Try Again</span>
        </button>
      </div>
    </div>
  );
}
