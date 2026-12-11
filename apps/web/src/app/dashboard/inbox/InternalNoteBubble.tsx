"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Languages,
  Lock,
  MapPin,
  Paperclip,
} from "lucide-react";
import {
  AiThinkingOrb,
  StreamText,
  ThinkingLine,
  WhatsAppFormattedText,
  formatTimeIst,
  sanitizeLeakedAiJsonText,
  stripWhatsAppFormatting,
} from "@cc/ui";
import { MessageMediaRenderer } from "@/components/media-tools/MessageMediaCard";
import type {
  NormalizedMessageMedia,
  StagedComposerAttachment,
} from "@/components/media-tools/types";
import type {
  ChatMessage,
  CustomerSharedMediaRecord,
  QuotedMessageRef,
  StaffOption,
  TeamMemberPhotoEntry,
} from "@/lib/inbox-server-data";
import {
  detectClientNonEnglishHint,
  emphasizeMentions,
  extractNoteAttachments,
  extractQuotedReply,
  normalizeTranslationTextKey,
  resolveStaffPhotoForSender,
  stripRedundantPanelAttachmentLine,
  type MessageAiTranslationData,
} from "./inbox-helpers";
import { InternalNoteAcrioActions } from "./InternalNoteAcrioActions";
import { InternalNoteMistakeGuard } from "./InternalNoteMistakeGuard";
import { QuotedReplyCard } from "./QuotedReplyCard";
import { StaffAvatar } from "./StaffAvatar";

