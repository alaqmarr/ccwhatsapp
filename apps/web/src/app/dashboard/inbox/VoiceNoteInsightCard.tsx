"use client";

import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  Copy,
  FileAudio2,
  Languages,
  Loader2,
  Maximize2,
  MessageSquareText,
  RefreshCw,
  Users,
  X,
} from "lucide-react";
import { AiThinkingOrb, ThinkingLine } from "@cc/ui";
import {
  needsVoiceTranscriptUpgrade,
  type VoiceTranscriptMetadata,
} from "./inbox-helpers";

type VoiceTabId = "summary" | "transcript" | "translation";

const VOICE_TRANSCRIBE_STEPS = [
  "Step 1 of 3: Transcribing entire audio...",
  "Step 2 of 3: Separating speakers & translating to clean English...",
  "Step 3 of 3: Summarizing requirement & staff actions with chat/media context...",
];

const NON_SPEC_NOISE_RE =
  /^(?:[^:]+:\s*)?(?:none(?:\s+mentioned)?|not\s+applicable|n\/a|unknown|not\s+stated|nil|none\s+specified)\.?$/i;

function filterConcreteSpecs(specs: unknown): string[] {
  if (!Array.isArray(specs)) return [];
  return specs
    .map((s) => String(s || "").trim())
    .filter(
      (s) =>
        Boolean(s) &&
        !NON_SPEC_NOISE_RE.test(s) &&
        !/:\s*not\s+applicable\b/i.test(s)
    )
    .slice(0, 5);
}

export interface VoiceNoteInsightCardProps {
  messageId: string;
  senderName: string;
  sentAtLabel: string;
  voiceTranscript?: VoiceTranscriptMetadata;
  isTranscribingVoice?: boolean;
  onTranscribeVoiceNote?: (msgId: string, forceRetranscribe?: boolean) => void;
  onCopyToast: (msg: string) => void;
}

