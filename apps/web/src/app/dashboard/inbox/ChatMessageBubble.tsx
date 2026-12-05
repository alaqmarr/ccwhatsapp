"use client";

import React, { useState } from "react";
import {
  ClipboardList,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileAudio2,
  Languages,
  Loader2,
  MapPin,
  RefreshCw,
  StickyNote,
} from "lucide-react";
import {
  AiThinkingOrb,
  ThinkingLine,
  WhatsAppFormattedText,
  WhatsAppMessageTicks,
  explainMetaWhatsAppError,
  formatTimeIst,
  sanitizeLeakedAiJsonText,
  stripWhatsAppFormatting,
} from "@cc/ui";
import {
  MessageMediaRenderer,
  extractMessageMedia,
  type NormalizedMessageMedia,
} from "@/components/MediaAttachmentTools";
import type { ChatMessage, QuotedMessageRef } from "@/lib/inbox-server-data";
import {
  detectClientNonEnglishHint,
  extractCtaButton,
  extractLocationPin,
  extractQuotedReply,
  isStandaloneMediaPlaceholder,
  isValidEnglishTranslation,
  needsVoiceTranscriptUpgrade,
  type MessageAiTranslationData,
  type VoiceTranscriptMetadata,
} from "./inbox-helpers";

export const ChatMessageBubble = React.memo(function ChatMessageBubble({
  message: m,
  isHighlighted,
  aiTranslation,
  isTranslating,
  onTranslateMessage,
  onStartReplyToMessage,
  onStartNoteReplyToMessage,
  onJumpToQuotedMessage,
  onOpenMediaPreview,
  onOpenNewChatWithPhone,
  onCopyToast,
  onRetryFailedMessage,
  onOpenTemplateDialog,
  onTranscribeVoiceNote,
  isTranscribingVoice,
  onExtractMediaSpecs,
  isExtractingSpecs,
}: {
  message: ChatMessage;
  isHighlighted: boolean;
  aiTranslation?: MessageAiTranslationData | null;
  isTranslating?: boolean;
  onTranslateMessage?: (msgId: string) => void;
  onStartReplyToMessage: (m: ChatMessage) => void;
  onStartNoteReplyToMessage: (m: ChatMessage) => void;
  onJumpToQuotedMessage: (quoted: QuotedMessageRef) => void;
  onOpenMediaPreview: (media: NormalizedMessageMedia) => void;
  onOpenNewChatWithPhone: (phone: string, rawDisplay: string) => void;
  onCopyToast: (msg: string) => void;
  onRetryFailedMessage?: (messageId: string, opts?: { asDocument?: boolean }) => void;
  onOpenTemplateDialog?: () => void;
  onTranscribeVoiceNote?: (msgId: string, forceRetranscribe?: boolean) => void;
  isTranscribingVoice?: boolean;
  onExtractMediaSpecs?: (msgId: string) => void;
  isExtractingSpecs?: boolean;
}) {
  const [hideTranslation, setHideTranslation] = useState(false);
  const [showRawVoiceText, setShowRawVoiceText] = useState(false);
  const [showFullVoiceTranscript, setShowFullVoiceTranscript] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const isOutbound = m.direction === "OUTBOUND";
  const quotedReply = extractQuotedReply(m);
  const ctaButton = extractCtaButton(m);
  const locationPin = extractLocationPin(m);
  const msgMedia = extractMessageMedia(m);
  const savedTranslation =
    aiTranslation ||
    ((m.metadata?.aiTranslation as MessageAiTranslationData | undefined) ?? null);
  const hasTranslation = isValidEnglishTranslation(
    m.body,
    savedTranslation?.englishText
  );
  const canTranslateManual =
    (!isOutbound || Boolean(detectClientNonEnglishHint(m.body))) &&
    !hasTranslation &&
    Boolean(onTranslateMessage) &&
    String(m.body || "").trim().length >= 3 &&
    !isStandaloneMediaPlaceholder(m.body, msgMedia?.mediaType);

  const isAcrioBubble = m.billingCategory === "ACRIO";
  const isTemplateBubble = m.messageType === "TEMPLATE";
  const quotedIsAcrio =
    quotedReply?.senderType === "ACRIO" || quotedReply?.senderName === "ACRIO";
  const quotedIsOutbound = quotedReply?.direction === "OUTBOUND";

  return (
    <div
      id={`chat-msg-${m.id}`}
      className={`group flex ${isOutbound ? "justify-end" : "justify-start"}`}
    >
      <div
        onDoubleClick={() => onStartReplyToMessage(m)}
        onClick={(ev) => {
          if (typeof window !== "undefined" && window.innerWidth >= 640) return;
          const target = ev.target as HTMLElement | null;
          if (target?.closest("a,button,video,audio,input")) return;
          setMobileActionsOpen((v) => !v);
        }}
        className={`max-w-[92%] sm:max-w-[80%] lg:max-w-[70%] rounded-2xl px-3.5 py-2 cc-bubble-surface relative transition-colors duration-200 min-w-0 [overflow-wrap:anywhere] ${
          isHighlighted
            ? "ring-2 ring-[#00a884] bg-[#fff8d6] text-[#111b21]"
            : isOutbound
            ? "bg-[#d9fdd3] text-[#111b21] rounded-tr-xs"
            : "bg-white text-[#111b21] rounded-tl-xs"
        }`}
      >
        {/* Floating hover quick-action pill (sits cleanly above bubble header with bridge so cursor never drops hover) */}
        <div
          className={`hidden sm:inline-flex items-center gap-0.5 w-max whitespace-nowrap [overflow-wrap:normal] absolute -top-[26px] z-30 rounded-full bg-white border border-[#d1d7db] shadow-[0_6px_18px_-4px_rgba(17,27,33,0.18),0_2px_6px_-2px_rgba(17,27,33,0.08)] p-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity duration-150 after:content-[''] after:absolute after:inset-x-0 after:-bottom-2.5 after:h-2.5 ${
            isOutbound ? "right-2" : "left-2"
          }`}
        >
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              onStartReplyToMessage(m);
            }}
            data-tooltip="Quote & reply to customer"
            data-tooltip-shortcut="2x Click"
            className="cc-press cc-btn h-6 px-2.5 rounded-full text-[11px] font-medium text-[#54656f] hover:text-[#111b21] hover:bg-[#f0f2f5] cursor-pointer"
          >
            <CornerUpLeft className="w-3 h-3" />
            <span>Reply</span>
          </button>
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              onStartNoteReplyToMessage(m);
            }}
            data-tooltip="Quote this message in a private team note"
            className="cc-press cc-btn h-6 px-2.5 rounded-full text-[11px] font-medium text-amber-800 hover:bg-amber-50 cursor-pointer"
          >
            <StickyNote className="w-3 h-3" />
            <span>Note</span>
          </button>
          {canTranslateManual && (
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                onTranslateMessage?.(m.id);
              }}
              data-tooltip={hasTranslation ? "Refresh English translation" : "Translate message to English"}
              className="cc-press cc-btn h-6 px-2.5 rounded-full text-[11px] font-medium text-[#008069] hover:bg-emerald-50 cursor-pointer"
            >
              <Languages className="w-3 h-3" />
              <span>Translate</span>
            </button>
          )}
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              void navigator.clipboard?.writeText(stripWhatsAppFormatting(m.body));
              onCopyToast("Message text copied.");
            }}
            data-tooltip="Copy message text"
            aria-label="Copy message text"
            className="cc-press w-6 h-6 rounded-full inline-flex items-center justify-center text-[#54656f] hover:text-[#111b21] hover:bg-[#f0f2f5] cursor-pointer shrink-0"
          >
            <Copy className="w-3 h-3" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px] mb-0.5 min-w-0">
          <span className="font-semibold truncate min-w-0 text-[#008069]">
            {m.senderName}
          </span>
          {(isAcrioBubble || isTemplateBubble) && (
            <div className="flex items-center gap-1 shrink-0">
              {isAcrioBubble && (
                <span className="px-1.5 py-0.5 rounded bg-white/80 text-[#008069] text-[11px] font-medium leading-none">
                  Auto
                </span>
              )}
              {isTemplateBubble && (
                <span className="px-1.5 py-0.5 rounded bg-white/80 text-[#54656f] text-[11px] font-medium leading-none">
                  Template
                </span>
              )}
            </div>
          )}
        </div>

        {quotedReply && (
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              onJumpToQuotedMessage(quotedReply);
            }}
            title="Jump to original message"
            className={`w-full text-left my-1 rounded-md px-2.5 py-1.5 border-l-[3.5px] transition cursor-pointer ${
              quotedIsAcrio
                ? "border-sky-600"
                : quotedIsOutbound
                ? "border-[#008069]"
                : "border-[#e31837]"
            } ${
              isOutbound
                ? "bg-[#cfe9ba]/75 hover:bg-[#c5e4ae]"
                : "bg-[#f0f2f5] hover:bg-[#e6eaee]"
            }`}
          >
            <div
              className={`text-[11px] font-semibold truncate ${
                quotedIsAcrio
                  ? "text-sky-800"
                  : quotedIsOutbound
                  ? "text-[#008069]"
                  : "text-[#e31837]"
              }`}
            >
              {quotedReply.senderName}
            </div>
            <div className="text-[12px] text-[#54656f] line-clamp-2 leading-snug">
              {stripWhatsAppFormatting(quotedReply.body)}
            </div>
          </button>
        )}

        {msgMedia && (
          <MessageMediaRenderer
            media={msgMedia}
            onOpenPreview={onOpenMediaPreview}
          />
        )}

        {msgMedia?.mediaType === "AUDIO" &&
          (() => {
            const vt = m.metadata?.voiceTranscript as
              | VoiceTranscriptMetadata
              | undefined;
            const thinkingBanner = isTranscribingVoice ? (
              <div className="rounded-lg bg-emerald-50/90 border border-emerald-200 px-2.5 py-2 flex items-center gap-2 text-[12px] font-medium text-[#005c4b]">
                <AiThinkingOrb
                  state="working"
                  size={20}
                  theme="light"
                  label="Understanding voice note"
                />
                <ThinkingLine
                  steps={[
                    "Step 1 of 3: Transcribing entire audio...",
                    "Step 2 of 3: Separating speakers & translating to clean English...",
                    "Step 3 of 3: Summarizing requirement & staff actions with chat/media context...",
                  ]}
                  size="xs"
                />
              </div>
            ) : null;

            if (vt?.englishTranslation || vt?.englishSummary || vt?.transcript) {
              const needsUpgrade = needsVoiceTranscriptUpgrade(vt);
              const mainText =
                vt.englishTranslation || vt.englishSummary || vt.transcript || "";
              const rawSummary = String(
                vt.requirementSummary || vt.englishSummary || ""
              ).trim();
              const summaryText =
                rawSummary &&
                rawSummary !== mainText &&
                !needsVoiceTranscriptUpgrade({
                  transcript: vt.transcript,
                  englishTranslation: rawSummary,
                })
                  ? rawSummary
                  : "";
              const dialogueTurns = Array.isArray(vt.dialogueTurns)
                ? vt.dialogueTurns.filter((t) => Boolean(t?.text))
                : [];
              const participants = Array.isArray(vt.participants)
                ? vt.participants.filter((p) => Boolean(p?.speaker))
                : [];
              const isMultiSpeaker =
                Boolean(vt.isMultiSpeakerCall) ||
                dialogueTurns.length >= 2 ||
                participants.length >= 2;
              const staffActions = Array.isArray(vt.staffActionItems)
                ? vt.staffActionItems.filter(Boolean)
                : [];
              const keySpecs = Array.isArray(vt.keySpecs)
                ? vt.keySpecs.filter(Boolean)
                : [];
              const pairedNote = String(vt.pairedContextNote || "").trim();
              const corrections = Array.isArray(vt.smartCorrections)
                ? vt.smartCorrections.filter(Boolean)
                : [];
              const hasDifferentTranscript =
                Boolean(vt.transcript) && vt.transcript !== mainText;
              const isLongDialogue = dialogueTurns.length > 5;
              const visibleTurns =
                isLongDialogue && !showFullVoiceTranscript
                  ? dialogueTurns.slice(0, 4)
                  : dialogueTurns;
              const isLongWithSummary =
                !dialogueTurns.length && Boolean(summaryText) && mainText.length > 420;
              const visibleTranscript =
                isLongWithSummary && !showFullVoiceTranscript
                  ? `${mainText.slice(0, 320).trimEnd()}...`
                  : mainText;
              const langBadge =
                vt.detectedLanguage &&
                vt.detectedLanguage.toLowerCase() !== "detected automatically"
                  ? vt.detectedLanguage
                  : needsUpgrade
                  ? "Translating..."
                  : "";
              return (
                <div className="my-1.5 rounded-lg bg-black/[0.04] border border-black/10 px-2.5 py-2 text-[12px] space-y-2">
                  {thinkingBanner}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-[#008069]">
                      <FileAudio2 className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {isMultiSpeaker
                          ? "Call recording"
                          : langBadge === "English" && corrections.length === 0
                          ? "Voice note"
                          : "Voice note translation"}
                        {langBadge ? ` (${langBadge})` : ""}
                      </span>
                      {isMultiSpeaker && (
                        <span className="rounded bg-sky-100/80 px-1.5 py-0.5 text-[10px] font-medium text-sky-900">
                          Multi-speaker
                        </span>
                      )}
                      {(corrections.length > 0 ||
                        (Boolean(vt.englishTranslation) && hasDifferentTranscript)) && (
                        <span className="rounded bg-emerald-100/80 px-1.5 py-0.5 text-[10px] font-medium text-[#005c4b]">
                          Smart corrected
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-2">
                      {onTranscribeVoiceNote && (
                        <button
                          type="button"
                          disabled={isTranscribingVoice}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onTranscribeVoiceNote(m.id, true);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#008069] hover:text-[#005c4b] cursor-pointer disabled:opacity-50"
                        >
                          {isTranscribingVoice ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3 h-3" />
                          )}
                          <span>
                            {isTranscribingVoice
                              ? "Working..."
                              : needsUpgrade
                              ? "Translate & Fix"
                              : "Re-analyze"}
                          </span>
                        </button>
                      )}
                      {hasDifferentTranscript && (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setShowRawVoiceText((v) => !v);
                          }}
                          className="text-[11px] font-medium text-[#54656f] hover:text-[#111b21] cursor-pointer"
                        >
                          {showRawVoiceText ? "Hide original" : "Original text"}
                        </button>
                      )}
                    </div>
                  </div>

                  {participants.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                      <span className="font-medium text-[#54656f]">Speakers:</span>
                      {participants.map((p, idx) => (
                        <span
                          key={`${m.id}-vpart-${idx}`}
                          className={`rounded px-1.5 py-0.5 font-medium border ${
                            p.role === "CLASSIC_CONCEPTS"
                              ? "bg-emerald-50 border-emerald-200 text-[#005c4b]"
                              : p.role === "CUSTOMER"
                              ? "bg-amber-50 border-amber-200 text-amber-900"
                              : "bg-neutral-100 border-black/10 text-[#3b4a54]"
                          }`}
                        >
                          {p.speaker}
                        </span>
                      ))}
                    </div>
                  )}

                  {(summaryText || keySpecs.length > 0 || staffActions.length > 0) && (
                    <div className="rounded-md bg-white/85 border border-emerald-200/80 px-2.5 py-2 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[11px] font-semibold text-[#005c4b]">
                          Requirement Summary
                        </span>
                        {pairedNote && (
                          <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-medium text-[#005c4b]">
                            Paired context: {pairedNote}
                          </span>
                        )}
                      </div>
                      {summaryText && (
                        <p className="text-[12px] text-[#111b21] leading-snug">
                          {summaryText}
                        </p>
                      )}
                      {keySpecs.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {keySpecs.map((spec, idx) => (
                            <span
                              key={`${m.id}-vspec-${idx}`}
                              className="rounded bg-neutral-100 border border-black/10 px-1.5 py-0.5 text-[10.5px] font-medium text-[#1f2c33]"
                            >
                              {spec}
                            </span>
                          ))}
                        </div>
                      )}
                      {staffActions.length > 0 && (
                        <div className="pt-1 border-t border-emerald-200/60 space-y-0.5 text-[11px] text-[#1f2c33]">
                          <div className="font-semibold text-[#005c4b]">
                            Next steps for staff:
                          </div>
                          {staffActions.map((act, idx) => (
                            <div key={`${m.id}-vact-${idx}`} className="leading-snug">
                              {idx + 1}. {act}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {dialogueTurns.length > 0 ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[10.5px] font-medium text-[#54656f]">
                        <span>Speaker-separated conversation ({dialogueTurns.length} turns)</span>
                        {isLongDialogue && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setShowFullVoiceTranscript((v) => !v);
                            }}
                            className="text-[#008069] hover:text-[#005c4b] font-semibold cursor-pointer"
                          >
                            {showFullVoiceTranscript
                              ? "Collapse"
                              : `Show all ${dialogueTurns.length} turns`}
                          </button>
                        )}
                      </div>
                      <div className="space-y-1">
                        {visibleTurns.map((turn, idx) => (
                          <div
                            key={`${m.id}-vturn-${idx}`}
                            className="rounded bg-white/70 border border-black/8 px-2 py-1 text-[11.5px] leading-snug"
                          >
                            <span
                              className={`font-semibold mr-1.5 ${
                                turn.role === "CLASSIC_CONCEPTS"
                                  ? "text-[#005c4b]"
                                  : turn.role === "CUSTOMER"
                                  ? "text-amber-900"
                                  : "text-[#54656f]"
                              }`}
                            >
                              {turn.speaker}:
                            </span>
                            <span className="text-[#111b21]">{turn.text}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {summaryText && (
                        <div className="flex items-center justify-between gap-2 text-[10.5px] font-medium text-[#54656f]">
                          <span>Full English transcript</span>
                          {isLongWithSummary && (
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setShowFullVoiceTranscript((v) => !v);
                              }}
                              className="text-[#008069] hover:text-[#005c4b] font-semibold cursor-pointer"
                            >
                              {showFullVoiceTranscript
                                ? "Collapse"
                                : "Show full transcript"}
                            </button>
                          )}
                        </div>
                      )}
                      <p className="text-[#111b21] leading-snug">{visibleTranscript}</p>
                    </div>
                  )}

                  {corrections.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[10.5px] text-[#54656f]">
                      <span className="font-medium text-[#005c4b]">Smart fixes:</span>
                      {corrections.map((fix, idx) => (
                        <span
                          key={`${m.id}-fix-${idx}`}
                          className="rounded bg-white/80 border border-black/10 px-1.5 py-0.5 text-[#3b4a54]"
                        >
                          {fix}
                        </span>
                      ))}
                    </div>
                  )}
                  {hasDifferentTranscript && showRawVoiceText && (
                    <p className="text-[11px] text-[#54656f] pt-1 border-t border-black/8 leading-snug">
                      {vt.transcript}
                    </p>
                  )}
                </div>
              );
            }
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
                      onTranscribeVoiceNote(m.id);
                    }}
                    className="cc-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/90 hover:bg-white border border-black/10 text-[11px] font-semibold text-[#008069] cursor-pointer disabled:opacity-50"
                  >
                    {isTranscribingVoice ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <FileAudio2 className="w-3 h-3" />
                    )}
                    <span>
                      {isTranscribingVoice ? "Transcribing..." : "Transcribe Voice Note"}
                    </span>
                  </button>
                </div>
              );
            }
            return null;
          })()}

        {msgMedia &&
          (msgMedia.mediaType === "IMAGE" || msgMedia.mediaType === "DOCUMENT") &&
          (() => {
            const specs = m.metadata?.extractedSpecs as
              | {
                  productType?: string;
                  material?: string;
                  thickness?: string;
                  dimensions?: string;
                  quantity?: string;
                  finishOrColor?: string;
                  deliveryCity?: string;
                  customNotes?: string;
                  missingDetails?: string[];
                }
              | undefined;
            if (specs?.productType || specs?.dimensions || specs?.material) {
              const fields: Array<[string, string | undefined]> = [
                ["Product", specs.productType],
                ["Material", specs.material],
                ["Thickness", specs.thickness],
                ["Size", specs.dimensions],
                ["Qty", specs.quantity],
                ["Finish", specs.finishOrColor],
                ["City", specs.deliveryCity],
              ];
              return (
                <div className="my-1.5 rounded-lg bg-emerald-50/85 border border-emerald-200 px-2.5 py-2 text-[11.5px] space-y-1">
                  <div className="flex items-center justify-between gap-2 font-semibold text-[#008069]">
                    <span className="inline-flex items-center gap-1">
                      <ClipboardList className="w-3.5 h-3.5" />
                      <span>Extracted Quote Specs</span>
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-0.5 text-[#111b21]">
                    {fields
                      .filter(([, val]) => Boolean(val && val.trim()))
                      .map(([label, val]) => (
                        <div key={label}>
                          <span className="font-semibold text-[#54656f]">{label}:</span>{" "}
                          <span>{val}</span>
                        </div>
                      ))}
                    {specs.customNotes && (
                      <div className="text-[11px] text-[#3b4a54] pt-0.5">
                        {specs.customNotes}
                      </div>
                    )}
                    {specs.missingDetails && specs.missingDetails.length > 0 && (
                      <div className="text-[11px] text-amber-800 pt-0.5">
                        Ask customer: {specs.missingDetails.join(", ")}
                      </div>
                    )}
                  </div>
                </div>
              );
            }
            if (!isOutbound && onExtractMediaSpecs) {
              return (
                <div className="mb-1.5">
                  <button
                    type="button"
                    disabled={isExtractingSpecs}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onExtractMediaSpecs(m.id);
                    }}
                    className="cc-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/90 hover:bg-white border border-black/10 text-[11px] font-semibold text-[#008069] cursor-pointer disabled:opacity-50"
                  >
                    {isExtractingSpecs ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <ClipboardList className="w-3 h-3" />
                    )}
                    <span>
                      {isExtractingSpecs ? "Extracting specs..." : "Extract Specs"}
                    </span>
                  </button>
                </div>
              );
            }
            return null;
          })()}

        {locationPin ? (
          <div className="mb-1 rounded-md border border-[#008069]/30 bg-[#e8f5f0]/50 p-2.5 space-y-1.5">
            <div className="flex items-start gap-2">
              <span className="w-7 h-7 rounded-full bg-[#008069] text-white flex items-center justify-center shrink-0 mt-0.5">
                <MapPin className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-[#111b21] truncate">
                  {locationPin.name}
                </div>
                {locationPin.address && (
                  <div className="text-[11.5px] text-[#54656f] leading-snug mt-0.5">
                    {locationPin.address}
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1.5 pt-1">
              <a
                href={locationPin.mapsUrl}
                target="_blank"
                rel="noreferrer"
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md bg-white hover:bg-emerald-50 border border-[#00a884]/40 text-[#008069] text-xs font-semibold shadow-2xs transition"
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>Open in Google Maps</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(locationPin.mapsUrl);
                  onCopyToast("Copied Google Maps link.");
                }}
                title={`Copy ${locationPin.mapsUrl}`}
                aria-label="Copy Google Maps link"
                className="p-1.5 rounded-md bg-white hover:bg-neutral-50 border border-black/10 text-[#54656f] hover:text-[#111b21] cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : !isOutbound &&
          (Boolean(m.metadata?.unsupportedAttachment) ||
            /^\[(?:Unsupported Attachment|Message|Empty WhatsApp Message)\]$/i.test(
              String(m.body || "").trim()
            )) ? (
          <div className="my-0.5 rounded-md border border-amber-200 bg-amber-50/75 px-2.5 py-2 text-[12.5px] text-amber-950 space-y-0.5">
            <div className="font-semibold text-[12px]">
              {String(m.body || "").trim() === "[Message]"
                ? "WhatsApp item had no readable text"
                : String(m.body || "").replace(/^\[|\]$/g, "")}
            </div>
            <div className="text-[11.5px] text-amber-900/90 leading-snug">
              {m.metadata?.unsupportedReason
                ? String(m.metadata.unsupportedReason)
                : String(m.body || "").trim() === "[Message]"
                ? "Customer sent a reaction, poll, view-once item, or special WhatsApp element that could not be shown as text."
                : "WhatsApp did not deliver this attachment format (for example view-once media, a poll, or an edited message). Ask the customer to resend as a regular photo, PDF, or text message."}
            </div>
          </div>
        ) : msgMedia && isStandaloneMediaPlaceholder(m.body, msgMedia.mediaType) ? null : (
          <WhatsAppFormattedText
            text={isOutbound ? sanitizeLeakedAiJsonText(m.body) : m.body}
            className="text-[14px] leading-[20px] font-normal tracking-normal"
            onPhoneClick={onOpenNewChatWithPhone}
          />
        )}

        {isTranslating && !hasTranslation && (
          <div className="mt-2 pt-1.5 border-t border-black/10 flex items-center gap-2 text-[12px] font-medium text-[#008069]">
            <AiThinkingOrb
              state="connecting"
              size={20}
              theme="light"
              label="Translating to English"
            />
            <ThinkingLine
              steps={[
                "Translating to English...",
                "Saving translation for your team...",
              ]}
              size="xs"
            />
          </div>
        )}

        {hasTranslation && savedTranslation && (
          <div className="mt-2 pt-1.5 border-t border-black/10 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#008069]">
                <Languages className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {isOutbound
                    ? `English meaning (sent in ${savedTranslation.sourceLanguage})`
                    : `English translation (from ${savedTranslation.sourceLanguage})`}
                </span>
              </span>
              <button
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  setHideTranslation((v) => !v);
                }}
                className="text-[11px] font-medium text-[#54656f] hover:text-[#111b21] cursor-pointer"
              >
                {hideTranslation ? "Show" : "Hide"}
              </button>
            </div>
            {!hideTranslation && (
              <div className="rounded-lg bg-black/[0.035] px-2.5 py-1.5 text-[13px] leading-relaxed text-[#1f2c33]">
                <WhatsAppFormattedText
                  text={savedTranslation.englishText}
                  className="text-[13px] leading-relaxed"
                  onPhoneClick={onOpenNewChatWithPhone}
                />
              </div>
            )}
          </div>
        )}

        {ctaButton && (
          <div className="mt-2 pt-2 border-t border-black/10 space-y-1.5">
            {(ctaButton.orderId || ctaButton.providerName) && (
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-[#54656f]">
                {ctaButton.orderId && (
                  <span className="font-mono font-semibold text-[#111b21]">
                    Order #{ctaButton.orderId}
                  </span>
                )}
                {ctaButton.providerName && (
                  <span className="px-1.5 py-0.5 rounded bg-white/80 text-[#008069] font-medium">
                    {ctaButton.providerName}
                    {ctaButton.awbNumber ? ` • AWB ${ctaButton.awbNumber}` : ""}
                  </span>
                )}
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <a
                href={ctaButton.url}
                target="_blank"
                rel="noreferrer"
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md bg-white/95 hover:bg-white border border-[#00a884]/35 text-[#008069] text-xs font-semibold shadow-2xs transition"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{ctaButton.label}</span>
              </a>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(ctaButton.url);
                  onCopyToast(`Copied ${ctaButton.url}`);
                }}
                title={`Copy ${ctaButton.url}`}
                aria-label="Copy tracking link"
                className="p-1.5 rounded-md bg-white/90 hover:bg-white border border-black/10 text-[#54656f] hover:text-[#111b21] cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="text-[11px] font-mono text-[#54656f] truncate">
              {ctaButton.url}
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-1.5 mt-1 text-[12px] leading-[16px] font-normal tracking-[0.01em] tabular-nums text-[#667781]">
          <span>{formatTimeIst(m.createdAt)}</span>
          {isOutbound && (
            <WhatsAppMessageTicks
              status={m.deliveryStatus}
              showLabel
              size={14}
            />
          )}
        </div>
        {mobileActionsOpen && (
          <div className="sm:hidden flex flex-wrap items-center gap-1 mt-1.5 pt-1.5 border-t border-black/10">
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                setMobileActionsOpen(false);
                onStartReplyToMessage(m);
              }}
              className="cc-press inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-black/10 text-[11px] font-medium text-[#111b21]"
            >
              <CornerUpLeft className="w-3 h-3" />
              <span>Reply</span>
            </button>
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                setMobileActionsOpen(false);
                onStartNoteReplyToMessage(m);
              }}
              className="cc-press inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50 border border-amber-200 text-[11px] font-medium text-amber-900"
            >
              <StickyNote className="w-3 h-3" />
              <span>Note</span>
            </button>
            {canTranslateManual && (
              <button
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  setMobileActionsOpen(false);
                  onTranslateMessage?.(m.id);
                }}
                className="cc-press inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-medium text-[#008069]"
              >
                <Languages className="w-3 h-3" />
                <span>Translate</span>
              </button>
            )}
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                setMobileActionsOpen(false);
                void navigator.clipboard?.writeText(stripWhatsAppFormatting(m.body));
                onCopyToast("Message text copied.");
              }}
              className="cc-press inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-black/10 text-[11px] font-medium text-[#54656f]"
            >
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </button>
          </div>
        )}
        {isOutbound &&
          m.deliveryStatus === "FAILED" &&
          (() => {
            const rawErrMsg = m.metadata?.errorMessage
              ? String(m.metadata.errorMessage)
              : "Message could not be delivered.";
            const explained = explainMetaWhatsAppError(
              m.metadata?.errorCode as string | number | undefined,
              rawErrMsg,
              m.metadata?.errorDetails ? String(m.metadata.errorDetails) : null
            );
            const isWindowClosedErr =
              String(explained.code || "") === "131047" ||
              /24-hour|window/i.test(`${rawErrMsg} ${explained.summary}`);
            const canResendAsDoc =
              Boolean(msgMedia) &&
              msgMedia?.mediaType !== "DOCUMENT" &&
              (String(explained.code || "") === "131053" ||
                msgMedia?.mediaType === "AUDIO" ||
                msgMedia?.mediaType === "VIDEO" ||
                msgMedia?.mediaType === "IMAGE");

            return (
              <div className="mt-1.5 rounded-md bg-red-50/90 border border-red-200 px-2.5 py-2 text-[11px] text-red-900 leading-snug break-words text-left space-y-1.5">
                <div>
                  <div className="font-semibold">
                    {explained.summary}
                    {explained.code ? (
                      <span className="ml-1 font-normal text-red-700">
                        (Code {explained.code})
                      </span>
                    ) : null}
                  </div>
                  {explained.suggestion && (
                    <div className="text-[11px] text-red-800 mt-0.5">
                      Next step: {explained.suggestion}
                    </div>
                  )}
                </div>
                {(onRetryFailedMessage || (isWindowClosedErr && onOpenTemplateDialog)) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {isWindowClosedErr && onOpenTemplateDialog ? (
                      <button
                        type="button"
                        onClick={onOpenTemplateDialog}
                        className="px-2 py-1 rounded bg-[#008069] hover:bg-[#006b57] text-white text-[11px] font-semibold cursor-pointer"
                      >
                        Send Template Instead
                      </button>
                    ) : (
                      onRetryFailedMessage && (
                        <button
                          type="button"
                          onClick={() => onRetryFailedMessage(m.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-700 hover:bg-rose-800 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>Retry Send</span>
                        </button>
                      )
                    )}
                    {canResendAsDoc && onRetryFailedMessage && !isWindowClosedErr && (
                      <button
                        type="button"
                        onClick={() =>
                          onRetryFailedMessage(m.id, { asDocument: true })
                        }
                        className="px-2 py-1 rounded bg-white hover:bg-rose-50 border border-rose-300 text-rose-800 text-[11px] font-semibold cursor-pointer"
                      >
                        Resend as Document
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
      </div>
    </div>
  );
});
