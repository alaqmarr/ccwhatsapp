"use client";

import React, { useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { Copy, X } from "lucide-react";
import type { AiTraceLogEntry } from "./ai-logs-types";

export default function AiLogDetailModal({
  entry,
  copiedId,
  onCopy,
  onClose,
}: {
  entry: AiTraceLogEntry;
  copiedId: string;
  onCopy: (id: string, text: string) => void;
  onClose: () => void;
}) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeBtnRef.current?.focus();
    return () => {
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const jsonText = useMemo(() => JSON.stringify(entry, null, 2), [entry]);
  const modalTree = (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[900] bg-neutral-900/50 backdrop-blur-[2px] cc-backdrop-in flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-log-detail-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl border border-neutral-200/80 shadow-2xl w-full max-w-3xl max-h-[85dvh] flex flex-col overflow-hidden my-auto cc-modal-in"
      >
        <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between gap-3 bg-neutral-50 shrink-0">
          <div className="min-w-0">
            <div
              id="ai-log-detail-title"
              className="text-sm font-bold text-neutral-900 truncate"
            >
              Trace Payload: {entry.feature} ({entry.id})
            </div>
            <div className="text-[11px] font-mono text-neutral-500">
              {entry.timestampIst} | {entry.model} | {entry.durationMs}ms
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onCopy(`json_${entry.id}`, jsonText)}
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{copiedId === `json_${entry.id}` ? "Copied" : "Copy JSON"}</span>
            </button>
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 flex items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200 cursor-pointer"
              aria-label="Close trace detail"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        <pre className="p-4 bg-neutral-950 text-neutral-100 font-mono text-[11.5px] leading-relaxed overflow-auto flex-1 min-h-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {jsonText}
        </pre>
      </div>
    </div>
  );
  if (typeof document === "undefined") return modalTree;
  return createPortal(modalTree, document.body);
}