export const VoiceNoteInsightCard = React.memo(function VoiceNoteInsightCard({
  messageId,
  senderName,
  sentAtLabel,
  voiceTranscript: vt,
  isTranscribingVoice,
  onTranscribeVoiceNote,
  onCopyToast,
}: VoiceNoteInsightCardProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<VoiceTabId>("summary");

  useEffect(() => {
    if (!modalOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [modalOpen]);

  const thinkingBanner = isTranscribingVoice ? (
    <div className="rounded-lg bg-emerald-50/90 border border-emerald-200 px-2.5 py-2 flex items-center gap-2 text-[12px] font-medium text-[#005c4b]">
      <AiThinkingOrb
        state="working"
        size={20}
        theme="light"
        label="Understanding voice note"
      />
      <ThinkingLine
        steps={VOICE_TRANSCRIBE_STEPS}
        size="xs"
      />
    </div>
  ) : null;

  const derived = useMemo(() => {
    const hasData = Boolean(
      vt?.englishTranslation || vt?.englishSummary || vt?.transcript
    );
    const needsUpgrade = needsVoiceTranscriptUpgrade(vt);
    const fullTranscriptText = String(
      vt?.englishTranslation || vt?.englishSummary || vt?.transcript || ""
    ).trim();
    const rawSummary = String(
      vt?.requirementSummary || vt?.englishSummary || ""
    ).trim();
    const summaryText =
      rawSummary &&
      !needsVoiceTranscriptUpgrade({
        transcript: vt?.transcript,
        englishTranslation: rawSummary,
      })
        ? rawSummary
        : fullTranscriptText;
    const dialogueTurns = Array.isArray(vt?.dialogueTurns)
      ? vt.dialogueTurns.filter((t) => Boolean(t?.text))
      : [];
    const participants = Array.isArray(vt?.participants)
      ? vt.participants.filter((p) => Boolean(p?.speaker))
      : [];
    const isMultiSpeaker =
      Boolean(vt?.isMultiSpeakerCall) ||
      dialogueTurns.length >= 2 ||
      participants.length >= 2;
    const staffActions = Array.isArray(vt?.staffActionItems)
      ? vt.staffActionItems.filter(Boolean)
      : [];
    const concreteSpecs = filterConcreteSpecs(vt?.keySpecs);
    const pairedNote = String(vt?.pairedContextNote || "").trim();
    const corrections = Array.isArray(vt?.smartCorrections)
      ? vt.smartCorrections.filter(Boolean)
      : [];
    const rawOriginal = String(vt?.transcript || "").trim();
    const hasDifferentRaw = Boolean(rawOriginal) && rawOriginal !== fullTranscriptText;
    const langLabel =
      vt?.detectedLanguage &&
      vt.detectedLanguage.toLowerCase() !== "detected automatically"
        ? vt.detectedLanguage
        : needsUpgrade
        ? "Updating..."
        : "";
    const isNonEnglish =
      Boolean(langLabel) && langLabel.toLowerCase() !== "english";
    return {
      hasData,
      needsUpgrade,
      fullTranscriptText,
      summaryText,
      dialogueTurns,
      participants,
      isMultiSpeaker,
      staffActions,
      concreteSpecs,
      pairedNote,
      corrections,
      rawOriginal,
      hasDifferentRaw,
      langLabel,
      isNonEnglish,
    };
  }, [vt]);

  const {
    hasData,
    needsUpgrade,
    fullTranscriptText,
    summaryText,
    dialogueTurns,
    participants,
    isMultiSpeaker,
    staffActions,
    concreteSpecs,
    pairedNote,
    corrections,
    rawOriginal,
    hasDifferentRaw,
    langLabel,
    isNonEnglish,
  } = derived;

  if (!hasData) {
    if (isTranscribingVoice) {
      return <div className="my-1.5">{thinkingBanner}</div>;
    }
    if (onTranscribeVoiceNote) {
      return (
        <div className="mb-1.5">
          <button
            type="button"
            disabled={isTranscribingVoice}
            onClick={(ev) => {
              ev.stopPropagation();
              onTranscribeVoiceNote(messageId);
            }}
            data-tooltip="Transcribe, translate, and summarize this voice note"
            className="cc-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/90 hover:bg-white border border-black/10 text-[12px] leading-[16px] font-medium text-[#008069] cursor-pointer disabled:opacity-50"
          >
            <FileAudio2 className="w-3.5 h-3.5" />
            <span>Transcribe Voice Note</span>
          </button>
        </div>
      );
    }
    return null;
  }
  const showTranslationTab = isNonEnglish || hasDifferentRaw;

  const openModalOnTab = (tab: VoiceTabId) => {
    setActiveTab(tab);
    setModalOpen(true);
  };

  const copyText = async (text: string, notice: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      onCopyToast(notice);
    } catch {
      onCopyToast("Could not copy text.");
    }
  };

  const formattedDialogueCopy =
    dialogueTurns.length > 0
      ? dialogueTurns.map((t) => `${t.speaker}: ${t.text}`).join("\n")
      : fullTranscriptText;

  return (
    <>
      <div
        onClick={(ev) => ev.stopPropagation()}
        className="my-1.5 rounded-xl bg-white/85 border border-black/10 p-2.5 text-[13px] leading-[18px] space-y-2 shadow-2xs"
      >
        {thinkingBanner}

        {/* Top compact tabs row over summary */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/8 pb-1.5">
          <div
            role="tablist"
            aria-label="Voice note sections"
            className="inline-flex items-center gap-0.5 rounded-lg bg-neutral-100/90 p-0.5 border border-black/6"
          >
            <button
              type="button"
              role="tab"
              aria-selected={true}
              onClick={() => openModalOnTab("summary")}
              data-tooltip="View full requirement summary & next steps"
              className="px-2 py-1 rounded-md bg-white text-[#111827] shadow-2xs text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <FileAudio2 className="w-3 h-3 text-[#008069]" />
              <span>Summary</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={false}
              onClick={() => openModalOnTab("transcript")}
              data-tooltip={
                isMultiSpeaker
                  ? "View speaker-separated customer & staff transcript"
                  : "View complete voice note transcript"
              }
              className="px-2 py-1 rounded-md text-[#52606d] hover:text-[#111827] hover:bg-white/60 text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors duration-150"
            >
              <MessageSquareText className="w-3 h-3" />
              <span>{isMultiSpeaker ? "Transcript" : "Transcript"}</span>
            </button>
            {showTranslationTab && (
              <button
                type="button"
                role="tab"
                aria-selected={false}
                onClick={() => openModalOnTab("translation")}
                data-tooltip="Compare English translation with original transcript"
                className="px-2 py-1 rounded-md text-[#52606d] hover:text-[#111827] hover:bg-white/60 text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors duration-150"
              >
                <Languages className="w-3 h-3" />
                <span>Translation</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onTranscribeVoiceNote && (
              <button
                type="button"
                disabled={isTranscribingVoice}
                onClick={() => onTranscribeVoiceNote(messageId, true)}
                data-tooltip={
                  needsUpgrade
                    ? "Translate & fix this voice note"
                    : "Re-analyze with latest chat context"
                }
                aria-label="Re-analyze voice note"
                className="p-1.5 rounded-md text-[#008069] hover:bg-emerald-50 cursor-pointer disabled:opacity-50 transition-colors duration-150"
              >
                {isTranscribingVoice ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => openModalOnTab("summary")}
              data-tooltip="Open full voice details"
              aria-label="Open full voice details"
              className="p-1.5 rounded-md text-[#52606d] hover:text-[#111827] hover:bg-neutral-100 cursor-pointer transition-colors duration-150"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Metadata badges row */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="font-semibold text-[#005c4b]">
            {isMultiSpeaker ? "Call recording" : "Voice note"}
            {langLabel ? ` (${langLabel})` : ""}
          </span>
          {isMultiSpeaker && (
            <span className="inline-flex items-center gap-1 rounded bg-sky-50 border border-sky-200 px-1.5 py-0.5 font-medium text-sky-900">
              <Users className="w-3 h-3" />
              <span>Multi-speaker</span>
            </span>
          )}
          {(corrections.length > 0 || (Boolean(vt?.englishTranslation) && hasDifferentRaw)) && (
            <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-medium text-[#005c4b]">
              Smart corrected
            </span>
          )}
          {participants.slice(0, 3).map((p, idx) => (
            <span
              key={`${messageId}-ip-${idx}`}
              className={`rounded px-1.5 py-0.5 font-medium border ${
                p.role === "CLASSIC_CONCEPTS"
                  ? "bg-emerald-50/70 border-emerald-200 text-[#005c4b]"
                  : p.role === "CUSTOMER"
                  ? "bg-amber-50/80 border-amber-200 text-amber-900"
                  : "bg-neutral-100 border-black/10 text-[#3b4a54]"
              }`}
            >
              {p.speaker}
            </span>
          ))}
        </div>

        {/* Concise scannable Requirement Summary */}
        <div className="space-y-1.5">
          <p className="text-[13px] leading-[19px] text-[#111b21] line-clamp-4">
            {summaryText}
          </p>

          {concreteSpecs.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {concreteSpecs.slice(0, 3).map((spec, idx) => (
                <span
                  key={`${messageId}-cspec-${idx}`}
                  className="rounded-md bg-neutral-100/90 border border-black/8 px-2 py-0.5 text-[11px] font-medium text-[#1f2c33]"
                >
                  {spec}
                </span>
              ))}
            </div>
          )}

          {staffActions.length > 0 && (
            <p className="text-[12px] leading-[17px] text-[#005c4b] font-medium">
              Next step: {staffActions[0]}
            </p>
          )}
        </div>

        {/* Footer quick-open triggers */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11.5px]">
          <button
            type="button"
            onClick={() => openModalOnTab("summary")}
            className="font-semibold text-[#008069] hover:text-[#005c4b] cursor-pointer"
          >
            Open full details
          </button>
          <div className="flex items-center gap-3 text-[#52606d]">
            <button
              type="button"
              onClick={() => openModalOnTab("transcript")}
              className="hover:text-[#111827] font-medium cursor-pointer"
            >
              {dialogueTurns.length > 0
                ? `Read call (${dialogueTurns.length} turns)`
                : "Read transcript"}
            </button>
            {showTranslationTab && (
              <button
                type="button"
                onClick={() => openModalOnTab("translation")}
                className="hover:text-[#111827] font-medium cursor-pointer"
              >
                Original &amp; translation
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Responsive Desktop Modal / Mobile Bottom Drawer */}
      {modalOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isMultiSpeaker ? "Call recording details" : "Voice note details"}
            onClick={() => setModalOpen(false)}
            className="fixed inset-0 z-[90] bg-neutral-950/40 backdrop-blur-[2px] flex items-end sm:items-center justify-center sm:p-4"
          >
            <div
              onClick={(ev) => ev.stopPropagation()}
              className="w-full max-w-2xl max-h-[86dvh] sm:max-h-[82dvh] rounded-t-2xl sm:rounded-2xl bg-white border border-neutral-200 shadow-2xl flex flex-col overflow-hidden pb-safe"
            >
              {/* Mobile drag handle */}
              <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
                <span className="w-10 h-1 rounded-full bg-neutral-300" />
              </div>

              {/* Modal Header */}
              <div className="flex items-start justify-between gap-3 px-4 sm:px-5 pt-3 pb-3 border-b border-neutral-200 shrink-0">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#e8f5f0] text-[#008069] shrink-0">
                      <FileAudio2 className="w-3.5 h-3.5" />
                    </span>
                    <h3 className="text-[16px] leading-[22px] font-semibold text-[#111827]">
                      {isMultiSpeaker ? "Call Recording Details" : "Voice Note Details"}
                    </h3>
                    {langLabel && (
                      <span className="rounded-md bg-neutral-100 border border-neutral-200 px-2 py-0.5 text-[11px] font-medium text-neutral-700">
                        {langLabel}
                      </span>
                    )}
                    {isMultiSpeaker && (
                      <span className="rounded-md bg-sky-50 border border-sky-200 px-2 py-0.5 text-[11px] font-medium text-sky-900">
                        Multi-speaker
                      </span>
                    )}
                  </div>
                  <p className="text-[12px] leading-[16px] text-[#52606d]">
                    From {senderName} • {sentAtLabel}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {onTranscribeVoiceNote && (
                    <button
                      type="button"
                      disabled={isTranscribingVoice}
                      onClick={() => onTranscribeVoiceNote(messageId, true)}
                      data-tooltip="Re-analyze voice note with latest context"
                      className="cc-btn cc-btn-sm cc-btn-secondary h-8 px-2.5 text-[12px] cursor-pointer disabled:opacity-50"
                    >
                      {isTranscribingVoice ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>{isTranscribingVoice ? "Working..." : "Re-analyze"}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    data-tooltip="Close (Esc)"
                    aria-label="Close voice details"
                    className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[#52606d] hover:text-[#111827] hover:bg-neutral-100 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Modal Navigation Tabs */}
              <div
                role="tablist"
                aria-label="Voice inspector tabs"
                className="flex items-center gap-1 px-4 sm:px-5 pt-2.5 pb-2 border-b border-neutral-200 bg-neutral-50/70 shrink-0"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "summary"}
                  onClick={() => setActiveTab("summary")}
                  className={`px-3 py-1.5 rounded-lg text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors duration-150 ${
                    activeTab === "summary"
                      ? "bg-[#111827] text-white shadow-2xs"
                      : "text-[#52606d] hover:text-[#111827] hover:bg-white"
                  }`}
                >
                  <FileAudio2 className="w-3.5 h-3.5" />
                  <span>Summary</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "transcript"}
                  onClick={() => setActiveTab("transcript")}
                  className={`px-3 py-1.5 rounded-lg text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors duration-150 ${
                    activeTab === "transcript"
                      ? "bg-[#111827] text-white shadow-2xs"
                      : "text-[#52606d] hover:text-[#111827] hover:bg-white"
                  }`}
                >
                  <MessageSquareText className="w-3.5 h-3.5" />
                  <span>
                    {isMultiSpeaker ? "Call Transcript" : "Transcript"}
                  </span>
                </button>
                {showTranslationTab && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "translation"}
                    onClick={() => setActiveTab("translation")}
                    className={`px-3 py-1.5 rounded-lg text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors duration-150 ${
                      activeTab === "translation"
                        ? "bg-[#111827] text-white shadow-2xs"
                        : "text-[#52606d] hover:text-[#111827] hover:bg-white"
                    }`}
                  >
                    <Languages className="w-3.5 h-3.5" />
                    <span>Translation &amp; Original</span>
                  </button>
                )}
              </div>

              {/* Modal Body */}
              <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
                {activeTab === "summary" && (
                  <div className="space-y-4">
                    {pairedNote && (
                      <div className="rounded-lg bg-[#e8f5f0]/80 border border-emerald-200 px-3 py-2 text-[12px] text-[#005c4b] font-medium">
                        Paired context: {pairedNote}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <div className="cc-label text-[#52606d]">Requirement Summary</div>
                      <p className="text-[14px] leading-[22px] text-[#111827]">
                        {summaryText}
                      </p>
                    </div>

                    {concreteSpecs.length > 0 && (
                      <div className="space-y-2">
                        <div className="cc-label text-[#52606d]">Key Details Noted</div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {concreteSpecs.map((spec, idx) => (
                            <div
                              key={`${messageId}-mspec-${idx}`}
                              className="rounded-lg bg-neutral-50 border border-neutral-200 px-3 py-2 text-[13px] leading-[18px] text-[#1f2937]"
                            >
                              {spec}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {staffActions.length > 0 && (
                      <div className="rounded-xl bg-[#e8f5f0]/60 border border-emerald-200 p-3.5 space-y-2">
                        <div className="cc-label text-[#005c4b]">Next Steps for Staff</div>
                        <ol className="space-y-1.5 text-[13px] leading-[19px] text-[#111827]">
                          {staffActions.map((act, idx) => (
                            <li key={`${messageId}-mact-${idx}`}>
                              {idx + 1}. {act}
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}

                    {corrections.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        <div className="cc-label text-[#52606d]">Smart Phonetic Corrections</div>
                        <div className="flex flex-wrap gap-1.5">
                          {corrections.map((fix, idx) => (
                            <span
                              key={`${messageId}-mfix-${idx}`}
                              className="rounded-md bg-neutral-100 border border-neutral-200 px-2.5 py-1 text-[12px] text-[#374151]"
                            >
                              {fix}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === "transcript" && (
                  <div className="space-y-3">
                    {dialogueTurns.length > 0 ? (
                      <>
                        {participants.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                            <span className="font-medium text-[#52606d]">Speakers:</span>
                            {participants.map((p, idx) => (
                              <span
                                key={`${messageId}-mpart-${idx}`}
                                className={`rounded-md px-2 py-0.5 font-medium border ${
                                  p.role === "CLASSIC_CONCEPTS"
                                    ? "bg-emerald-50 border-emerald-200 text-[#005c4b]"
                                    : p.role === "CUSTOMER"
                                    ? "bg-amber-50 border-amber-200 text-amber-900"
                                    : "bg-neutral-100 border-neutral-200 text-neutral-700"
                                }`}
                              >
                                {p.speaker}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="space-y-2">
                          {dialogueTurns.map((turn, idx) => (
                            <div
                              key={`${messageId}-mturn-${idx}`}
                              className={`rounded-xl border px-3.5 py-2.5 text-[13.5px] leading-[20px] ${
                                turn.role === "CLASSIC_CONCEPTS"
                                  ? "bg-[#e8f5f0]/55 border-emerald-200"
                                  : turn.role === "CUSTOMER"
                                  ? "bg-white border-neutral-200"
                                  : "bg-neutral-50 border-neutral-200"
                              }`}
                            >
                              <div
                                className={`text-[12px] font-semibold mb-0.5 ${
                                  turn.role === "CLASSIC_CONCEPTS"
                                    ? "text-[#005c4b]"
                                    : turn.role === "CUSTOMER"
                                    ? "text-amber-900"
                                    : "text-[#52606d]"
                                }`}
                              >
                                {turn.speaker}
                              </div>
                              <p className="text-[#111827]">{turn.text}</p>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <div className="space-y-2">
                        <div className="cc-label text-[#52606d]">
                          Voice Note from {senderName}
                        </div>
                        <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3.5 text-[14px] leading-[22px] text-[#111827] whitespace-pre-wrap">
                          {fullTranscriptText}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === "translation" && showTranslationTab && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="rounded-xl bg-[#e8f5f0]/50 border border-emerald-200 p-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12px] font-semibold text-[#005c4b]">
                            English Translation
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void copyText(
                                fullTranscriptText,
                                "English translation copied."
                              )
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#005c4b] hover:underline cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            <span>Copy</span>
                          </button>
                        </div>
                        <p className="text-[13.5px] leading-[21px] text-[#111827] whitespace-pre-wrap">
                          {fullTranscriptText}
                        </p>
                      </div>

                      <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12px] font-semibold text-neutral-700">
                            Original Audio Transcript
                            {langLabel ? ` (${langLabel})` : ""}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void copyText(
                                rawOriginal || fullTranscriptText,
                                "Original transcript copied."
                              )
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-neutral-600 hover:underline cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            <span>Copy</span>
                          </button>
                        </div>
                        <p className="text-[13.5px] leading-[21px] text-[#1f2937] whitespace-pre-wrap">
                          {rawOriginal || fullTranscriptText}
                        </p>
                      </div>
                    </div>

                    {corrections.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="cc-label text-[#52606d]">Smart Corrections Made</div>
                        <div className="flex flex-wrap gap-1.5">
                          {corrections.map((fix, idx) => (
                            <span
                              key={`${messageId}-tfix-${idx}`}
                              className="rounded-md bg-neutral-100 border border-neutral-200 px-2.5 py-1 text-[12px] text-[#374151]"
                            >
                              {fix}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-t border-neutral-200 bg-neutral-50/80 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    if (activeTab === "summary") {
                      void copyText(summaryText, "Summary copied.");
                    } else if (activeTab === "transcript") {
                      void copyText(formattedDialogueCopy, "Transcript copied.");
                    } else {
                      void copyText(
                        `English:\n${fullTranscriptText}\n\nOriginal:\n${rawOriginal || fullTranscriptText}`,
                        "Translation and original copied."
                      );
                    }
                  }}
                  className="cc-btn cc-btn-sm cc-btn-secondary h-8 px-3 text-[12px] cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>
                    {activeTab === "summary"
                      ? "Copy Summary"
                      : activeTab === "transcript"
                      ? "Copy Transcript"
                      : "Copy Both"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="cc-btn cc-btn-sm h-8 px-4 bg-[#111827] hover:bg-neutral-800 text-white text-[12px] font-medium cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
});
