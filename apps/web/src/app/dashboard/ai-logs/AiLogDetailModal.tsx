"use client";

import React from "react";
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
  const jsonText = JSON.stringify(entry, null, 2);
  const modalTree = (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[900] bg-slate-900/50 backdrop-blur-[2px] cc-backdrop-in flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl border border-neutral-200/80 shadow-2xl w-full max-w-3xl max-h-[85dvh] flex flex-col overflow-hidden my-auto cc-modal-in"
      >
        <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between gap-3 bg-slate-50 shrink-0">
          <div className="min-w-0">
            <div className="text-sm font-bold text-slate-900 truncate">
              Trace Payload: {entry.feature} ({entry.id})
            </div>
            <div className="text-[11px] font-mono text-slate-500">
              {entry.timestampIst} | {entry.model} | {entry.durationMs}ms
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onCopy(`json_${entry.id}`, jsonText)}
              className="cc-pill cc-pill-sm border border-neutral-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{copiedId === `json_${entry.id}` ? "Copied" : "Copy JSON"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200"
              aria-label="Close trace detail"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        <pre className="p-4 bg-slate-950 text-slate-100 font-mono text-[11.5px] leading-relaxed overflow-auto flex-1 min-h-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {jsonText}
        </pre>
      </div>
    </div>
  );
  if (typeof document === "undefined") return modalTree;
  return createPortal(modalTree, document.body);
}
