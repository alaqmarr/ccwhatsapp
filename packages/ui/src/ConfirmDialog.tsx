"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** When true on destructive actions, requires a brief press-and-hold (650ms) to confirm. */
  holdToConfirm?: boolean;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

/**
 * Accessible confirmation modal replacing blocking browser confirm/alert prompts.
 * Uses composite clip-path hold feedback for high-risk destructive actions.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  holdToConfirm = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [holding, setHolding] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!open) {
      setHolding(false);
      if (timerRef.current) clearTimeout(timerRef.current);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [open, busy, onCancel]);

  if (!open) return null;

  const startHold = () => {
    if (!holdToConfirm || busy) return;
    setHolding(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setHolding(false);
      void onConfirm();
    }, 650);
  };

  const cancelHold = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setHolding(false);
  };

  const dialogTree = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cc-confirm-title"
      className="fixed inset-0 z-[950] flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden"
    >
      <div
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-[2px] cc-backdrop-in"
        onClick={() => !busy && onCancel()}
      />
      <div className="relative z-10 w-full sm:max-w-md max-h-[90dvh] flex flex-col bg-white border border-[#d1d7db] rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden cc-modal-in pb-safe">
        <div className="p-5 overflow-y-auto scroll-contain space-y-4">
          <div className="space-y-1.5">
            <h3
              id="cc-confirm-title"
              className="font-display text-base font-semibold tracking-tight text-[#111b21]"
            >
              {title}
            </h3>
            <p className="text-[13px] leading-relaxed text-[#54656f] [overflow-wrap:anywhere]">
              {description}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="cc-btn cc-btn-secondary cursor-pointer disabled:opacity-50"
            >
              {cancelLabel}
            </button>

            {holdToConfirm ? (
              <button
                type="button"
                disabled={busy}
                onPointerDown={startHold}
                onPointerUp={cancelHold}
                onPointerLeave={cancelHold}
                onPointerCancel={cancelHold}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === " ") && !holding && !busy) {
                    e.preventDefault();
                    void onConfirm();
                  }
                }}
                className="cc-btn relative overflow-hidden bg-rose-50 text-rose-900 border border-rose-300 cursor-pointer disabled:opacity-50"
              >
                <span
                  aria-hidden="true"
                  style={{
                    clipPath: holding ? "inset(0 0% 0 0)" : "inset(0 100% 0 0)",
                    transition: holding
                      ? "clip-path 650ms linear"
                      : "clip-path 180ms cubic-bezier(0.23, 1, 0.32, 1)",
                  }}
                  className="absolute inset-0 bg-rose-600 text-white flex items-center justify-center pointer-events-none"
                >
                  Hold...
                </span>
                <span className="relative">{busy ? "Working..." : `Hold to ${confirmLabel}`}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onConfirm()}
                className={`cc-btn text-white cursor-pointer disabled:opacity-50 ${
                  destructive
                    ? "bg-rose-600 hover:bg-rose-700"
                    : "bg-[#008069] hover:bg-[#006b57]"
                }`}
              >
                {busy ? "Working..." : confirmLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document === "undefined") return dialogTree;
  return createPortal(dialogTree, document.body);
}
