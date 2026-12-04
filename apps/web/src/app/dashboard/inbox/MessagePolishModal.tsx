"use client";

import React, { useEffect, useState } from "react";
import { Check, Loader2, Send, X } from "lucide-react";
import { WhatsAppLogoIcon } from "@cc/ui";

export interface MessagePolishModalState {
  convId: string;
  recipientName: string;
  originalText: string;
  enhancedText: string;
  loading: boolean;
  changed: boolean;
}

export function MessagePolishModal({
  state,
  onSendChosen,
  onCancel,
}: {
  state: MessagePolishModalState | null;
  onSendChosen: (chosenText: string) => void;
  onCancel: () => void;
}) {
  const [editedEnhanced, setEditedEnhanced] = useState("");

  useEffect(() => {
    if (state) {
      setEditedEnhanced(state.enhancedText || state.originalText);
    }
  }, [state]);

  useEffect(() => {
    if (!state) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state, onCancel]);

  if (!state) return null;

  const trimmedEnhanced = editedEnhanced.trim() || state.enhancedText || state.originalText;

  return (
    <div
      className="fixed inset-0 z-[910] flex items-end sm:items-center justify-center bg-slate-900/45 backdrop-blur-[2px] cc-backdrop-in p-0 sm:p-4 overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Review and format reply"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg max-h-[92dvh] overflow-y-auto scroll-contain rounded-t-2xl sm:rounded-2xl bg-white border border-[#d1d7db] shadow-2xl cc-modal-in pb-safe"
      >
        <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between gap-3 bg-neutral-50">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-neutral-900 truncate">
              Quick Spelling &amp; Tone Check
            </h3>
            <p className="text-[11px] text-neutral-500 truncate">
              Choose which version to send to {state.recipientName}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 rounded-lg hover:bg-neutral-200/70 text-neutral-500 cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 bg-white">
          {/* Option 1: Enhanced Version */}
          <div className="rounded-xl border border-[#00a884]/50 bg-emerald-50/45 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#008069] inline-flex items-center gap-1.5">
                {state.loading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Formatting your reply...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Enhanced Reply (Recommended)</span>
                  </>
                )}
              </span>
              {!state.loading && !state.changed && (
                <span className="cc-pill cc-pill-sm text-[10.5px] font-medium bg-white border border-emerald-200 text-emerald-800">
                  <span>Already clean</span>
                </span>
              )}
            </div>

            {state.loading ? (
              <div className="space-y-2 py-1">
                <div className="h-4 w-5/6 rounded-lg cc-skeleton" />
                <div className="h-4 w-2/3 rounded-lg cc-skeleton" />
              </div>
            ) : (
              <textarea
                rows={3}
                value={editedEnhanced}
                onChange={(e) => setEditedEnhanced(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    onSendChosen(trimmedEnhanced);
                  }
                }}
                className="w-full rounded-lg border border-emerald-300 bg-white px-2.5 py-2 text-[13.5px] text-neutral-900 leading-relaxed focus:outline-none focus:border-[#00a884] resize-none"
              />
            )}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={state.loading || !trimmedEnhanced}
                onClick={() => onSendChosen(trimmedEnhanced)}
                className="cc-btn cc-btn-sm cc-btn-primary disabled:opacity-45 cursor-pointer"
              >
                <WhatsAppLogoIcon size={13} />
                <span>Send Enhanced</span>
              </button>
            </div>
          </div>

          {/* Option 2: Original Message */}
          <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-neutral-700">
                Your Original Message
              </span>
            </div>
            <p className="text-[13px] text-neutral-700 whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed bg-white rounded-lg border border-neutral-200 px-2.5 py-2">
              {state.originalText}
            </p>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={onCancel}
                className="text-xs font-medium text-neutral-600 hover:text-neutral-900 px-2 py-1 rounded-lg hover:bg-neutral-200/60 cursor-pointer"
              >
                Back to edit
              </button>
              <button
                type="button"
                onClick={() => onSendChosen(state.originalText)}
                className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
              >
                <Send className="w-3 h-3" />
                <span>Send Original</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
