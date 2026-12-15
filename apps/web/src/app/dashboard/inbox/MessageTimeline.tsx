"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, Check, History, Loader2, Lock } from "lucide-react";
import {
  AiThinkingOrb,
  CLASSIC_CONCEPTS_CHAT_WALLPAPER_STYLE,
  StreamText,
  ThinkingLine,
  formatChatDateDividerIst,
  getIstDateKey,
} from "@cc/ui";
import type {
  NormalizedMessageMedia,
  StagedComposerAttachment,
} from "@/components/media-tools/types";
import type { TemplateSendPayload } from "@/components/TemplateSendDialog";
import type {
  ApprovedTemplateOption,
  ChatMessage,
  CustomerSharedMediaRecord,
  QuotedMessageRef,
  StaffOption,
  TeamMemberPhotoEntry,
} from "@/lib/inbox-server-data";
import type { TemplateCustomerContext } from "@/lib/template-variables";
import { AssignmentEventCard } from "./AssignmentEventCard";
import { ChatMessageBubble } from "./ChatMessageBubble";
import { ChatPresenceBubble } from "./ChatPresenceBubble";
import { EmptyChatStarterTemplates } from "./EmptyChatStarterTemplates";
import type { HeaderPresenceViewer } from "./InboxChatHeader";
import {
  groupReactionsForMessages,
  type MessageAiTranslationData,
} from "./inbox-helpers";
import { InternalNoteBubble } from "./InternalNoteBubble";

type TimelineRow =
  | { key: string; kind: "top_notice" }
  | { key: string; kind: "empty_chat_templates" }
  | { key: string; kind: "load_older" }
  | { key: string; kind: "date_separator"; dateKey: string; label: string }
  | { key: string; kind: "unread_divider"; count: number }
  | { key: string; kind: "message"; message: ChatMessage }
  | {
      key: string;
      kind: "pending_acrio_note";
      mode: "NOTE_REPLY" | "SUMMARY";
      prompt?: string;
    }
  | { key: string; kind: "resolved_footer" }
  | { key: string; kind: "live_presence_bubble" };