export const InternalNoteBubble = React.memo(function InternalNoteBubble({
  message: m,
  allMessages,
  messagesById,
  sharedMediaVault,
  staffList,
  teamPhotos,
  isHighlighted,
  isAssignedToCurrentUser,
  acrioActionBusyId,
  aiTranslation,
  attachmentTranslations,
  isTranslating,
  onTranslateMessage,
  onJumpToQuotedMessage,
  onOpenMediaPreview,
  onOpenNewChatWithPhone,
  onCopyToast,
  onSendNoteInChat,
  onMoveNoteToReplyBox,
  onStageAttachmentsToReply,
  onInsertTextToReply,
  onConfirmAcrioAction,
  onUploadCompanyDocForNote,
  onUseSuggestedReply,
  windowOpen,
  onOpenTemplateDialog,
}: {
  message: ChatMessage;
  allMessages?: ChatMessage[];
  messagesById?: ReadonlyMap<string, ChatMessage>;
  sharedMediaVault?: CustomerSharedMediaRecord[];
  staffList: StaffOption[];
  teamPhotos?: TeamMemberPhotoEntry[];
  isHighlighted: boolean;
  isAssignedToCurrentUser: boolean;
  acrioActionBusyId: string | null;
  aiTranslation?: MessageAiTranslationData | null;
  attachmentTranslations?: Record<string, MessageAiTranslationData> | null;
  isTranslating?: boolean;
  onTranslateMessage?: (msgId: string) => void;
  onJumpToQuotedMessage: (quoted: QuotedMessageRef) => void;
  onOpenMediaPreview: (media: NormalizedMessageMedia) => void;
  onOpenNewChatWithPhone: (phone: string, rawDisplay: string) => void;
  onCopyToast: (msg: string) => void;
  onSendNoteInChat: (
    noteId: string,
    customText?: string,
    dismissOnly?: boolean
  ) => void;
  onMoveNoteToReplyBox: (text: string, quoted?: QuotedMessageRef | null) => void;
  onStageAttachmentsToReply?: (atts: StagedComposerAttachment[]) => void;
  onInsertTextToReply?: (text: string) => void;
  onConfirmAcrioAction: (
    noteId: string,
    decision: "CONFIRM" | "CANCEL",
    selectedOptionId?: string
  ) => void;
  onUploadCompanyDocForNote: (
    noteId: string,
    missingDoc: { slug?: string; title?: string; keywords?: string },
    file: File
  ) => void;
  onUseSuggestedReply: (reply: string) => void;
  windowOpen?: boolean;
  onOpenTemplateDialog?: () => void;
}) {
  const [copiedNote, setCopiedNote] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hideBodyTranslation, setHideBodyTranslation] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);
  const [hiddenCaptionKeys, setHiddenCaptionKeys] = useState<Record<string, boolean>>({});
  const isAcrioNote = m.senderName === "ACRIO";
  const authorPhotoUrl = !isAcrioNote
    ? resolveStaffPhotoForSender(m.senderName, staffList, teamPhotos)
    : null;
  const [shouldStreamBody] = useState<boolean>(() => {
    if (!isAcrioNote || !m.body.trim()) return false;
    const createdMs = new Date(m.createdAt).getTime();
    return Number.isFinite(createdMs) && Date.now() - createdMs < 12000;
  });
  const [bodyStreamDone, setBodyStreamDone] = useState<boolean>(() => !shouldStreamBody);
  const quotedReply = extractQuotedReply(m, allMessages, messagesById);
  const noteAttachments = extractNoteAttachments(m, sharedMediaVault, allMessages);
  const attachableFiles = noteAttachments.filter(
    (att): att is Extract<typeof att, { kind: "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" }> =>
      att.kind !== "LOCATION"
  );
  const isBusy = acrioActionBusyId === m.id;
  const rawDisplayBody = isAcrioNote
    ? sanitizeLeakedAiJsonText(m.body)
    : noteAttachments.length > 0
    ? stripRedundantPanelAttachmentLine(m.body)
    : m.body;

  const savedBodyTranslation =
    aiTranslation ||
    ((m.metadata?.aiTranslation as MessageAiTranslationData | undefined) ?? null);
  const mergedAttachmentTranslations: Record<string, MessageAiTranslationData> = {
    ...((m.metadata?.attachmentTranslations as
      | Record<string, MessageAiTranslationData>
      | undefined) || {}),
    ...(attachmentTranslations || {}),
  };

  const hasUntranslatedNoteContent =
    !isAcrioNote &&
    Boolean(onTranslateMessage) &&
    !isTranslating &&
    ((rawDisplayBody.trim().length >= 3 &&
      !savedBodyTranslation?.englishText &&
      noteAttachments.every((a) => !a.caption)) ||
      (Boolean(detectClientNonEnglishHint(rawDisplayBody)) &&
        !savedBodyTranslation?.englishText) ||
      noteAttachments.some(
        (a) =>
          Boolean(a.caption?.trim()) &&
          !mergedAttachmentTranslations[normalizeTranslationTextKey(a.caption || "")]
            ?.englishText
      ));

  async function handleCopyNote() {
    const clean = stripWhatsAppFormatting(rawDisplayBody).trim();
    if (!clean) return;
    try {
      await navigator.clipboard?.writeText(clean);
      setCopiedNote(true);
      onCopyToast("Note copied.");
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedNote(false), 1600);
    } catch {
      onCopyToast("Could not copy note text.");
    }
  }

  return (
    <div id={`chat-msg-${m.id}`} className="flex justify-center my-1">
      <div
        className={`w-full max-w-[94%] sm:max-w-[82%] lg:max-w-[70%] rounded-xl px-3.5 sm:px-4 py-2.5 shadow-2xs transition-colors duration-200 min-w-0 [overflow-wrap:anywhere] ${
          isAcrioNote
            ? "bg-white/95 border border-[#008069]/35 text-[#111b21]"
            : "bg-[#fef7d6] border border-[#f0d878] text-[#5c4300]"
        } ${isHighlighted ? "ring-2 ring-[#008069]" : ""}`}
      >
        <div className="flex items-center justify-between gap-2 text-[11.5px] font-semibold mb-1.5 min-w-0">
          <span className="inline-flex items-center gap-1.5 min-w-0">
            {isAcrioNote ? (
              <AiThinkingOrb
                state={isBusy ? "working" : "breathing"}
                size={20}
                theme="light"
                paused={!isBusy}
                label="ACRIO private answer"
              />
            ) : (
              <>
                <StaffAvatar
                  name={m.senderName}
                  photoUrl={authorPhotoUrl}
                  size="xs"
                />
                <Lock className="w-3.5 h-3.5 shrink-0 text-amber-700" />
              </>
            )}
            <span
              className={`truncate ${
                isAcrioNote ? "text-[#008069]" : "text-amber-900"
              }`}
            >
              {isAcrioNote
                ? "ACRIO • Private answer for your team"
                : `Internal Team Note • ${m.senderName}`}
            </span>
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {hasUntranslatedNoteContent && (
              <button
                type="button"
                onClick={() => onTranslateMessage?.(m.id)}
                title="Translate note text to English"
                aria-label="Translate note text to English"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/80 hover:bg-white border border-amber-300/80 text-[11px] font-semibold text-[#008069] cursor-pointer transition"
              >
                <Languages className="w-3 h-3" />
                <span>Translate</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleCopyNote()}
              title="Copy note text"
              aria-label="Copy note text"
              className={`p-1 rounded transition cursor-pointer ${
                isAcrioNote
                  ? "hover:bg-neutral-100 text-[#667781] hover:text-[#111b21]"
                  : "hover:bg-amber-200/70 text-amber-800/80 hover:text-amber-950"
              }`}
            >
              {copiedNote ? (
                <Check className="w-3 h-3 text-[#008069]" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
            <span
              className={`font-normal text-[11px] tabular-nums ${
                isAcrioNote ? "text-[#667781]" : "text-amber-800/80"
              }`}
            >
              {formatTimeIst(m.createdAt)}
            </span>
          </div>
        </div>

        {quotedReply && (
          <QuotedReplyCard
            quoted={quotedReply}
            variant="note"
            onJump={() => onJumpToQuotedMessage(quotedReply)}
          />
        )}

        {rawDisplayBody.trim().length > 0 &&
          (shouldStreamBody && !bodyStreamDone ? (
            <StreamText
              text={rawDisplayBody}
              wordDelayMs={22}
              wordsPerStep={3}
              onComplete={() => setBodyStreamDone(true)}
              className="block text-[13px] leading-relaxed whitespace-pre-wrap text-[#111b21]"
            />
          ) : (
            <WhatsAppFormattedText
              text={emphasizeMentions(rawDisplayBody, staffList)}
              className="text-[13px] leading-relaxed"
              onPhoneClick={onOpenNewChatWithPhone}
            />
          ))}

        {isTranslating &&
          !savedBodyTranslation?.englishText &&
          Boolean(detectClientNonEnglishHint(rawDisplayBody)) && (
            <div className="mt-2 pt-1.5 border-t border-amber-300/60 flex items-center gap-2 text-[11.5px] font-medium text-[#008069]">
              <AiThinkingOrb
                state="connecting"
                size={20}
                theme="light"
                label="Translating note to English"
              />
              <ThinkingLine
                steps={[
                  "Translating note to English...",
                  "Saving translation for your team...",
                ]}
                size="xs"
              />
            </div>
          )}

        {savedBodyTranslation?.englishText && (
          <div className="mt-2 pt-1.5 border-t border-amber-300/60 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#008069]">
                <Languages className="w-3.5 h-3.5 shrink-0" />
                <span>
                  English translation (from {savedBodyTranslation.sourceLanguage})
                </span>
              </span>
              <button
                type="button"
                onClick={() => setHideBodyTranslation((v) => !v)}
                className="text-[11px] font-medium text-amber-900/80 hover:text-amber-950 cursor-pointer"
              >
                {hideBodyTranslation ? "Show" : "Hide"}
              </button>
            </div>
            {!hideBodyTranslation && (
              <div className="rounded-lg bg-white/85 border border-amber-200 px-2.5 py-1.5 text-[12.5px] leading-relaxed text-[#1f2c33]">
                <WhatsAppFormattedText
                  text={savedBodyTranslation.englishText}
                  className="text-[12.5px] leading-relaxed"
                  onPhoneClick={onOpenNewChatWithPhone}
                />
              </div>
            )}
          </div>
        )}

        {noteAttachments.length > 0 && (
          <div
            className={`mt-2.5 rounded-lg border p-2.5 space-y-2.5 ${
              isAcrioNote
                ? "bg-[#f7f8fa] border-neutral-200"
                : "bg-white/75 border-amber-300/80"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-semibold ${
                  isAcrioNote ? "text-[#111b21]" : "text-amber-950"
                }`}
              >
                <Paperclip className="w-3.5 h-3.5 text-[#008069] shrink-0" />
                <span>
                  {noteAttachments.length === 1
                    ? "Attached File"
                    : `Attachments (${noteAttachments.length})`}
                </span>
              </span>
              {attachableFiles.length > 1 && onStageAttachmentsToReply && (
                <button
                  type="button"
                  onClick={() =>
                    onStageAttachmentsToReply(attachableFiles.map((a) => a.staged))
                  }
                  className="cc-press px-2 py-1 rounded-md bg-[#008069] hover:bg-[#006b57] text-white text-[11px] font-semibold cursor-pointer"
                >
                  Attach All to Reply ({attachableFiles.length})
                </button>
              )}
            </div>

            <div className="space-y-2">
              {noteAttachments.map((att) =>
                att.kind === "LOCATION" ? (
                  <div
                    key={att.id}
                    className="rounded-lg bg-white border border-black/10 p-2.5 flex flex-wrap items-start justify-between gap-2 text-xs"
                  >
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <div className="w-8 h-8 rounded-md bg-emerald-50 border border-emerald-200 text-[#008069] flex items-center justify-center shrink-0">
                        <MapPin className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-[#111b21] truncate">
                          {att.title}
                        </div>
                        {att.address && (
                          <div className="text-[11px] text-[#54656f] leading-snug line-clamp-2">
                            {att.address}
                          </div>
                        )}
                        {att.caption && (() => {
                          const capKey = normalizeTranslationTextKey(att.caption);
                          const capTr = mergedAttachmentTranslations[capKey];
                          const isHidden = Boolean(hiddenCaptionKeys[capKey]);
                          const showCapLoader =
                            Boolean(isTranslating) &&
                            !capTr?.englishText &&
                            Boolean(detectClientNonEnglishHint(att.caption));
                          return (
                            <div className="mt-1 space-y-1">
                              <div className="text-[11px] text-[#3b4a54]">
                                {att.caption}
                              </div>
                              {showCapLoader && (
                                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#008069]">
                                  <AiThinkingOrb
                                    state="connecting"
                                    size={20}
                                    theme="light"
                                    label="Translating location note to English"
                                  />
                                  <ThinkingLine
                                    steps={[
                                      "Translating to English...",
                                      "Saving translation...",
                                    ]}
                                    size="xs"
                                  />
                                </div>
                              )}
                              {capTr?.englishText && (
                                <div className="rounded-md bg-emerald-50/75 border border-emerald-200/80 px-2 py-1 space-y-0.5">
                                  <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#008069]">
                                    <span className="inline-flex items-center gap-1">
                                      <Languages className="w-3 h-3" />
                                      <span>English translation ({capTr.sourceLanguage})</span>
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setHiddenCaptionKeys((prev) => ({
                                          ...prev,
                                          [capKey]: !prev[capKey],
                                        }))
                                      }
                                      className="font-medium text-[#54656f] hover:text-[#111b21] cursor-pointer"
                                    >
                                      {isHidden ? "Show" : "Hide"}
                                    </button>
                                  </div>
                                  {!isHidden && (
                                    <p className="text-[11.5px] leading-snug text-[#1f2c33]">
                                      {capTr.englishText}
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
                      {att.mapsUrl && (
                        <a
                          href={att.mapsUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="cc-press inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-[#008069] text-[11px] font-semibold"
                        >
                          <span>Maps</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      {att.mapsUrl && onInsertTextToReply && (
                        <button
                          type="button"
                          onClick={() =>
                            onInsertTextToReply(
                              att.address
                                ? `${att.title}\n${att.address}\n${att.mapsUrl}`
                                : att.mapsUrl
                            )
                          }
                          className="cc-press px-2 py-1 rounded-md bg-white hover:bg-neutral-50 border border-neutral-300 text-[#111b21] text-[11px] font-medium cursor-pointer"
                        >
                          Insert in Reply
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div key={att.id} className="space-y-1">
                    <MessageMediaRenderer
                      media={att.media}
                      onOpenPreview={onOpenMediaPreview}
                    />
                    {att.caption && (() => {
                      const capKey = normalizeTranslationTextKey(att.caption);
                      const capTr = mergedAttachmentTranslations[capKey];
                      const isHidden = Boolean(hiddenCaptionKeys[capKey]);
                      const showCapLoader =
                        Boolean(isTranslating) &&
                        !capTr?.englishText &&
                        Boolean(detectClientNonEnglishHint(att.caption));
                      return (
                        <div className="space-y-1.5 px-0.5">
                          <div className="text-[12px] leading-relaxed text-[#3b4a54]">
                            {att.caption}
                          </div>
                          {showCapLoader && (
                            <div className="flex items-center gap-2 text-[11.5px] font-medium text-[#008069]">
                              <AiThinkingOrb
                                state="connecting"
                                size={20}
                                theme="light"
                                label="Translating attachment caption to English"
                              />
                              <ThinkingLine
                                steps={[
                                  "Translating to English...",
                                  "Saving translation...",
                                ]}
                                size="xs"
                              />
                            </div>
                          )}
                          {capTr?.englishText && (
                            <div className="rounded-lg bg-emerald-50/75 border border-emerald-200/80 px-2.5 py-1.5 space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#008069]">
                                  <Languages className="w-3.5 h-3.5 shrink-0" />
                                  <span>
                                    English translation (from {capTr.sourceLanguage})
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setHiddenCaptionKeys((prev) => ({
                                      ...prev,
                                      [capKey]: !prev[capKey],
                                    }))
                                  }
                                  className="text-[11px] font-medium text-[#54656f] hover:text-[#111b21] cursor-pointer"
                                >
                                  {isHidden ? "Show" : "Hide"}
                                </button>
                              </div>
                              {!isHidden && (
                                <WhatsAppFormattedText
                                  text={capTr.englishText}
                                  className="text-[12.5px] leading-relaxed text-[#1f2c33]"
                                  onPhoneClick={onOpenNewChatWithPhone}
                                />
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    {onStageAttachmentsToReply && (
                      <div className="flex items-center gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => onStageAttachmentsToReply([att.staged])}
                          className="cc-press inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white hover:bg-[#e7fce3] border border-[#008069]/35 text-[#008069] text-[11px] font-semibold cursor-pointer"
                        >
                          <Paperclip className="w-3 h-3" />
                          <span>Use in Reply</span>
                        </button>
                      </div>
                    )}
                  </div>
                )
              )}
            </div>
          </div>
        )}

        {isAcrioNote ? (
          <InternalNoteAcrioActions
            message={m}
            quotedReply={quotedReply}
            isBusy={isBusy}
            isAssignedToCurrentUser={isAssignedToCurrentUser}
            onMoveNoteToReplyBox={onMoveNoteToReplyBox}
            onConfirmAcrioAction={onConfirmAcrioAction}
            onUploadCompanyDocForNote={onUploadCompanyDocForNote}
            onCopyToast={onCopyToast}
            onUseSuggestedReply={onUseSuggestedReply}
            windowOpen={windowOpen}
            onOpenTemplateDialog={onOpenTemplateDialog}
          />
        ) : (
          <InternalNoteMistakeGuard
            message={m}
            staffList={staffList}
            quotedReply={quotedReply}
            isBusy={isBusy}
            onSendNoteInChat={onSendNoteInChat}
            onMoveNoteToReplyBox={onMoveNoteToReplyBox}
          />
        )}
      </div>
    </div>
  );
});
