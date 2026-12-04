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
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setHolding(false);
      return;
    }

    previousActiveRef.current =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;

    const rafId =
      typeof window !== "undefined"
        ? window.requestAnimationFrame(() => {
            if (cancelBtnRef.current && !cancelBtnRef.current.disabled) {
              cancelBtnRef.current.focus();
            } else {
              dialogRef.current?.focus();
            }
          })
        : 0;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyRef.current) {
        e.preventDefault();
        onCancelRef.current();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);

        if (focusables.length === 0) {
          e.preventDefault();
          dialogRef.current.focus();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || !dialogRef.current.contains(active) || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || !dialogRef.current.contains(active) || active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (rafId && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener("keydown", onKeyDown);
      const prev = previousActiveRef.current;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open || !dialogRef.current || typeof document === "undefined") return;
    const active = document.activeElement as HTMLElement | null;
    const activeInside =
      active !== null &&
      (active === dialogRef.current || dialogRef.current.contains(active));
    const activeDisabled =
      active !== null &&
      "disabled" in active &&
      Boolean((active as HTMLButtonElement).disabled);
    if ((activeInside && activeDisabled) || (!activeInside && busy)) {
      dialogRef.current.focus();
    }
  }, [open, busy]);

  if (!open) return null;

  const startHold = () => {
    if (!holdToConfirm || busyRef.current) return;
    setHolding(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setHolding(false);
      if (!busyRef.current) {
        void onConfirmRef.current();
      }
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
        className="fixed inset-0 bg-neutral-900/40 backdrop-blur-[2px] cc-backdrop-in"
        onClick={() => !busy && onCancel()}
      />
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="relative z-10 w-full sm:max-w-md max-h-[90dvh] flex flex-col bg-white border border-[#d1d7db] rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden cc-modal-in pb-safe focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
      >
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
              ref={cancelBtnRef}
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
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    if (!e.repeat && !holding && !busy) {
                      startHold();
                    }
                  }
                }}
                onKeyUp={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    cancelHold();
                  }
                }}
                onBlur={cancelHold}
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