export const MessageTimeline = React.memo(function MessageTimeline({
  conversationId,
  messages,
  conversationStatus,
  resolvedByName,
  resolutionSummary,
  hasOlderMessages,
  loadingOlderMessages,
  onLoadOlderMessages,
  nowMs,
  windowOpen,
  staffList,
  teamPhotos,
  isAssignedToCurrentUser,
  highlightedMsgId,
  acrioActionBusyId,
  pendingAcrioCard,
  otherViewers = [],
  onStartReplyToMessage,
  onStartNoteReplyToMessage,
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
  onReopen,
  templates,
  customerContext,
  sharedMediaVault,
  onSendReadyTemplate,
  onOpenTemplateDialog,
  onRetryFailedMessage,
  translationsByMsgId,
  attachmentTranslationsByMsgId,
  translatingMsgIds,
  onTranslateMessage,
  transcribingVoiceMsgIds,
  onTranscribeVoiceNote,
  extractingSpecMsgIds,
  onExtractMediaSpecs,
  onCorrectAcrioMessage,
  unreadCountOnOpen = 0,
  scrollTargetRef,
}: {
  conversationId: string;
  messages: ChatMessage[];
  conversationStatus: string;
  resolvedByName: string | null;
  resolutionSummary: string | null;
  hasOlderMessages: boolean;
  loadingOlderMessages: boolean;
  onLoadOlderMessages: () => void;
  nowMs: number;
  windowOpen?: boolean;
  staffList: StaffOption[];
  teamPhotos?: TeamMemberPhotoEntry[];
  isAssignedToCurrentUser: boolean;
  highlightedMsgId: string | null;
  acrioActionBusyId: string | null;
  pendingAcrioCard?: { mode: "NOTE_REPLY" | "SUMMARY"; prompt?: string } | null;
  otherViewers?: HeaderPresenceViewer[];
  onStartReplyToMessage: (m: ChatMessage) => void;
  onStartNoteReplyToMessage: (m: ChatMessage) => void;
  onJumpToQuotedMessage: (quoted: QuotedMessageRef) => void;
  onOpenMediaPreview: (media: NormalizedMessageMedia) => void;
  onOpenNewChatWithPhone: (phone: string, rawDisplay: string) => void;
  onCopyToast: (msg: string) => void;
  onSendNoteInChat: (noteId: string, customText?: string, dismissOnly?: boolean) => void;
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
  onReopen: () => void;
  templates: ApprovedTemplateOption[];
  customerContext: TemplateCustomerContext;
  sharedMediaVault?: CustomerSharedMediaRecord[];
  onSendReadyTemplate: (payload: TemplateSendPayload) => Promise<{ ok: boolean; error?: string }>;
  onOpenTemplateDialog: () => void;
  onRetryFailedMessage?: (messageId: string, opts?: { asDocument?: boolean }) => void;
  translationsByMsgId?: Record<string, MessageAiTranslationData>;
  attachmentTranslationsByMsgId?: Record<string, Record<string, MessageAiTranslationData>>;
  translatingMsgIds?: ReadonlySet<string>;
  onTranslateMessage?: (msgId: string) => void;
  transcribingVoiceMsgIds?: ReadonlySet<string>;
  onTranscribeVoiceNote?: (msgId: string, forceRetranscribe?: boolean) => void;
  extractingSpecMsgIds?: ReadonlySet<string>;
  onExtractMediaSpecs?: (msgId: string) => void;
  onCorrectAcrioMessage?: (m: ChatMessage) => void;
  unreadCountOnOpen?: number;
  scrollTargetRef?: React.MutableRefObject<((msgId: string) => void) | null>;
}) {
  const parentRef = useRef<HTMLDivElement | null>(null);
  const innerContentRef = useRef<HTMLDivElement | null>(null);
  const lastConvIdRef = useRef<string | null>(null);
  const lastNonEmptyConvIdRef = useRef<string | null>(null);
  const prevLenRef = useRef<number>(0);
  const prevFirstIdRef = useRef<string | null>(null);
  const prevViewersCountRef = useRef<number>(0);
  const isNearBottomRef = useRef<boolean>(true);
  const pinToBottomRef = useRef<boolean>(true);
  const pinSettleUntilRef = useRef<number>(0);
  const userScrolledUpRef = useRef<boolean>(false);
  const [showJumpBottom, setShowJumpBottom] = useState(false);

  const todayKey = getIstDateKey(nowMs);
  const todayRefMs = useMemo(
    () => (todayKey ? new Date(`${todayKey}T12:00:00+05:30`).getTime() : undefined),
    [todayKey]
  );

  const hasWhatsAppMessages = useMemo(
    () =>
      messages.some(
        (m) => m.direction === "INBOUND" || m.direction === "OUTBOUND"
      ),
    [messages]
  );

  const messagesById = useMemo(() => {
    const map = new Map<string, ChatMessage>();
    for (const msg of messages) {
      map.set(msg.id, msg);
      if (msg.waMessageId) {
        map.set(msg.waMessageId, msg);
      }
    }
    return map;
  }, [messages]);

  const { reactionsByMessageId, absorbedReactionIds } = useMemo(
    () => groupReactionsForMessages(messages),
    [messages]
  );

  const rows = useMemo<TimelineRow[]>(() => {
    const out: TimelineRow[] = [{ key: "top_notice", kind: "top_notice" }];
    if (!hasWhatsAppMessages && !hasOlderMessages) {
      out.push({ key: "empty_chat_templates", kind: "empty_chat_templates" });
    }
    if (hasOlderMessages) {
      out.push({ key: "load_older", kind: "load_older" });
    }
    let firstUnreadMsgId: string | null = null;
    if (unreadCountOnOpen > 0) {
      const inboundIds = messages
        .filter(
          (m) =>
            !absorbedReactionIds.has(m.id) &&
            m.direction === "INBOUND" &&
            m.messageType !== "INTERNAL_NOTE" &&
            m.messageType !== "ASSIGNMENT_EVENT"
        )
        .map((m) => m.id);
      if (inboundIds.length > 0) {
        const startIdx = Math.max(0, inboundIds.length - unreadCountOnOpen);
        firstUnreadMsgId = inboundIds[startIdx] || null;
      }
    }

    let lastDayKey = "";
    for (const m of messages) {
      if (absorbedReactionIds.has(m.id)) continue;
      const dayKey = getIstDateKey(m.createdAt);
      if (dayKey && dayKey !== lastDayKey) {
        lastDayKey = dayKey;
        const label = formatChatDateDividerIst(m.createdAt, todayRefMs);
        if (label) {
          out.push({
            key: `date_sep_${dayKey}`,
            kind: "date_separator",
            dateKey: dayKey,
            label,
          });
        }
      }
      if (firstUnreadMsgId && m.id === firstUnreadMsgId) {
        out.push({
          key: `unread_divider_${firstUnreadMsgId}`,
          kind: "unread_divider",
          count: unreadCountOnOpen,
        });
      }
      out.push({ key: m.id, kind: "message", message: m });
    }
    if (pendingAcrioCard) {
      out.push({
        key: `pending_acrio_note_${pendingAcrioCard.mode}`,
        kind: "pending_acrio_note",
        mode: pendingAcrioCard.mode,
        prompt: pendingAcrioCard.prompt,
      });
    }
    if (conversationStatus === "RESOLVED") {
      out.push({ key: "resolved_footer", kind: "resolved_footer" });
    }
    if (otherViewers.length > 0) {
      out.push({ key: "live_presence_bubble", kind: "live_presence_bubble" });
    }
    return out;
  }, [
    absorbedReactionIds,
    conversationStatus,
    hasOlderMessages,
    hasWhatsAppMessages,
    messages,
    otherViewers.length,
    pendingAcrioCard,
    todayRefMs,
    unreadCountOnOpen,
  ]);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (idx) => {
      const row = rows[idx];
      if (!row) return 88;
      if (row.kind === "top_notice" || row.kind === "load_older") return 56;
      if (row.kind === "empty_chat_templates") return 340;
      if (row.kind === "date_separator") return 42;
      if (row.kind === "unread_divider") return 36;
      if (row.kind === "pending_acrio_note") return 148;
      if (row.kind === "resolved_footer") return 80;
      if (row.kind === "live_presence_bubble") return 76;
      if (row.message.messageType === "ASSIGNMENT_EVENT") return 110;
      return reactionsByMessageId.has(row.message.id) ? 114 : 96;
    },
    overscan: 8,
    getItemKey: (idx) => rows[idx]?.key ?? idx,
  });

  if (scrollTargetRef) {
    scrollTargetRef.current = (targetId: string) => {
      const rowIdx = rows.findIndex(
        (r) => r.kind === "message" && r.message.id === targetId
      );
      if (rowIdx >= 0) {
        rowVirtualizer.scrollToIndex(rowIdx, { align: "center", behavior: "smooth" });
      }
    };
  }

  const scrollRafRef = useRef<number | null>(null);
  const rowsLengthRef = useRef<number>(rows.length);
  rowsLengthRef.current = rows.length;

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const innerEl = innerContentRef.current;
    const scrollEl = parentRef.current;
    if (!innerEl || !scrollEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (!pinToBottomRef.current && Date.now() > pinSettleUntilRef.current) return;
      if (userScrolledUpRef.current) return;
      scrollEl.scrollTop = scrollEl.scrollHeight;
      isNearBottomRef.current = true;
      setShowJumpBottom((prev) => (prev ? false : prev));
    });
    ro.observe(innerEl);
    ro.observe(scrollEl);
    return () => ro.disconnect();
  }, []);

  const markUserUpwardIntent = () => {
    userScrolledUpRef.current = true;
    pinToBottomRef.current = false;
    pinSettleUntilRef.current = 0;
  };

  const handleScroll = () => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = parentRef.current;
      if (!el) return;
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distanceFromBottom < 180) {
        isNearBottomRef.current = true;
        userScrolledUpRef.current = false;
        setShowJumpBottom((prev) => (prev ? false : prev));
        return;
      }
      if (userScrolledUpRef.current || Date.now() > pinSettleUntilRef.current) {
        isNearBottomRef.current = false;
        pinToBottomRef.current = false;
        setShowJumpBottom((prev) => (prev || distanceFromBottom <= 260 ? prev : true));
      } else if (pinToBottomRef.current) {
        // Virtualized row measurement grew container during initial settle; re-snap cleanly to bottom.
        el.scrollTop = el.scrollHeight;
      }
    });
  };

  useEffect(() => {
    if (rows.length === 0) return;
    const isConvChanged = lastConvIdRef.current !== conversationId;
    const isFirstMessagesLoadedForConv =
      messages.length > 0 && lastNonEmptyConvIdRef.current !== conversationId;
    const isSwitching = isConvChanged || isFirstMessagesLoadedForConv;

    const firstMsgId = messages[0]?.id || null;
    const prevFirstId = prevFirstIdRef.current;
    const prevLen = prevLenRef.current;
    const deltaCount = messages.length - prevLen;
    const prevViewersCount = prevViewersCountRef.current;

    lastConvIdRef.current = conversationId;
    if (messages.length > 0) {
      lastNonEmptyConvIdRef.current = conversationId;
    }
    prevLenRef.current = messages.length;
    prevFirstIdRef.current = firstMsgId;
    prevViewersCountRef.current = otherViewers.length;

    const snapToBottom = (smooth = false) => {
      const el = parentRef.current;
      const targetIdx = Math.max(0, rowsLengthRef.current - 1);
      rowVirtualizer.scrollToIndex(targetIdx, {
        align: "end",
        behavior: smooth ? "smooth" : "auto",
      });
      if (el && !smooth) {
        el.scrollTop = el.scrollHeight;
      }
    };

    if (isSwitching) {
      pinToBottomRef.current = true;
      userScrolledUpRef.current = false;
      isNearBottomRef.current = true;
      pinSettleUntilRef.current = Date.now() + 1600;
      setShowJumpBottom(false);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        snapToBottom(false);
        raf2 = requestAnimationFrame(() => {
          if (!userScrolledUpRef.current) {
            snapToBottom(false);
          }
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    }

    if (deltaCount > 0 && prevFirstId && firstMsgId && firstMsgId !== prevFirstId) {
      pinToBottomRef.current = false;
      pinSettleUntilRef.current = 0;
      const anchorIdx = rows.findIndex(
        (r) => r.kind === "message" && r.message.id === prevFirstId
      );
      if (anchorIdx >= 0) {
        requestAnimationFrame(() => {
          rowVirtualizer.scrollToIndex(anchorIdx, { align: "start" });
        });
      }
      return;
    }

    if (
      (deltaCount > 0 ||
        Boolean(pendingAcrioCard) ||
        otherViewers.length > prevViewersCount) &&
      (isNearBottomRef.current || pinToBottomRef.current) &&
      !userScrolledUpRef.current
    ) {
      pinToBottomRef.current = true;
      pinSettleUntilRef.current = Date.now() + 800;
      requestAnimationFrame(() => {
        snapToBottom(deltaCount <= 2);
      });
    }
  }, [conversationId, messages, otherViewers.length, pendingAcrioCard, rowVirtualizer, rows]);

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={parentRef}
        onScroll={handleScroll}
        onWheel={(e) => {
          if (e.deltaY < -2) {
            markUserUpwardIntent();
          }
        }}
        onTouchMove={() => {
          const el = parentRef.current;
          if (el && el.scrollHeight - el.scrollTop - el.clientHeight > 40) {
            userScrolledUpRef.current = true;
          }
        }}
        style={CLASSIC_CONCEPTS_CHAT_WALLPAPER_STYLE}
        className="flex-1 overflow-y-auto overflow-x-hidden scroll-contain px-3 sm:px-6 lg:px-8 py-3.5 sm:py-4 min-h-0"
      >
      <div
        ref={innerContentRef}
        style={{
          height: `${rowVirtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {rowVirtualizer.getVirtualItems().map((virtualRow) => {
          const row = rows[virtualRow.index];
          if (!row) return null;

          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={rowVirtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${virtualRow.start}px)`,
              }}
              className="pb-2.5"
            >
              {row.kind === "top_notice" && (
                <div className="flex justify-center pb-1">
                  <div className="px-3 py-1 rounded-md bg-[#fff5c4] border border-[#f2df8d] text-[11px] text-[#54656f] shadow-2xs text-center max-w-xl">
                    <strong>ACRIO</strong> runs only when a chat is assigned to{" "}
                    <strong>System</strong>. Once a chat is assigned to a team
                    member, ACRIO stays paused until assigned back to System.
                  </div>
                </div>
              )}

              {row.kind === "empty_chat_templates" && (
                <EmptyChatStarterTemplates
                  key={conversationId}
                  templates={templates}
                  customer={customerContext}
                  onSendTemplate={onSendReadyTemplate}
                  onOpenAllTemplates={onOpenTemplateDialog}
                />
              )}

              {row.kind === "load_older" && (
                <div className="flex justify-center py-1">
                  <button
                    type="button"
                    disabled={loadingOlderMessages}
                    onClick={onLoadOlderMessages}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/95 hover:bg-white border border-[#d1d7db] shadow-2xs text-xs font-semibold text-[#008069] cursor-pointer disabled:opacity-60 transition"
                  >
                    {loadingOlderMessages ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Loading older messages...</span>
                      </>
                    ) : (
                      <>
                        <History className="w-3.5 h-3.5" />
                        <span>Load older messages</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {row.kind === "date_separator" && (
                <div className="flex justify-center py-1 select-none">
                  <span
                    suppressHydrationWarning
                    className="px-3 py-1 rounded-lg bg-white/95 border border-[#e2e5e9] text-[11.5px] font-medium text-[#54656f] shadow-2xs"
                  >
                    {row.label}
                  </span>
                </div>
              )}

              {row.kind === "unread_divider" && (
                <div className="flex justify-center py-1.5 select-none">
                  <span className="px-3.5 py-1 rounded-full bg-white/95 border border-[#008069]/30 text-[11.5px] font-semibold text-[#008069] shadow-2xs">
                    {row.count === 1 ? "1 unread message" : `${row.count} unread messages`}
                  </span>
                </div>
              )}

              {row.kind === "pending_acrio_note" && (
                <div className="flex justify-center my-1">
                  <div className="cc-msg-in w-full max-w-[94%] sm:max-w-[82%] lg:max-w-[70%] rounded-xl px-3.5 sm:px-4 py-3 bg-white/95 border border-[#008069]/35 text-[#111b21] shadow-2xs space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-[11.5px] font-semibold">
                      <span className="inline-flex items-center gap-1.5 text-[#008069] min-w-0">
                        <Lock className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">
                          ACRIO • Private answer for your team
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#e8f5f0] text-[#008069] text-[11px] font-semibold shrink-0">
                        <span className="cc-live-dot" aria-hidden="true" />
                        <span>Working</span>
                      </span>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <AiThinkingOrb
                        state={row.mode === "SUMMARY" ? "weaving" : "working"}
                        size={32}
                        theme="light"
                        label="ACRIO thinking"
                      />
                      <ThinkingLine
                        steps={
                          row.mode === "SUMMARY"
                            ? [
                                "Reading recent customer messages...",
                                "Reviewing internal team notes...",
                                "Writing a quick handover summary...",
                              ]
                            : [
                                "Reading this chat and your question...",
                                "Checking catalogues and saved company files...",
                                "Preparing a private answer for your team...",
                              ]
                        }
                        showTrack
                        size="sm"
                      />
                    </div>

                    <div className="rounded-lg bg-[#f7f8fa] border border-neutral-200/80 px-2.5 py-2 text-[12.5px] leading-relaxed text-[#3b4a54]">
                      <StreamText
                        text={
                          row.mode === "SUMMARY"
                            ? "Collecting customer requirements, shared attachments, and open next steps for your team."
                            : row.prompt
                            ? `Looking into "${row.prompt.slice(0, 96)}${
                                row.prompt.length > 96 ? "..." : ""
                              }" across this chat, product catalogues, and verified files.`
                            : "Checking the conversation history and saved company files to prepare your private note."
                        }
                        wordDelayMs={24}
                        wordsPerStep={2}
                      />
                    </div>
                  </div>
                </div>
              )}

              {row.kind === "resolved_footer" && (
                <div className="mx-auto max-w-xl p-3 rounded-lg bg-emerald-50/95 border border-emerald-300 text-xs text-emerald-950 shadow-2xs flex items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold flex items-center gap-1.5">
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Resolved by {resolvedByName || "Staff"}</span>
                    </div>
                    {resolutionSummary && (
                      <p className="mt-0.5 text-emerald-900">{resolutionSummary}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={onReopen}
                    className="px-2.5 py-1 rounded bg-white border border-emerald-300 hover:bg-emerald-100 text-[11px] font-semibold text-emerald-900 cursor-pointer shrink-0"
                  >
                    Reopen
                  </button>
                </div>
              )}

              {row.kind === "live_presence_bubble" && (
                <ChatPresenceBubble
                  viewers={otherViewers}
                  staffList={staffList}
                  teamPhotos={teamPhotos}
                />
              )}

              {row.kind === "message" &&
                (row.message.messageType === "ASSIGNMENT_EVENT" ? (
                  <AssignmentEventCard
                    message={row.message}
                    conversationStatus={conversationStatus}
                    nowMs={nowMs}
                    staffList={staffList}
                    teamPhotos={teamPhotos}
                  />
                ) : row.message.direction === "INTERNAL" ||
                  row.message.messageType === "INTERNAL_NOTE" ? (
                  <InternalNoteBubble
                    message={row.message}
                    allMessages={messages}
                    messagesById={messagesById}
                    sharedMediaVault={sharedMediaVault}
                    staffList={staffList}
                    teamPhotos={teamPhotos}
                    isHighlighted={highlightedMsgId === row.message.id}
                    isAssignedToCurrentUser={isAssignedToCurrentUser}
                    acrioActionBusyId={acrioActionBusyId}
                    aiTranslation={translationsByMsgId?.[row.message.id] || null}
                    attachmentTranslations={
                      attachmentTranslationsByMsgId?.[row.message.id] || null
                    }
                    isTranslating={Boolean(translatingMsgIds?.has(row.message.id))}
                    onTranslateMessage={onTranslateMessage}
                    onJumpToQuotedMessage={onJumpToQuotedMessage}
                    onOpenMediaPreview={onOpenMediaPreview}
                    onOpenNewChatWithPhone={onOpenNewChatWithPhone}
                    onCopyToast={onCopyToast}
                    onSendNoteInChat={onSendNoteInChat}
                    onMoveNoteToReplyBox={onMoveNoteToReplyBox}
                    onStageAttachmentsToReply={onStageAttachmentsToReply}
                    onInsertTextToReply={onInsertTextToReply}
                    onConfirmAcrioAction={onConfirmAcrioAction}
                    onUploadCompanyDocForNote={onUploadCompanyDocForNote}
                    onUseSuggestedReply={onUseSuggestedReply}
                    windowOpen={windowOpen}
                    onOpenTemplateDialog={onOpenTemplateDialog}
                  />
                ) : (
                  <ChatMessageBubble
                    message={row.message}
                    allMessages={messages}
                    messagesById={messagesById}
                    reactions={reactionsByMessageId.get(row.message.id)}
                    staffList={staffList}
                    teamPhotos={teamPhotos}
                    isHighlighted={highlightedMsgId === row.message.id}
                    aiTranslation={translationsByMsgId?.[row.message.id] || null}
                    isTranslating={Boolean(translatingMsgIds?.has(row.message.id))}
                    onTranslateMessage={onTranslateMessage}
                    onStartReplyToMessage={onStartReplyToMessage}
                    onStartNoteReplyToMessage={onStartNoteReplyToMessage}
                    onJumpToQuotedMessage={onJumpToQuotedMessage}
                    onOpenMediaPreview={onOpenMediaPreview}
                    onOpenNewChatWithPhone={onOpenNewChatWithPhone}
                    onCopyToast={onCopyToast}
                    onRetryFailedMessage={onRetryFailedMessage}
                    onOpenTemplateDialog={onOpenTemplateDialog}
                    onTranscribeVoiceNote={onTranscribeVoiceNote}
                    isTranscribingVoice={Boolean(
                      transcribingVoiceMsgIds?.has(row.message.id)
                    )}
                    onExtractMediaSpecs={onExtractMediaSpecs}
                    isExtractingSpecs={Boolean(
                      extractingSpecMsgIds?.has(row.message.id)
                    )}
                    onCorrectAcrioMessage={onCorrectAcrioMessage}
                  />
                ))}
            </div>
          );
        })}
      </div>
      </div>
      {showJumpBottom && (
        <button
          type="button"
          onClick={() => {
            rowVirtualizer.scrollToIndex(rows.length - 1, {
              align: "end",
              behavior: "smooth",
            });
          }}
          title="Jump to latest message"
          aria-label="Jump to latest message"
          className="cc-press cc-popover-in absolute right-4 bottom-3 z-20 w-10 h-10 rounded-full bg-white border border-[#d1d7db] shadow-md text-[#54656f] hover:text-[#111b21] hover:bg-neutral-50 flex items-center justify-center cursor-pointer"
        >
          <ArrowDown className="w-4 h-4" />
        </button>
      )}
    </div>
  );
});
