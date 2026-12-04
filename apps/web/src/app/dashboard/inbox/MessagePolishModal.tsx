"use client";

import React, { useEffect, useState } from "react";
import { Check, Languages, Send, X } from "lucide-react";
import { AiThinkingOrb, WhatsAppLogoIcon } from "@cc/ui";
import {
  detectClientNonEnglishHint,
  isValidEnglishTranslation,
  type CustomerDetectedLanguage,
  type MessageAiTranslationData,
} from "./inbox-helpers";

export interface MessagePolishModalState {
  convId: string;
  recipientName: string;
  originalText: string;
  enhancedText: string;
  nativeText?: string | null;
  customerLanguage?: CustomerDetectedLanguage | null;
  loading: boolean;
  changed: boolean;
}

export function MessagePolishModal({
  state,
  onSendChosen,
  onCancel,
}: {
  state: MessagePolishModalState | null;
  onSendChosen: (
    chosenText: string,
    aiTranslationMeta?: MessageAiTranslationData | null
  ) => void;
  onCancel: () => void;
}) {
  const [editedEnhanced, setEditedEnhanced] = useState("");
  const [editedNative, setEditedNative] = useState("");

  useEffect(() => {
    if (state) {
      const origHint = detectClientNonEnglishHint(state.originalText);
      setEditedEnhanced(
        state.enhancedText || (origHint ? "" : state.originalText)
      );
      setEditedNative(state.nativeText || state.originalText);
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

  const originalIsNonEnglish = Boolean(
    detectClientNonEnglishHint(state.originalText)
  );
  const trimmedEnhanced =
    editedEnhanced.trim() ||
    state.enhancedText ||
    (originalIsNonEnglish ? "" : state.originalText);
  const hasNativeOption = Boolean(
    state.customerLanguage &&
      state.customerLanguage.languageCode !== "en" &&
      (state.loading || (state.nativeText && state.nativeText.trim()))
  );
  const langName = state.customerLanguage?.languageName || "Customer Language";
  const langCode = state.customerLanguage?.languageCode || "und";
  const trimmedNative =
    editedNative.trim() || state.nativeText || state.enhancedText || state.originalText;

  const buildNativeMeta = (): MessageAiTranslationData | null =>
    state.customerLanguage &&
    isValidEnglishTranslation(trimmedNative, trimmedEnhanced)
      ? {
          sourceLanguage: langName,
          sourceLanguageCode: langCode,
          englishText: trimmedEnhanced,
          direction: "OUTBOUND_NATIVE",
        }
      : null;

  return (
    <div
      className="fixed inset-0 z-[910] flex items-end sm:items-center justify-center bg-neutral-900/45 backdrop-blur-[2px] cc-backdrop-in p-0 sm:p-4 overflow-hidden"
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
          <div className="flex items-center gap-2.5 min-w-0">
            <AiThinkingOrb
              state="composing"
              size={20}
              theme="light"
              paused={!state.loading}
              label="Reply formatting assistant"
            />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-neutral-900 truncate">
                {hasNativeOption
                  ? `Choose Reply Language (${langName} or English)`
                  : "Quick Spelling & Tone Check"}
              </h3>
              <p className="text-[11px] text-neutral-500 truncate">
                {hasNativeOption
                  ? `${state.recipientName} wrote in ${langName}. Choose which version to send.`
                  : `Choose which version to send to ${state.recipientName}`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden sm:inline-block text-[11px] font-mono text-neutral-500">
              Esc
            </span>
            <button
              type="button"
              onClick={onCancel}
              className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:p-1.5 rounded-lg hover:bg-neutral-200/70 text-neutral-500 inline-flex items-center justify-center cursor-pointer shrink-0"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 space-y-3 bg-white">
          {hasNativeOption && (
            <div className="rounded-xl border border-[#00a884]/60 bg-emerald-50/55 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#008069] inline-flex items-center gap-1.5">
                  {state.loading ? (
                    <>
                      <AiThinkingOrb
                        state="connecting"
                        size={20}
                        theme="light"
                        label={`Translating into ${langName}`}
                      />
                      <span>Translating into {langName}...</span>
                    </>
                  ) : (
                    <>
                      <Languages className="w-3.5 h-3.5" />
                      <span>In {langName} (Customer&apos;s Language)</span>
                    </>
                  )}
                </span>
              </div>

              {state.loading ? (
                <div className="space-y-2 py-1">
                  <div className="h-4 w-5/6 rounded-lg cc-skeleton" />
                  <div className="h-4 w-2/3 rounded-lg cc-skeleton" />
                </div>
              ) : (
                <textarea
                  rows={3}
                  aria-label={`Reply in ${langName}`}
                  value={editedNative}
                  onChange={(e) => setEditedNative(e.target.value)}
                  className="w-full rounded-lg border border-emerald-300 bg-white px-2.5 py-2 text-[13.5px] text-neutral-900 leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35 focus-visible:border-[#008069] resize-none"
                />
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={state.loading || !trimmedNative || !trimmedEnhanced}
                  onClick={() =>
                    onSendChosen(
                      `${trimmedNative}\n\n${trimmedEnhanced}`,
                      buildNativeMeta()
                    )
                  }
                  className="text-xs font-medium text-[#008069] hover:bg-emerald-100/70 px-2.5 py-1 rounded-lg border border-emerald-200 bg-white disabled:opacity-45 cursor-pointer"
                >
                  Send Both ({langName} + English)
                </button>
                <button
                  type="button"
                  disabled={state.loading || !trimmedNative}
                  onClick={() => onSendChosen(trimmedNative, buildNativeMeta())}
                  className="cc-btn cc-btn-sm cc-btn-primary disabled:opacity-45 cursor-pointer"
                >
                  <WhatsAppLogoIcon size={13} />
                  <span>Send in {langName}</span>
                </button>
              </div>
            </div>
          )}

          {/* English Enhanced Version */}
          <div
            className={`rounded-xl border p-3 space-y-2 ${
              hasNativeOption
                ? "border-neutral-200 bg-neutral-50/60"
                : "border-[#00a884]/50 bg-emerald-50/45"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={`text-xs font-semibold inline-flex items-center gap-1.5 ${
                  hasNativeOption ? "text-neutral-800" : "text-[#008069]"
                }`}
              >
                {state.loading ? (
                  <>
                    <AiThinkingOrb
                      state="composing"
                      size={20}
                      theme="light"
                      label="Formatting your reply"
                    />
                    <span>Formatting your reply...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#008069]" />
                    <span>
                      {hasNativeOption
                        ? "In English"
                        : "Enhanced Reply (Recommended)"}
                    </span>
                  </>
                )}
              </span>
              {!state.loading && !state.changed && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-white border border-emerald-200 text-emerald-800">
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
                aria-label="Enhanced English reply"
                value={editedEnhanced}
                onChange={(e) => setEditedEnhanced(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !hasNativeOption) {
                    e.preventDefault();
                    onSendChosen(trimmedEnhanced, null);
                  }
                }}
                className="w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-2 text-[13.5px] text-neutral-900 leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35 focus-visible:border-[#008069] resize-none"
              />
            )}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={state.loading || !trimmedEnhanced}
                onClick={() => onSendChosen(trimmedEnhanced, null)}
                className={`cc-btn cc-btn-sm ${
                  hasNativeOption ? "cc-btn-secondary" : "cc-btn-primary"
                } disabled:opacity-45 cursor-pointer`}
              >
                <WhatsAppLogoIcon size={13} />
                <span>{hasNativeOption ? "Send in English" : "Send Enhanced"}</span>
              </button>
            </div>
          </div>

          {/* Original Message */}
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
                onClick={() => onSendChosen(state.originalText, null)}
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
