"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useQueryClient } from "@tanstack/react-query";
import type {
  StaffTaskScheduledAction,
  StaffTaskScheduledAttachment,
} from "@cc/database";
import { ChevronDown, ChevronUp, Loader2, Search, Upload, X } from "lucide-react";
import {
  AiThinkingOrb,
  CLASSIC_CONCEPTS_CHAT_WALLPAPER_STYLE,
  ChatMessagesSkeleton,
  ElementErrorState,
  SkeletonBlock,
  UploadCard,
  WhatsAppLogoIcon,
} from "@cc/ui";
import {
  extractFilesFromClipboard,
  uploadChatFileToStage,
} from "./inbox-media-upload";
import type {
  NormalizedMessageMedia,
  StagedComposerAttachment,
} from "@/components/media-tools/types";
import type { TemplateSendPayload } from "@/components/TemplateSendDialog";
import { getDraftKey, useInboxStore, type InboxMobilePane } from "@/lib/inbox-store";
import type {
  ApprovedTemplateOption,
  ChatMessage,
  ConversationDetailBundle,
  ConversationSummary,
  QuotedMessageRef,
  StaffOption,
  TeamMemberPhotoEntry,
} from "@/lib/inbox-server-data";
import { InboxChatHeader, type HeaderPresenceViewer } from "./InboxChatHeader";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import { MessageTimeline } from "./MessageTimeline";
import { InboxComposer, type CombinedQuickReplyItem } from "./InboxComposer";
import { InboxComposerPopoversSlot } from "./InboxComposerPopoversSlot";
import type { VerifiedLocationInfo } from "./ComposerPopovers";
import {
  SUPPORTED_INBOX_LANGUAGES,
  detectClientNonEnglishHint,
  extractNoteAttachments,
  getInitials,
  isValidEnglishTranslation,
  needsVoiceTranscriptUpgrade,
  normalizeTranslationTextKey,
  stripRedundantPanelAttachmentLine,
  type CustomerDetectedLanguage,
  type MessageAiTranslationData,
  type VoiceTranscriptMetadata,
} from "./inbox-helpers";
import type { MyLeadItem } from "@/lib/leads-types";
import { inboxKeys } from "@/lib/inbox-queries";

const MyLeadsChatWindow = dynamic(
  () => import("./MyLeadsChatWindow").then((m) => m.MyLeadsChatWindow),
  { ssr: false }
);

export const InboxConversationPane = React.memo(function InboxConversationPane({
  mobilePane,
  selectedId,
  selectedThreadSummary,
  unreadCountOnOpen = 0,
  detail,
  syncingThread,
  detailError,
  emptyChatSlot,
  fetchAndCacheDetail,
  messages,
  nowMs,
  windowOpen,
  effectiveWindowExpiresAt,
  onMobileBackToList,
  templates,
  sendTemplateMessage,
  isAcrioHandling,
  hasUnreadOutboundByCustomer,
  summarizingChat,
  takingOver,
  handleGenerateSummary,
  handleTakeOverChat,
  handleSmartAssignSalesP0,
  onOpenAssignModal,
  onOpenResolveModal,
  handleReopen,
  handleReturnToAcrio,
  handleSimulateCustomerRead,
  handleTogglePinChat,
  handleMarkUnread,
  showToast,
  loadingOlderMessages,
  handleLoadOlderMessages,
  staffList,
  teamPhotos,
  isAssignedToCurrentUser,
  highlightedMsgId,
  acrioActionBusyId,
  pendingAcrioCard,
  startReplyToMessage,
  setComposerMode,
  composerInputRef,
  jumpToQuotedMessage,
  setPreviewMedia,
  handleOpenNewChatWithPhone,
  handleSendNoteInChat,
  handleMoveNoteToReplyBox,
  handleConfirmAcrioAction,
  handleUploadCompanyDocForNote,
  setReplyText,
  timelineScrollRef,
  showAttachmentPicker,
  setShowAttachmentPicker,
  showTrackPopover,
  setShowTrackPopover,
  showLocationPopover,
  setShowLocationPopover,
  showShortLinksPicker,
  setShowShortLinksPicker,
  setStagedAttachment,
  stagedAttachments,
  setStagedAttachments,
  addStagedAttachments,
  removeStagedAttachmentAt,
  executeComposerSend,
  onRetryFailedMessage,
  onCorrectAcrioMessage,
  trackOrderId,
  setTrackOrderId,
  trackBrand,
  setTrackBrand,
  trackProviderKey,
  setTrackProviderKey,
  trackAwbNumber,
  setTrackAwbNumber,
  trackProviderUrl,
  setTrackProviderUrl,
  trackButtonLabel,
  setTrackButtonLabel,
  trackMessageText,
  setTrackMessageText,
  sendingTrackBtn,
  openTrackPopoverForOrder,
  handleSendOrderTracking,
  appendToComposer,
  resolveActiveVerifiedLocation,
  buildVerifiedLocationMessageText,
  sendingLocationPin,
  handleSendVerifiedLocationNow,
  composerMode,
  replyingTo,
  setReplyingTo,
  stagedAttachment,
  allQuickReplies,
  showNoteForNonOwner,
  setShowNoteForNonOwner,
  pendingCallback,
  markPendingCallbackDone,
  pendingTasks = [],
  onMarkTaskDone,
  onSnoozeTask,
  onSendTaskNow,
  onCancelTask,
  onScheduleReplyMessage,
  setTemplateDialogOpen,
  setShowQuickRepliesModal,
  moveDraftToNote,
  handleComposerSubmit,
  isMyLeadsSelected,
  myLeads,
  myLeadsLoading,
  myLeadsError,
  isAdminOrSuperadmin,
  myLeadsScopeAll,
  currentUserId,
  onToggleMyLeadsScopeAll,
  onRefreshMyLeads,
  onOpenLeadChat,
  onUpdateLeadStatus,
  onForwardLead,
}: {
  isMyLeadsSelected: boolean;
  myLeads: MyLeadItem[];
  myLeadsLoading: boolean;
  myLeadsError: string;
  isAdminOrSuperadmin: boolean;
  myLeadsScopeAll: boolean;
  currentUserId: string;
  onToggleMyLeadsScopeAll: (next: boolean) => void;
  onRefreshMyLeads: () => void;
  onOpenLeadChat: (conversationId: string) => void;
  onUpdateLeadStatus: (
    callQueueId: string,
    status: "IN_PROGRESS" | "RESOLVED"
  ) => Promise<void>;
  onForwardLead: (
    lead: MyLeadItem,
    targetStaffId: string
  ) => Promise<boolean | void>;
  mobilePane: InboxMobilePane;
  selectedId: string | null;
  selectedThreadSummary?: ConversationSummary | null;
  unreadCountOnOpen?: number;
  detail: ConversationDetailBundle | null;
  syncingThread: boolean;
  detailError: string;
  emptyChatSlot?: React.ReactNode;
  fetchAndCacheDetail: (convId: string, updateProfileInputs?: boolean) => Promise<void>;
  messages: ChatMessage[];
  nowMs: number;
  windowOpen: boolean;
  effectiveWindowExpiresAt?: string | null;
  onMobileBackToList?: () => void;
  templates: ApprovedTemplateOption[];
  sendTemplateMessage: (
    payload: TemplateSendPayload
  ) => Promise<{ ok: boolean; error?: string }>;
  isAcrioHandling: boolean;
  hasUnreadOutboundByCustomer: boolean;
  summarizingChat: boolean;
  takingOver: boolean;
  handleGenerateSummary: () => Promise<void>;
  handleTakeOverChat: () => Promise<void>;
  handleSmartAssignSalesP0: () => Promise<void>;
  onOpenAssignModal: () => void;
  onOpenResolveModal: () => void;
  handleReopen: () => Promise<void>;
  handleReturnToAcrio: () => Promise<void>;
  handleSimulateCustomerRead: () => Promise<void>;
  handleTogglePinChat?: (convId: string, nextPinned: boolean) => Promise<void>;
  handleMarkUnread?: (convId: string) => Promise<void>;
  showToast: (msg: string) => void;
  loadingOlderMessages: boolean;
  handleLoadOlderMessages: () => Promise<void>;
  staffList: StaffOption[];
  teamPhotos?: TeamMemberPhotoEntry[];
  isAssignedToCurrentUser: boolean;
  highlightedMsgId: string | null;
  acrioActionBusyId: string | null;
  pendingAcrioCard?: { mode: "NOTE_REPLY" | "SUMMARY"; prompt?: string } | null;
  startReplyToMessage: (m: ChatMessage) => void;
  setComposerMode: (m: "REPLY" | "TEMPLATE" | "NOTE") => void;
  composerInputRef: React.RefObject<HTMLTextAreaElement | null>;
  jumpToQuotedMessage: (quoted: QuotedMessageRef) => void;
  setPreviewMedia: (m: NormalizedMessageMedia | null) => void;
  handleOpenNewChatWithPhone: (phone: string) => void;
  handleSendNoteInChat: (noteId: string, customText?: string, dismissOnly?: boolean) => Promise<void>;
  handleMoveNoteToReplyBox: (text: string, quoted?: QuotedMessageRef | null) => void;
  handleConfirmAcrioAction: (noteId: string, decision: "CONFIRM" | "CANCEL", selectedOptionId?: string) => Promise<void>;
  handleUploadCompanyDocForNote: (noteId: string, missingDoc: { slug?: string; title?: string; keywords?: string }, file: File) => Promise<void>;
  setReplyText: (next: string | ((prev: string) => string)) => void;
  timelineScrollRef: React.MutableRefObject<((msgId: string) => void) | null>;
  showAttachmentPicker: boolean;
  setShowAttachmentPicker: React.Dispatch<React.SetStateAction<boolean>>;
  showTrackPopover: boolean;
  setShowTrackPopover: React.Dispatch<React.SetStateAction<boolean>>;
  showLocationPopover: boolean;
  setShowLocationPopover: React.Dispatch<React.SetStateAction<boolean>>;
  showShortLinksPicker: boolean;
  setShowShortLinksPicker: React.Dispatch<React.SetStateAction<boolean>>;
  setStagedAttachment: (att: StagedComposerAttachment | null) => void;
  stagedAttachments?: StagedComposerAttachment[];
  setStagedAttachments?: (atts: StagedComposerAttachment[]) => void;
  addStagedAttachments?: (atts: StagedComposerAttachment[]) => void;
  removeStagedAttachmentAt?: (index: number) => void;
  executeComposerSend: (opts?: {
    overrideAttachment?: StagedComposerAttachment | null;
    overrideAttachments?: StagedComposerAttachment[];
    overrideCaption?: string;
    modeOverride?: "REPLY" | "NOTE";
  }) => Promise<boolean | void>;
  onRetryFailedMessage?: (messageId: string, opts?: { asDocument?: boolean }) => Promise<void>;
  onCorrectAcrioMessage?: (m: ChatMessage) => void;
  trackOrderId: string;
  setTrackOrderId: (v: string) => void;
  trackBrand: "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53";
  setTrackBrand: (v: "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53") => void;
  trackProviderKey: string;
  setTrackProviderKey: (v: string) => void;
  trackAwbNumber: string;
  setTrackAwbNumber: (v: string) => void;
  trackProviderUrl: string;
  setTrackProviderUrl: (v: string) => void;
  trackButtonLabel: string;
  setTrackButtonLabel: (v: string) => void;
  trackMessageText: string;
  setTrackMessageText: (v: string) => void;
  sendingTrackBtn: boolean;
  openTrackPopoverForOrder: (prefill?: {
    orderId?: string;
    itemsSummary?: string;
    brand?: "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53";
  }) => void;
  handleSendOrderTracking: (e: React.FormEvent) => Promise<void>;
  appendToComposer: (snippet: string) => void;
  resolveActiveVerifiedLocation: () => VerifiedLocationInfo;
  buildVerifiedLocationMessageText: () => string;
  sendingLocationPin: boolean;
  handleSendVerifiedLocationNow: () => Promise<void>;
  composerMode: "REPLY" | "TEMPLATE" | "NOTE";
  replyingTo: QuotedMessageRef | null;
  setReplyingTo: (ref: QuotedMessageRef | null) => void;
  stagedAttachment: StagedComposerAttachment | null;
  allQuickReplies: CombinedQuickReplyItem[];
  showNoteForNonOwner: boolean;
  setShowNoteForNonOwner: React.Dispatch<React.SetStateAction<boolean>>;
  pendingCallback: {
    id: string;
    slot: string;
    topic: string;
    phone: string;
    assignedStaffId?: string;
    assignedStaffName?: string;
    createdAt?: string;
  } | null;
  markPendingCallbackDone: () => Promise<void>;
  pendingTasks?: Array<{
    id: string;
    title: string;
    description: string;
    priority: string;
    dueAt: string | null;
    dueLabel: string;
    assignedStaffName: string;
    source: string;
    scheduledMessageText: string;
    scheduledAttachment?: StaffTaskScheduledAttachment | null;
    scheduledAction?: StaffTaskScheduledAction | null;
    autoSendToClient: boolean;
    sentAt: string | null;
    sendError: string;
  }>;
  onMarkTaskDone?: (taskId: string) => Promise<void>;
  onSnoozeTask?: (taskId: string, minutes: number) => Promise<void>;
  onSendTaskNow?: (taskId: string) => Promise<void>;
  onCancelTask?: (taskId: string) => Promise<void>;
  onScheduleReplyMessage?: (params: {
    messageText?: string;
    scheduledAttachment?: StaffTaskScheduledAttachment | null;
    dueAt?: string | null;
    dueText?: string | null;
  }) => Promise<boolean>;
  setTemplateDialogOpen: (v: boolean) => void;
  setShowQuickRepliesModal: (v: boolean) => void;
  moveDraftToNote: (text: string) => void;
  handleComposerSubmit: (
    e: React.FormEvent,
    modeOverride?: "REPLY" | "TEMPLATE" | "NOTE"
  ) => Promise<boolean | void>;
}) {
  const activeConv = detail?.conversation || null;
  const [dragOver, setDragOver] = useState(false);
  const [droppingFileName, setDroppingFileName] = useState<string | null>(null);
  const dragDepthRef = useRef(0);

  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState("");
  const [chatSearchIdx, setChatSearchIdx] = useState(0);
  const chatSearchInputRef = useRef<HTMLInputElement | null>(null);

  const [translationsByMsgId, setTranslationsByMsgId] = useState<
    Record<string, MessageAiTranslationData>
  >({});
  const [attachmentTranslationsByMsgId, setAttachmentTranslationsByMsgId] = useState<
    Record<string, Record<string, MessageAiTranslationData>>
  >({});
  const [translatingMsgIds, setTranslatingMsgIds] = useState<Set<string>>(
    () => new Set()
  );
  const [transcribingVoiceMsgIds, setTranscribingVoiceMsgIds] = useState<Set<string>>(
    () => new Set()
  );
  const [extractingSpecMsgIds, setExtractingSpecMsgIds] = useState<Set<string>>(
    () => new Set()
  );
  const queryClient = useQueryClient();
  const [translatingDraft, setTranslatingDraft] = useState(false);
  const [manualTargetLanguage, setManualTargetLanguage] =
    useState<CustomerDetectedLanguage | null>(null);
  const requestedTranslateIdsRef = useRef<Set<string>>(new Set());
  const autoTranscribedVoiceIdsRef = useRef<Set<string>>(new Set());
  const voiceSttUnavailableRef = useRef(false);
  const activeConvIdRef = useRef<string | null>(selectedId);
  const translationsByMsgIdRef = useRef(translationsByMsgId);
  translationsByMsgIdRef.current = translationsByMsgId;
  const attachmentTranslationsByMsgIdRef = useRef(attachmentTranslationsByMsgId);
  attachmentTranslationsByMsgIdRef.current = attachmentTranslationsByMsgId;
  activeConvIdRef.current = selectedId;

  const [otherViewers, setOtherViewers] = useState<HeaderPresenceViewer[]>([]);
  const lastTypingPingRef = useRef(0);
  const typingIdleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setOtherViewers([]);
    const convId = activeConv?.id;
    if (!convId || isMyLeadsSelected) {
      return;
    }
    let cancelled = false;
    const applyViewers = (raw: unknown) => {
      if (cancelled || !Array.isArray(raw)) return;
      const filtered = (raw as HeaderPresenceViewer[]).filter(
        (v) => v && v.userId && v.userId !== currentUserId
      );
      setOtherViewers(filtered);
    };

    const ping = (state: "VIEWING" | "LEFT") => {
      void fetch("/api/presence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: convId, state }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.viewers) applyViewers(d.viewers);
        })
        .catch(() => {});
    };

    ping("VIEWING");
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && Date.now() - lastTypingPingRef.current >= 5000) {
        ping("VIEWING");
      }
    }, 15_000);

    const unsub = subscribeRealtimeEvent("chat:presence", (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data || "{}"));
        const p = (parsed?.payload ?? parsed) as {
          conversationId?: string;
          viewers?: HeaderPresenceViewer[];
        };
        if (p?.conversationId === convId && p.viewers) {
          applyViewers(p.viewers);
        }
      } catch {
        // ignore malformed presence payload
      }
    });

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (typingIdleTimerRef.current) {
        window.clearTimeout(typingIdleTimerRef.current);
        typingIdleTimerRef.current = null;
      }
      unsub();
      void fetch("/api/presence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: convId, state: "LEFT" }),
        keepalive: true,
      }).catch(() => {});
    };
  }, [activeConv?.id, currentUserId, isMyLeadsSelected]);

  const reportTypingActivity = useCallback(() => {
    const convId = activeConvIdRef.current;
    if (!convId || isMyLeadsSelected) return;
    if (typingIdleTimerRef.current) {
      window.clearTimeout(typingIdleTimerRef.current);
    }
    typingIdleTimerRef.current = window.setTimeout(() => {
      typingIdleTimerRef.current = null;
      if (activeConvIdRef.current === convId && document.visibilityState === "visible") {
        void fetch("/api/presence", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId: convId, state: "VIEWING" }),
        }).catch(() => {});
      }
    }, 5500);

    const now = Date.now();
    if (now - lastTypingPingRef.current < 4000) return;
    lastTypingPingRef.current = now;
    void fetch("/api/presence", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId: convId, state: "TYPING" }),
    }).catch(() => {});
  }, [isMyLeadsSelected]);

  const syncTranslationsToQueryCache = useCallback(
    (
      convId: string,
      incoming: Record<string, MessageAiTranslationData>,
      incomingAtts?: Record<string, Record<string, MessageAiTranslationData>>
    ) => {
      if (
        !convId ||
        (Object.keys(incoming).length === 0 &&
          (!incomingAtts || Object.keys(incomingAtts).length === 0))
      ) {
        return;
      }
      queryClient.setQueryData<ConversationDetailBundle>(
        inboxKeys.detail(convId),
        (prev) => {
          if (!prev) return prev;
          let changed = false;
          const nextMessages = prev.messages.map((msg) => {
            const tr = incoming[msg.id];
            const attMap = incomingAtts?.[msg.id];
            if (!tr && !attMap) return msg;
            changed = true;
            const existingAtt =
              (msg.metadata?.attachmentTranslations as
                | Record<string, MessageAiTranslationData>
                | undefined) || {};
            return {
              ...msg,
              metadata: {
                ...(msg.metadata || {}),
                ...(tr ? { aiTranslation: tr } : {}),
                ...(attMap
                  ? { attachmentTranslations: { ...existingAtt, ...attMap } }
                  : {}),
              },
            };
          });
          return changed ? { ...prev, messages: nextMessages } : prev;
        }
      );
    },
    [queryClient]
  );

  const autoTranslateAbortRef = useRef<{ convId: string; controllers: Set<AbortController> }>({
    convId: selectedId || "",
    controllers: new Set(),
  });

  useEffect(() => {
    for (const c of autoTranslateAbortRef.current.controllers) {
      c.abort();
    }
    autoTranslateAbortRef.current = {
      convId: selectedId || "",
      controllers: new Set(),
    };
    setChatSearchOpen(false);
    setChatSearchQuery("");
    setChatSearchIdx(0);
    setTranslationsByMsgId({});
    setAttachmentTranslationsByMsgId({});
    setTranslatingMsgIds(new Set());
    requestedTranslateIdsRef.current.clear();
    autoTranscribedVoiceIdsRef.current.clear();
    voiceSttUnavailableRef.current = false;
    setManualTargetLanguage(null);
    return () => {
      for (const c of autoTranslateAbortRef.current.controllers) {
        c.abort();
      }
      autoTranslateAbortRef.current.controllers.clear();
    };
  }, [selectedId]);

  const noteAttachmentsByMsgId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof extractNoteAttachments>>();
    for (const m of messages) {
      if (m.direction === "INTERNAL" || m.messageType === "INTERNAL_NOTE") {
        map.set(m.id, extractNoteAttachments(m, detail?.sharedMediaVault, messages));
      }
    }
    return map;
  }, [messages, detail?.sharedMediaVault]);

  const customerDetectedLanguage = useMemo<CustomerDetectedLanguage | null>(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.direction !== "INBOUND") continue;
      const saved =
        translationsByMsgId[m.id] ||
        (m.metadata?.aiTranslation as MessageAiTranslationData | undefined);
      if (saved?.sourceLanguage && saved?.sourceLanguageCode && saved.sourceLanguageCode !== "en") {
        const hint = detectClientNonEnglishHint(m.body);
        return {
          languageName: saved.sourceLanguage,
          languageCode: saved.sourceLanguageCode,
          script: hint?.script || "NATIVE",
        };
      }
      const hint = detectClientNonEnglishHint(m.body);
      if (hint) {
        return hint;
      }
      const vt = m.metadata?.voiceTranscript as VoiceTranscriptMetadata | undefined;
      if (vt?.detectedLanguage) {
        const vtHint = detectClientNonEnglishHint(
          vt.transcript || ""
        );
        if (vtHint) return vtHint;
        const langLower = vt.detectedLanguage.toLowerCase();
        if (langLower.includes("hinglish")) {
          return { languageName: "Hindi", languageCode: "hi", script: "NATIVE" };
        }
        const matchedVtLang = SUPPORTED_INBOX_LANGUAGES.find(
          (l) =>
            l.code !== "en" &&
            (langLower.includes(l.name.toLowerCase()) || langLower === l.code)
        );
        if (matchedVtLang) {
          return {
            languageName: matchedVtLang.name,
            languageCode: matchedVtLang.code,
            script: matchedVtLang.script,
          };
        }
      }
    }

    // Fallback: inspect lead/intake notes & forwarded note attachment captions
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (
        (m.direction !== "INTERNAL" && m.messageType !== "INTERNAL_NOTE") ||
        m.senderName === "ACRIO"
      ) {
        continue;
      }
      const saved =
        translationsByMsgId[m.id] ||
        (m.metadata?.aiTranslation as MessageAiTranslationData | undefined);
      if (saved?.sourceLanguage && saved?.sourceLanguageCode && saved.sourceLanguageCode !== "en") {
        const hint = detectClientNonEnglishHint(m.body);
        return {
          languageName: saved.sourceLanguage,
          languageCode: saved.sourceLanguageCode,
          script: hint?.script || "NATIVE",
        };
      }
      const attMap = {
        ...((m.metadata?.attachmentTranslations as
          | Record<string, MessageAiTranslationData>
          | undefined) || {}),
        ...(attachmentTranslationsByMsgId[m.id] || {}),
      };
      for (const tr of Object.values(attMap)) {
        if (tr?.sourceLanguage && tr?.sourceLanguageCode && tr.sourceLanguageCode !== "en") {
          return {
            languageName: tr.sourceLanguage,
            languageCode: tr.sourceLanguageCode,
            script: "NATIVE",
          };
        }
      }
      const noteHint = detectClientNonEnglishHint(stripRedundantPanelAttachmentLine(m.body));
      if (noteHint) return noteHint;
      const atts = noteAttachmentsByMsgId.get(m.id) || [];
      for (const att of atts) {
        if (!att.caption) continue;
        const capHint = detectClientNonEnglishHint(att.caption);
        if (capHint) return capHint;
      }
    }

    // Fallback: inspect recent staff outbound replies when customer wrote brief replies (e.g. "Ok" / "Repa")
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.direction !== "OUTBOUND" || m.billingCategory === "ACRIO") continue;
      const saved =
        translationsByMsgId[m.id] ||
        (m.metadata?.aiTranslation as MessageAiTranslationData | undefined);
      if (saved?.sourceLanguage && saved?.sourceLanguageCode && saved.sourceLanguageCode !== "en") {
        const hint = detectClientNonEnglishHint(m.body);
        return {
          languageName: saved.sourceLanguage,
          languageCode: saved.sourceLanguageCode,
          script: hint?.script || "ROMANIZED",
        };
      }
      const outHint = detectClientNonEnglishHint(m.body);
      if (outHint) return outHint;
    }
    return null;
  }, [
    messages,
    noteAttachmentsByMsgId,
    translationsByMsgId,
    attachmentTranslationsByMsgId,
  ]);

  useEffect(() => {
    if (!selectedId || messages.length === 0) return;
    const convIdForReq = selectedId;
    const currentBodyTranslations = translationsByMsgIdRef.current;
    const currentAttTranslations = attachmentTranslationsByMsgIdRef.current;
    const pendingIds: string[] = [];
    const noteAttachmentCaptions: Record<string, string[]> = {};
    const requestKeys: string[] = [];

    for (const m of messages) {
      const isInbound = m.direction === "INBOUND";
      const isStaffNote =
        (m.direction === "INTERNAL" || m.messageType === "INTERNAL_NOTE") &&
        m.senderName !== "ACRIO";
      const isNonEnglishOutbound =
        m.direction === "OUTBOUND" &&
        Boolean(detectClientNonEnglishHint(m.body));
      if (!isInbound && !isStaffNote && !isNonEnglishOutbound) continue;

      const savedBody =
        currentBodyTranslations[m.id] ||
        (m.metadata?.aiTranslation as MessageAiTranslationData | undefined);
      const savedAttMap = {
        ...((m.metadata?.attachmentTranslations as
          | Record<string, MessageAiTranslationData>
          | undefined) || {}),
        ...(currentAttTranslations[m.id] || {}),
      };

      const bodyTextToCheck = isStaffNote
        ? stripRedundantPanelAttachmentLine(m.body)
        : m.body;
      const needsBody =
        !isValidEnglishTranslation(bodyTextToCheck, savedBody?.englishText) &&
        Boolean(detectClientNonEnglishHint(bodyTextToCheck));

      const noteAtts = isStaffNote ? noteAttachmentsByMsgId.get(m.id) || [] : [];
      const untranslatedCaptions: string[] = [];
      for (const att of noteAtts) {
        if (!att.caption) continue;
        const capKey = normalizeTranslationTextKey(att.caption);
        if (savedAttMap[capKey]?.englishText) continue;
        if (detectClientNonEnglishHint(att.caption)) {
          untranslatedCaptions.push(att.caption);
        }
      }

      if (!needsBody && untranslatedCaptions.length === 0) continue;

      const reqKey = `${m.id}:${needsBody ? 1 : 0}:${untranslatedCaptions.length}`;
      if (requestedTranslateIdsRef.current.has(reqKey)) continue;

      pendingIds.push(m.id);
      requestKeys.push(reqKey);
      if (untranslatedCaptions.length > 0) {
        noteAttachmentCaptions[m.id] = untranslatedCaptions;
      }
    }
    if (pendingIds.length === 0) return;

    const batch = pendingIds.slice(-6);
    const batchKeySet = new Set(batch);
    const batchReqKeys: string[] = [];
    for (const rk of requestKeys) {
      const idPart = rk.split(":")[0];
      if (batchKeySet.has(idPart)) {
        requestedTranslateIdsRef.current.add(rk);
        batchReqKeys.push(rk);
      }
    }
    setTranslatingMsgIds((prev) => {
      const next = new Set(prev);
      for (const id of batch) next.add(id);
      return next;
    });

    const controller = new AbortController();
    const ctrlBucket = autoTranslateAbortRef.current;
    if (ctrlBucket.convId === convIdForReq) {
      ctrlBucket.controllers.add(controller);
    }
    const timeoutId = setTimeout(() => controller.abort(), 16000);
    let translateSucceeded = false;

    void fetch(`/api/conversations/${convIdForReq}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        action: "translate_messages",
        messageIds: batch,
        noteAttachmentCaptions,
      }),
    })
      .then((res) => res.json().catch(() => ({})))
      .then((data) => {
        if (controller.signal.aborted || activeConvIdRef.current !== convIdForReq) {
          return;
        }
        if (!data?.ok) return;
        translateSucceeded = true;
        const incoming = (data.translations || {}) as Record<
          string,
          MessageAiTranslationData
        >;
        const incomingAtts = (data.attachmentTranslationsByMsgId || {}) as Record<
          string,
          Record<string, MessageAiTranslationData>
        >;
        if (Object.keys(incoming).length > 0) {
          setTranslationsByMsgId((prev) => ({
            ...prev,
            ...incoming,
          }));
        }
        if (Object.keys(incomingAtts).length > 0) {
          setAttachmentTranslationsByMsgId((prev) => {
            const next = { ...prev };
            for (const [mid, map] of Object.entries(incomingAtts)) {
              next[mid] = { ...(next[mid] || {}), ...map };
            }
            return next;
          });
        }
        syncTranslationsToQueryCache(convIdForReq, incoming, incomingAtts);
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timeoutId);
        ctrlBucket.controllers.delete(controller);
        if (!translateSucceeded && activeConvIdRef.current === convIdForReq) {
          for (const rk of batchReqKeys) {
            requestedTranslateIdsRef.current.delete(rk);
          }
        }
        if (activeConvIdRef.current === convIdForReq) {
          setTranslatingMsgIds((prev) => {
            const next = new Set(prev);
            for (const id of batch) next.delete(id);
            return next;
          });
        }
      });
  }, [
    selectedId,
    messages,
    noteAttachmentsByMsgId,
    syncTranslationsToQueryCache,
  ]);

  const handleTranslateSingleMessage = useCallback(
    async (msgId: string) => {
      if (!selectedId) return;
      const existingMsg = messages.find((m) => m.id === msgId);
      const existingSaved =
        translationsByMsgId[msgId] ||
        (existingMsg?.metadata?.aiTranslation as MessageAiTranslationData | undefined);
      const isStaffNote = Boolean(
        existingMsg &&
          (existingMsg.direction === "INTERNAL" ||
            existingMsg.messageType === "INTERNAL_NOTE")
      );
      const noteAtts =
        existingMsg && isStaffNote ? noteAttachmentsByMsgId.get(existingMsg.id) || [] : [];
      const savedAttMap = {
        ...((existingMsg?.metadata?.attachmentTranslations as
          | Record<string, MessageAiTranslationData>
          | undefined) || {}),
        ...(attachmentTranslationsByMsgId[msgId] || {}),
      };
      const allCaptions = noteAtts
        .map((a) => (a.caption || "").trim())
        .filter(Boolean);
      const missingCaptions = allCaptions.filter(
        (cap) => !savedAttMap[normalizeTranslationTextKey(cap)]?.englishText
      );
      const needsBody = !existingSaved?.englishText &&
        (!isStaffNote ||
          allCaptions.length === 0 ||
          Boolean(
            detectClientNonEnglishHint(
              stripRedundantPanelAttachmentLine(existingMsg?.body || "")
            )
          ));

      if (!needsBody && missingCaptions.length === 0) {
        if (existingSaved?.englishText) {
          setTranslationsByMsgId((prev) => ({
            ...prev,
            [msgId]: existingSaved,
          }));
        }
        return;
      }

      const convIdForReq = selectedId;
      setTranslatingMsgIds((prev) => {
        const next = new Set(prev);
        next.add(msgId);
        return next;
      });
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 16000);
      try {
        const res = await fetch(`/api/conversations/${convIdForReq}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            action: "translate_messages",
            messageIds: [msgId],
            ...(allCaptions.length > 0
              ? { noteAttachmentCaptions: { [msgId]: allCaptions } }
              : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (activeConvIdRef.current !== convIdForReq) return;
        const translatedMap =
          res.ok && data?.ok && data?.translations
            ? (data.translations as Record<string, MessageAiTranslationData>)
            : {};
        const attTranslatedMap =
          res.ok && data?.ok && data?.attachmentTranslationsByMsgId
            ? (data.attachmentTranslationsByMsgId as Record<
                string,
                Record<string, MessageAiTranslationData>
              >)
            : {};
        const hasBodyResult = Boolean(translatedMap[msgId]?.englishText);
        const hasAttResult =
          attTranslatedMap[msgId] && Object.keys(attTranslatedMap[msgId]).length > 0;

        if (hasBodyResult || hasAttResult) {
          if (hasBodyResult) {
            setTranslationsByMsgId((prev) => ({
              ...prev,
              ...translatedMap,
            }));
          }
          if (hasAttResult) {
            setAttachmentTranslationsByMsgId((prev) => ({
              ...prev,
              [msgId]: {
                ...(prev[msgId] || {}),
                ...attTranslatedMap[msgId],
              },
            }));
          }
          syncTranslationsToQueryCache(convIdForReq, translatedMap, attTranslatedMap);
        } else {
          showToast(
            data?.error ||
              "Could not translate this message right now. Please try again."
          );
        }
      } catch {
        if (activeConvIdRef.current === convIdForReq) {
          showToast("Network error while translating message.");
        }
      } finally {
        clearTimeout(timeoutId);
        if (activeConvIdRef.current === convIdForReq) {
          setTranslatingMsgIds((prev) => {
            const next = new Set(prev);
            next.delete(msgId);
            return next;
          });
        }
      }
    },
    [
      selectedId,
      messages,
      detail?.sharedMediaVault,
      translationsByMsgId,
      attachmentTranslationsByMsgId,
      showToast,
      syncTranslationsToQueryCache,
    ]
  );

  const handleTranscribeVoiceNote = useCallback(
    async (
      msgId: string,
      opts?: { silent?: boolean; forceRetranscribe?: boolean }
    ) => {
      if (!selectedId) return;
      const convIdForReq = selectedId;
      setTranscribingVoiceMsgIds((prev) => new Set(prev).add(msgId));
      try {
        const res = await fetch(`/api/conversations/${convIdForReq}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "transcribe_voice_note",
            messageId: msgId,
            ...(opts?.forceRetranscribe ? { forceRetranscribe: true } : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (data?.needsProviderKey) {
          voiceSttUnavailableRef.current = true;
        }
        if (res.ok && data?.ok && data?.voiceTranscript) {
          queryClient.setQueryData<ConversationDetailBundle>(
            inboxKeys.detail(convIdForReq),
            (prev) =>
              prev
                ? {
                    ...prev,
                    messages: prev.messages.map((m) =>
                      m.id === msgId
                        ? {
                            ...m,
                            metadata: {
                              ...(m.metadata || {}),
                              voiceTranscript: data.voiceTranscript,
                            },
                          }
                        : m
                    ),
                  }
                : prev
          );
          if (!opts?.silent) showToast("Voice note transcribed.");
        } else if (!opts?.silent) {
          showToast(data?.error || "Could not transcribe voice note.");
        }
      } catch {
        if (!opts?.silent) {
          showToast("Network error while transcribing voice note.");
        }
      } finally {
        setTranscribingVoiceMsgIds((prev) => {
          const next = new Set(prev);
          next.delete(msgId);
          return next;
        });
      }
    },
    [queryClient, selectedId, showToast]
  );

  // Automatically transcribe untranscribed audio notes or upgrade old untranslated transcripts on chat open
  useEffect(() => {
    if (!selectedId || messages.length === 0 || voiceSttUnavailableRef.current) return;
    const pendingAudioItems: Array<{ msgId: string; hasExisting: boolean }> = [];
    for (const m of messages) {
      if (autoTranscribedVoiceIdsRef.current.has(m.id)) continue;
      const meta = (m.metadata || {}) as Record<string, unknown>;
      const vt = meta.voiceTranscript as VoiceTranscriptMetadata | undefined;
      const hasExisting = Boolean(
        vt?.englishTranslation || vt?.englishSummary || vt?.transcript
      );
      if (hasExisting && !needsVoiceTranscriptUpgrade(vt)) continue;
      const rawMedia = meta.media as Record<string, unknown> | undefined;
      const isAudioMsg =
        m.messageType === "AUDIO" ||
        String(meta.mimeType || meta.mime_type || rawMedia?.mime_type || rawMedia?.mimeType || "")
          .toLowerCase()
          .startsWith("audio/");
      if (!isAudioMsg) continue;
      const hasMediaId = Boolean(
        meta.mediaId || meta.media_id || rawMedia?.media_id || rawMedia?.mediaId
      );
      if (!hasMediaId && !vt?.transcript) continue;
      pendingAudioItems.push({ msgId: m.id, hasExisting });
    }
    if (pendingAudioItems.length === 0) return;

    const batch = pendingAudioItems.slice(-3);
    for (const item of batch) {
      autoTranscribedVoiceIdsRef.current.add(item.msgId);
      void handleTranscribeVoiceNote(item.msgId, {
        silent: true,
        forceRetranscribe: item.hasExisting,
      });
    }
  }, [selectedId, messages, handleTranscribeVoiceNote]);

  const handleExtractMediaSpecs = useCallback(
    async (msgId: string) => {
      if (!selectedId) return;
      const convIdForReq = selectedId;
      setExtractingSpecMsgIds((prev) => new Set(prev).add(msgId));
      try {
        const res = await fetch(`/api/conversations/${convIdForReq}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "extract_media_specs", messageId: msgId }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.ok && data?.extractedSpecs) {
          queryClient.setQueryData<ConversationDetailBundle>(
            inboxKeys.detail(convIdForReq),
            (prev) =>
              prev
                ? {
                    ...prev,
                    messages: prev.messages.map((m) =>
                      m.id === msgId
                        ? {
                            ...m,
                            metadata: {
                              ...(m.metadata || {}),
                              extractedSpecs: data.extractedSpecs,
                            },
                          }
                        : m
                    ),
                  }
                : prev
          );
          showToast("Extracted product & quote specs.");
        } else {
          showToast(data?.error || "Could not extract specifications.");
        }
      } catch {
        showToast("Network error while reading file.");
      } finally {
        setExtractingSpecMsgIds((prev) => {
          const next = new Set(prev);
          next.delete(msgId);
          return next;
        });
      }
    },
    [queryClient, selectedId, showToast]
  );

  const effectiveTargetLanguage = manualTargetLanguage || customerDetectedLanguage;

  const handleTranslateDraftInComposer = useCallback(async () => {
    const st = useInboxStore.getState();
    const convIdForReq = selectedId;
    const modeForReq = st.composerMode;
    const curText = (
      st.draftsByKey[getDraftKey(convIdForReq, modeForReq)] ?? ""
    ).trim();
    if (!convIdForReq || !effectiveTargetLanguage || !curText || translatingDraft) {
      return;
    }
    setTranslatingDraft(true);
    try {
      const res = await fetch(`/api/conversations/${convIdForReq}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "translate_draft",
          text: curText,
          targetLanguage: effectiveTargetLanguage.languageName,
          targetLanguageCode: effectiveTargetLanguage.languageCode,
          script: effectiveTargetLanguage.script,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && typeof data?.translatedText === "string" && data.translatedText.trim()) {
        const translated = data.translatedText.trim();
        if (activeConvIdRef.current === convIdForReq) {
          setReplyText(translated);
          showToast(`Draft translated to ${effectiveTargetLanguage.languageName}.`);
        } else {
          useInboxStore.getState().setDraft(convIdForReq, modeForReq, translated);
        }
      } else if (activeConvIdRef.current === convIdForReq) {
        showToast(data?.error || "Could not translate reply right now.");
      }
    } catch {
      if (activeConvIdRef.current === convIdForReq) {
        showToast("Network error while translating draft.");
      }
    } finally {
      setTranslatingDraft(false);
    }
  }, [selectedId, effectiveTargetLanguage, translatingDraft, setReplyText, showToast]);

  const customerContext = useMemo(
    () => ({
      name:
        detail?.customer?.name?.trim() ||
        activeConv?.customerName ||
        activeConv?.customerPhone ||
        "",
      phone: activeConv?.customerPhone || "",
      companyName: detail?.customer?.companyName || null,
      city: detail?.customer?.city || null,
      latestOrderNumber: detail?.orders?.[0]?.orderNumber || null,
    }),
    [
      detail?.customer?.name,
      detail?.customer?.companyName,
      detail?.customer?.city,
      detail?.orders,
      activeConv?.customerName,
      activeConv?.customerPhone,
    ]
  );

  const handleStartNoteReplyToMessage = useCallback(
    (m: ChatMessage) => {
      startReplyToMessage(m);
      if (!isAssignedToCurrentUser) {
        setShowNoteForNonOwner(true);
      }
      setReplyText((prev) => (prev.trim().startsWith("@") ? prev : `@ACRIO ${prev}`));
      requestAnimationFrame(() => {
        setTimeout(() => {
          const el = composerInputRef.current;
          if (!el) return;
          el.focus();
          const pos = el.value.length;
          el.setSelectionRange(pos, pos);
        }, 20);
      });
    },
    [composerInputRef, isAssignedToCurrentUser, setReplyText, setShowNoteForNonOwner, startReplyToMessage]
  );

  const handleSendNoteInChatCb = useCallback(
    (noteId: string, customText?: string, dismissOnly?: boolean) => {
      void handleSendNoteInChat(noteId, customText, dismissOnly);
    },
    [handleSendNoteInChat]
  );

  const handleStageAttachmentsToReply = useCallback(
    (atts: StagedComposerAttachment[]) => {
      if (!atts || atts.length === 0) return;
      if (addStagedAttachments) {
        addStagedAttachments(atts);
      } else {
        setStagedAttachment(atts[0]);
      }
      setComposerMode(windowOpen ? "REPLY" : "NOTE");
      showToast(
        atts.length === 1
          ? `Staged ${atts[0].fileName} in reply box.`
          : `Staged ${atts.length} attachments in reply box.`
      );
      setTimeout(() => composerInputRef.current?.focus(), 20);
    },
    [addStagedAttachments, composerInputRef, setComposerMode, setStagedAttachment, showToast, windowOpen]
  );

  const handleInsertTextToReply = useCallback(
    (snippet: string) => {
      appendToComposer(snippet);
      if (windowOpen) setComposerMode("REPLY");
      showToast("Inserted into reply box.");
    },
    [appendToComposer, setComposerMode, showToast, windowOpen]
  );

  const handleConfirmAcrioActionCb = useCallback(
    (noteId: string, decision: "CONFIRM" | "CANCEL", selectedOptionId?: string) => {
      void handleConfirmAcrioAction(noteId, decision, selectedOptionId);
    },
    [handleConfirmAcrioAction]
  );

  const handleUploadCompanyDocForNoteCb = useCallback(
    (noteId: string, md: { slug?: string; title?: string; keywords?: string }, file: File) => {
      void handleUploadCompanyDocForNote(noteId, md, file);
    },
    [handleUploadCompanyDocForNote]
  );

  const handleUseSuggestedReply = useCallback(
    (reply: string) => {
      if (!windowOpen) {
        setComposerMode("TEMPLATE");
        setTemplateDialogOpen(true);
        showToast(
          "24-hour window is closed. Choose a template or save an internal note."
        );
        return;
      }
      setComposerMode("REPLY");
      setReplyText(reply);
      composerInputRef.current?.focus();
    },
    [composerInputRef, setComposerMode, setReplyText, setTemplateDialogOpen, showToast, windowOpen]
  );

  const handleReopenCb = useCallback(() => {
    void handleReopen();
  }, [handleReopen]);

  const handleOpenTemplateDialogCb = useCallback(() => {
    setComposerMode("TEMPLATE");
    setTemplateDialogOpen(true);
  }, [setComposerMode, setTemplateDialogOpen]);

  const handleTranslateMessageCb = useCallback(
    (msgId: string) => {
      void handleTranslateSingleMessage(msgId);
    },
    [handleTranslateSingleMessage]
  );

  const handleTranscribeVoiceNoteCb = useCallback(
    (msgId: string, forceRetranscribe?: boolean) => {
      void handleTranscribeVoiceNote(msgId, { forceRetranscribe });
    },
    [handleTranscribeVoiceNote]
  );

  const handleExtractMediaSpecsCb = useCallback(
    (msgId: string) => {
      void handleExtractMediaSpecs(msgId);
    },
    [handleExtractMediaSpecs]
  );

  const handleToggleAttachmentPicker = useCallback(() => {
    setShowTrackPopover(false);
    setShowShortLinksPicker(false);
    setShowLocationPopover(false);
    setShowAttachmentPicker((prev) => !prev);
  }, [setShowAttachmentPicker, setShowLocationPopover, setShowShortLinksPicker, setShowTrackPopover]);

  const handleToggleTrackPopover = useCallback(() => {
    setShowShortLinksPicker(false);
    setShowAttachmentPicker(false);
    setShowLocationPopover(false);
    if (showTrackPopover) {
      setShowTrackPopover(false);
    } else {
      openTrackPopoverForOrder();
    }
  }, [openTrackPopoverForOrder, setShowAttachmentPicker, setShowLocationPopover, setShowShortLinksPicker, setShowTrackPopover, showTrackPopover]);

  const handleToggleLocationPopover = useCallback(() => {
    setShowTrackPopover(false);
    setShowShortLinksPicker(false);
    setShowAttachmentPicker(false);
    setShowLocationPopover((prev) => !prev);
  }, [setShowAttachmentPicker, setShowLocationPopover, setShowShortLinksPicker, setShowTrackPopover]);

  const handleToggleShortLinksPicker = useCallback(() => {
    setShowTrackPopover(false);
    setShowAttachmentPicker(false);
    setShowLocationPopover(false);
    setShowShortLinksPicker((prev) => !prev);
  }, [setShowAttachmentPicker, setShowLocationPopover, setShowShortLinksPicker, setShowTrackPopover]);

  const handleOpenQuickRepliesModalCb = useCallback(
    () => setShowQuickRepliesModal(true),
    [setShowQuickRepliesModal]
  );

  const handleTranslateDraftCb = useCallback(
    () => void handleTranslateDraftInComposer(),
    [handleTranslateDraftInComposer]
  );

  const handleTakeOverChatCb = useCallback(
    () => void handleTakeOverChat(),
    [handleTakeOverChat]
  );

  const handleMarkPendingCallbackDoneCb = useCallback(
    () => void markPendingCallbackDone(),
    [markPendingCallbackDone]
  );

  const handleMarkTaskDoneCb = useMemo(
    () => (onMarkTaskDone ? (id: string) => void onMarkTaskDone(id) : undefined),
    [onMarkTaskDone]
  );
  const handleSnoozeTaskCb = useMemo(
    () => (onSnoozeTask ? (id: string, mins: number) => void onSnoozeTask(id, mins) : undefined),
    [onSnoozeTask]
  );
  const handleSendTaskNowCb = useMemo(
    () => (onSendTaskNow ? (id: string) => void onSendTaskNow(id) : undefined),
    [onSendTaskNow]
  );
  const handleCancelTaskCb = useMemo(
    () => (onCancelTask ? (id: string) => void onCancelTask(id) : undefined),
    [onCancelTask]
  );

  const chatSearchMatches = useMemo(() => {
    const q = chatSearchQuery.trim().toLowerCase();
    if (!q) return [];
    return messages.filter((m) =>
      String(m.body || "").toLowerCase().includes(q)
    );
  }, [messages, chatSearchQuery]);

  const searchHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (searchHighlightTimerRef.current) {
        clearTimeout(searchHighlightTimerRef.current);
        searchHighlightTimerRef.current = null;
      }
    };
  }, []);

  const jumpToSearchMatch = useCallback(
    (idx: number) => {
      if (chatSearchMatches.length === 0) return;
      const safeIdx =
        ((idx % chatSearchMatches.length) + chatSearchMatches.length) %
        chatSearchMatches.length;
      setChatSearchIdx(safeIdx);
      const target = chatSearchMatches[safeIdx];
      if (target) {
        timelineScrollRef.current?.(target.id);
        useInboxStore.getState().setHighlightedMsgId(target.id);
        if (searchHighlightTimerRef.current) {
          clearTimeout(searchHighlightTimerRef.current);
        }
        searchHighlightTimerRef.current = setTimeout(() => {
          useInboxStore.getState().setHighlightedMsgId(null);
        }, 2600);
      }
    },
    [chatSearchMatches, timelineScrollRef]
  );

  const handleStageIncomingFiles = useCallback(
    async (incoming: File[]) => {
      const files = incoming.filter(Boolean);
      if (!activeConv || files.length === 0) return;
      if (!isAssignedToCurrentUser) {
        showToast("Take over this chat first to attach files.");
        return;
      }
      const startConvId = activeConv.id;
      const currentComposerMode = useInboxStore.getState().composerMode;
      const switchedToNote = !windowOpen;
      const uploaded: StagedComposerAttachment[] = [];
      try {
        for (let i = 0; i < files.length; i += 1) {
          const file = files[i];
          setDroppingFileName(
            files.length > 1
              ? `${file.name || "file"} (${i + 1}/${files.length})`
              : file.name || "file"
          );
          const res = await uploadChatFileToStage(file);
          if (!res.ok) {
            showToast(res.error);
            continue;
          }
          uploaded.push(res.attachment);
        }
        if (uploaded.length === 0) return;
        const currentSelectedId = useInboxStore.getState().selectedId;
        if (currentSelectedId !== startConvId) {
          useInboxStore.getState().addStagedAttachmentsForConv(startConvId, uploaded);
          showToast(
            uploaded.length === 1
              ? `Attached ${uploaded[0].fileName} to previous chat.`
              : `Attached ${uploaded.length} files to previous chat.`
          );
          return;
        }
        if (addStagedAttachments) {
          addStagedAttachments(uploaded);
        } else {
          setStagedAttachment(uploaded[0]);
        }
        setComposerMode(switchedToNote ? "NOTE" : currentComposerMode === "TEMPLATE" ? "REPLY" : currentComposerMode);
        showToast(
          switchedToNote
            ? `Attached ${uploaded[0].fileName} to private team note. Press Enter to post.`
            : uploaded.length === 1
            ? `Attached ${uploaded[0].fileName}. Press Enter to send.`
            : `Attached ${uploaded.length} files. Press Enter to send.`
        );
        setTimeout(() => composerInputRef.current?.focus(), 20);
      } catch {
        showToast("Could not upload file right now.");
      } finally {
        setDroppingFileName(null);
      }
    },
    [
      activeConv,
      addStagedAttachments,
      composerInputRef,
      isAssignedToCurrentUser,
      setComposerMode,
      setStagedAttachment,
      showToast,
      windowOpen,
    ]
  );

  // Allow Ctrl+V paste of images/files anywhere in the active chat pane & Ctrl+F in-chat search
  useEffect(() => {
    if (!activeConv || isMyLeadsSelected) return;
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        e.preventDefault();
        setChatSearchOpen(true);
        setTimeout(() => chatSearchInputRef.current?.focus(), 20);
      } else if (e.key === "Escape" && chatSearchOpen) {
        setChatSearchOpen(false);
        setChatSearchQuery("");
      }
    };
    const onWindowPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target === composerInputRef.current ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA")
      ) {
        return;
      }
      const files = extractFilesFromClipboard(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      void handleStageIncomingFiles(files);
    };
    window.addEventListener("keydown", onWindowKeyDown);
    window.addEventListener("paste", onWindowPaste);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown);
      window.removeEventListener("paste", onWindowPaste);
    };
  }, [
    activeConv,
    chatSearchOpen,
    composerInputRef,
    handleStageIncomingFiles,
    isMyLeadsSelected,
  ]);

  if (isMyLeadsSelected) {
    return (
      <MyLeadsChatWindow
        leads={myLeads}
        loading={myLeadsLoading}
        error={myLeadsError}
        isAdminOrSuperadmin={isAdminOrSuperadmin}
        scopeAll={myLeadsScopeAll}
        staffList={staffList}
        currentUserId={currentUserId}
        onToggleScopeAll={onToggleMyLeadsScopeAll}
        onRefresh={onRefreshMyLeads}
        onOpenChat={onOpenLeadChat}
        onOpenNewChatWithPhone={handleOpenNewChatWithPhone}
        onUpdateLeadStatus={onUpdateLeadStatus}
        onForwardLead={onForwardLead}
        onMobileBack={onMobileBackToList}
      />
    );
  }

  return (
    <div
      onDragEnter={(e) => {
        if (!activeConv || !e.dataTransfer?.types?.includes("Files")) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragOver(true);
      }}
      onDragOver={(e) => {
        if (!activeConv || !e.dataTransfer?.types?.includes("Files")) return;
        e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!activeConv) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragOver(false);
      }}
      onDrop={(e) => {
        if (!activeConv) return;
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragOver(false);
        const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
        if (dropped.length > 0) void handleStageIncomingFiles(dropped);
      }}
      className={`${
        mobilePane === "CHAT" ? "flex w-full" : "hidden"
      } lg:flex flex-1 min-w-0 flex-col bg-[#efeae2] relative`}
    >
      {(dragOver || droppingFileName) && activeConv && (
        <div className="cc-backdrop-in absolute inset-0 z-40 bg-[#00a884]/12 backdrop-blur-[1px] flex items-center justify-center p-6 pointer-events-none">
          {droppingFileName ? (
            <UploadCard
              fileName={droppingFileName}
              subtitle="Uploading dropped file to attach..."
              mediaType="FILE"
              status="uploading"
              className="w-full max-w-sm shadow-xl"
            />
          ) : (
            <div
              data-dragging="true"
              className="cc-reveal-zone bg-white/95 border-2 border-dashed border-[#00a884] rounded-2xl px-8 py-6 text-center shadow-xl space-y-2 max-w-sm"
            >
              <div className="mx-auto w-12 h-12 rounded-xl bg-[#008069] text-white flex items-center justify-center shadow-sm">
                <Upload className="w-6 h-6" />
              </div>
              <p className="font-display text-base font-bold text-[#111b21]">
                Drop photo, PDF, or file to attach
              </p>
              <p className="text-xs text-[#54656f]">
                Supports images, videos, PDFs, Office &amp; design files up to 64 MB
              </p>
            </div>
          )}
        </div>
      )}
      {!detail || !activeConv ? (
        selectedId && syncingThread ? (
          <>
            <header className="h-[60px] px-3 sm:px-4 cc-chrome-glass border-b border-[#d1d7db] flex items-center justify-between gap-2.5 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                {selectedThreadSummary ? (
                  <>
                    {selectedThreadSummary.assignedStaffId === "ACRIO" &&
                    selectedThreadSummary.status !== "RESOLVED" ? (
                      <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#e8f5f0] border border-[#008069]/25 flex items-center justify-center shrink-0">
                        <AiThinkingOrb
                          state="breathing"
                          size={32}
                          theme="light"
                          paused
                          label="Handled by ACRIO AI"
                        />
                      </div>
                    ) : (
                      <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#dfe5e7] text-[#3b4a54] flex items-center justify-center text-xs font-semibold shrink-0">
                        {getInitials(selectedThreadSummary.customerName)}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <h2 className="font-display text-[15px] sm:text-[16px] font-semibold tracking-tight text-[#111b21] truncate">
                        {selectedThreadSummary.customerName}
                      </h2>
                      <div className="flex items-center gap-1.5 text-[11.5px] text-[#54656f] truncate">
                        <span className="truncate">
                          {selectedThreadSummary.customerPhone}
                        </span>
                        <span className="text-[#d1d7db]">•</span>
                        <span className="inline-flex items-center gap-1 text-[#008069] font-medium shrink-0">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Loading messages...
                        </span>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <SkeletonBlock className="w-9 h-9 sm:w-10 sm:h-10 rounded-full shrink-0" />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <SkeletonBlock className="h-3.5 w-36 rounded-full" />
                      <SkeletonBlock className="h-2.5 w-48 rounded-full" delayMs={60} />
                    </div>
                  </>
                )}
              </div>
              <div className="hidden sm:flex items-center gap-2 shrink-0">
                <SkeletonBlock className="h-7 w-20 rounded-md" />
                <SkeletonBlock className="h-7 w-7 rounded-full" delayMs={60} />
              </div>
            </header>

            <div
              style={CLASSIC_CONCEPTS_CHAT_WALLPAPER_STYLE}
              className="flex-1 min-h-0 overflow-hidden"
            >
              <ChatMessagesSkeleton />
            </div>

            <div
              aria-hidden="true"
              className="px-3 sm:px-4 py-2.5 bg-[#f0f2f5] border-t border-[#d1d7db] flex items-center gap-2.5 shrink-0"
            >
              <SkeletonBlock className="w-8 h-8 rounded-full shrink-0" />
              <div className="flex-1 h-[42px] rounded-xl bg-white/90 border border-[#d1d7db]/80 px-3.5 flex items-center">
                <SkeletonBlock className="h-2.5 w-40 rounded-full" />
              </div>
              <SkeletonBlock className="w-9 h-9 rounded-full shrink-0" delayMs={60} />
            </div>
          </>
        ) : (
          <div
            style={CLASSIC_CONCEPTS_CHAT_WALLPAPER_STYLE}
            className="flex-1 flex flex-col justify-center overflow-y-auto"
          >
            {selectedId && detailError ? (
              <div className="p-8 max-w-md mx-auto w-full">
                <ElementErrorState
                  title="Could not load chat messages"
                  message={detailError}
                  onRetry={() => void fetchAndCacheDetail(selectedId, true)}
                  retrying={syncingThread}
                />
              </div>
            ) : (
              emptyChatSlot ?? (
                <div className="p-8 text-center flex justify-center">
                  <div className="bg-white/95 border border-[#d1d7db] rounded-xl p-6 max-w-sm shadow-xs space-y-2.5">
                    <div className="mx-auto w-12 h-12 rounded-full bg-[#e7fce3] flex items-center justify-center text-[#00a884]">
                      <WhatsAppLogoIcon size={24} />
                    </div>
                    <h2 className="font-display text-lg font-bold tracking-tight text-[#111b21]">
                      Classic Concepts WhatsApp Desk
                    </h2>
                    <p className="text-[13px] leading-relaxed text-[#54656f]">
                      Select any customer chat on the left. New enquiries are
                      handled automatically by ACRIO first and connected to Sales
                      Team whenever human help is needed.
                    </p>
                  </div>
                </div>
              )
            )}
          </div>
        )
      ) : (
        <>
          <InboxChatHeader
            detail={detail}
            messages={messages}
            nowMs={nowMs}
            effectiveWindowExpiresAt={effectiveWindowExpiresAt}
            onMobileBack={onMobileBackToList}
            syncingThread={syncingThread}
            isAcrioHandling={isAcrioHandling}
            hasUnreadOutboundByCustomer={hasUnreadOutboundByCustomer}
            summarizingChat={summarizingChat}
            takingOver={takingOver}
            onGenerateSummary={() => void handleGenerateSummary()}
            onTakeOverChat={() => void handleTakeOverChat()}
            onSmartAssignSalesP0={() => void handleSmartAssignSalesP0()}
            onOpenAssignModal={onOpenAssignModal}
            onOpenResolveModal={onOpenResolveModal}
            onReopen={() => void handleReopen()}
            onReturnToAcrio={() => void handleReturnToAcrio()}
            onSimulateCustomerRead={() => void handleSimulateCustomerRead()}
            onTogglePinChat={
              handleTogglePinChat && activeConv
                ? (nextPinned) => void handleTogglePinChat(activeConv.id, nextPinned)
                : undefined
            }
            onMarkUnread={
              handleMarkUnread && activeConv
                ? () => void handleMarkUnread(activeConv.id)
                : undefined
            }
            onToggleSearch={() => {
              setChatSearchOpen((prev) => {
                const next = !prev;
                if (next) {
                  setTimeout(() => chatSearchInputRef.current?.focus(), 20);
                } else {
                  setChatSearchQuery("");
                }
                return next;
              });
            }}
            onCopyToast={showToast}
          />

          {chatSearchOpen && (
            <div className="h-11 px-3 sm:px-4 bg-white border-b border-[#d1d7db] flex items-center gap-2 shrink-0">
              <Search className="w-4 h-4 text-[#54656f] shrink-0" />
              <input
                ref={chatSearchInputRef}
                type="text"
                value={chatSearchQuery}
                onChange={(e) => {
                  setChatSearchQuery(e.target.value);
                  setChatSearchIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    jumpToSearchMatch(e.shiftKey ? chatSearchIdx - 1 : chatSearchIdx + 1);
                  } else if (e.key === "Escape") {
                    setChatSearchOpen(false);
                    setChatSearchQuery("");
                  }
                }}
                placeholder="Search messages in this chat..."
                aria-label="Search messages in this chat"
                className="flex-1 min-w-0 text-xs sm:text-sm text-[#111b21] placeholder:text-[#667781] focus:outline-none focus:ring-2 focus:ring-[#008069]/35 rounded-md px-2 py-1 bg-transparent"
              />
              {chatSearchQuery.trim() && (
                <span className="text-[11px] font-mono text-[#54656f] tabular-nums shrink-0">
                  {chatSearchMatches.length > 0
                    ? `${Math.min(chatSearchIdx + 1, chatSearchMatches.length)} / ${chatSearchMatches.length}`
                    : "0 matches"}
                </span>
              )}
              <button
                type="button"
                disabled={chatSearchMatches.length === 0}
                onClick={() => jumpToSearchMatch(chatSearchIdx - 1)}
                title="Previous match"
                aria-label="Previous match"
                className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded-full hover:bg-[#f0f2f5] text-[#54656f] disabled:opacity-35 inline-flex items-center justify-center cursor-pointer"
              >
                <ChevronUp className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={chatSearchMatches.length === 0}
                onClick={() => jumpToSearchMatch(chatSearchIdx + 1)}
                title="Next match"
                aria-label="Next match"
                className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded-full hover:bg-[#f0f2f5] text-[#54656f] disabled:opacity-35 inline-flex items-center justify-center cursor-pointer"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setChatSearchOpen(false);
                  setChatSearchQuery("");
                }}
                aria-label="Close chat search"
                className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded-full hover:bg-[#f0f2f5] text-[#54656f] inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <MessageTimeline
            conversationId={activeConv.id}
            messages={messages}
            conversationStatus={activeConv.status}
            resolvedByName={activeConv.resolvedByName || null}
            resolutionSummary={activeConv.resolutionSummary || null}
            hasOlderMessages={Boolean(detail.hasOlderMessages)}
            loadingOlderMessages={loadingOlderMessages}
            onLoadOlderMessages={handleLoadOlderMessages}
            nowMs={nowMs}
            windowOpen={windowOpen}
            staffList={staffList}
            teamPhotos={teamPhotos}
            isAssignedToCurrentUser={isAssignedToCurrentUser}
            highlightedMsgId={highlightedMsgId}
            acrioActionBusyId={acrioActionBusyId}
            pendingAcrioCard={pendingAcrioCard}
            otherViewers={otherViewers}
            onStartReplyToMessage={startReplyToMessage}
            onStartNoteReplyToMessage={handleStartNoteReplyToMessage}
            onJumpToQuotedMessage={jumpToQuotedMessage}
            onOpenMediaPreview={setPreviewMedia}
            onOpenNewChatWithPhone={handleOpenNewChatWithPhone}
            onCopyToast={showToast}
            onSendNoteInChat={handleSendNoteInChatCb}
            onMoveNoteToReplyBox={handleMoveNoteToReplyBox}
            sharedMediaVault={detail.sharedMediaVault}
            onStageAttachmentsToReply={handleStageAttachmentsToReply}
            onInsertTextToReply={handleInsertTextToReply}
            onConfirmAcrioAction={handleConfirmAcrioActionCb}
            onUploadCompanyDocForNote={handleUploadCompanyDocForNoteCb}
            onUseSuggestedReply={handleUseSuggestedReply}
            onReopen={handleReopenCb}
            templates={templates}
            customerContext={customerContext}
            onSendReadyTemplate={sendTemplateMessage}
            onOpenTemplateDialog={handleOpenTemplateDialogCb}
            onRetryFailedMessage={onRetryFailedMessage}
            translationsByMsgId={translationsByMsgId}
            attachmentTranslationsByMsgId={attachmentTranslationsByMsgId}
            translatingMsgIds={translatingMsgIds}
            onTranslateMessage={handleTranslateMessageCb}
            transcribingVoiceMsgIds={transcribingVoiceMsgIds}
            onTranscribeVoiceNote={handleTranscribeVoiceNoteCb}
            extractingSpecMsgIds={extractingSpecMsgIds}
            onExtractMediaSpecs={handleExtractMediaSpecsCb}
            onCorrectAcrioMessage={onCorrectAcrioMessage}
            unreadCountOnOpen={unreadCountOnOpen}
            scrollTargetRef={timelineScrollRef}
          />

          <InboxComposerPopoversSlot
            detail={detail}
            showAttachmentPicker={showAttachmentPicker}
            setShowAttachmentPicker={setShowAttachmentPicker}
            showTrackPopover={showTrackPopover}
            setShowTrackPopover={setShowTrackPopover}
            showLocationPopover={showLocationPopover}
            setShowLocationPopover={setShowLocationPopover}
            showShortLinksPicker={showShortLinksPicker}
            setShowShortLinksPicker={setShowShortLinksPicker}
            setReplyText={setReplyText}
            setStagedAttachment={setStagedAttachment}
            addStagedAttachments={addStagedAttachments}
            composerMode={composerMode}
            setComposerMode={setComposerMode}
            windowOpen={windowOpen}
            composerInputRef={composerInputRef}
            executeComposerSend={executeComposerSend}
            showToast={showToast}
            trackOrderId={trackOrderId}
            setTrackOrderId={setTrackOrderId}
            trackBrand={trackBrand}
            setTrackBrand={setTrackBrand}
            trackProviderKey={trackProviderKey}
            setTrackProviderKey={setTrackProviderKey}
            trackAwbNumber={trackAwbNumber}
            setTrackAwbNumber={setTrackAwbNumber}
            trackProviderUrl={trackProviderUrl}
            setTrackProviderUrl={setTrackProviderUrl}
            trackButtonLabel={trackButtonLabel}
            setTrackButtonLabel={setTrackButtonLabel}
            trackMessageText={trackMessageText}
            setTrackMessageText={setTrackMessageText}
            sendingTrackBtn={sendingTrackBtn}
            openTrackPopoverForOrder={openTrackPopoverForOrder}
            handleSendOrderTracking={handleSendOrderTracking}
            appendToComposer={appendToComposer}
            resolveActiveVerifiedLocation={resolveActiveVerifiedLocation}
            buildVerifiedLocationMessageText={buildVerifiedLocationMessageText}
            sendingLocationPin={sendingLocationPin}
            handleSendVerifiedLocationNow={handleSendVerifiedLocationNow}
          />

          <InboxComposer
            detail={detail}
            staffList={staffList}
            isAssignedToCurrentUser={isAssignedToCurrentUser}
            isAcrioHandling={isAcrioHandling}
            composerMode={composerMode}
            setComposerMode={setComposerMode}
            windowOpen={windowOpen}
            setReplyText={setReplyText}
            replyingTo={replyingTo}
            setReplyingTo={setReplyingTo}
            stagedAttachment={stagedAttachment}
            stagedAttachments={stagedAttachments}
            setStagedAttachment={setStagedAttachment}
            onAddStagedAttachments={addStagedAttachments}
            onRemoveStagedAttachmentAt={removeStagedAttachmentAt}
            composerInputRef={composerInputRef}
            allQuickReplies={allQuickReplies}
            showAttachmentPicker={showAttachmentPicker}
            showTrackPopover={showTrackPopover}
            showLocationPopover={showLocationPopover}
            showShortLinksPicker={showShortLinksPicker}
            showNoteForNonOwner={showNoteForNonOwner}
            setShowNoteForNonOwner={setShowNoteForNonOwner}
            takingOver={takingOver}
            pendingCallback={pendingCallback}
            onMarkPendingCallbackDone={handleMarkPendingCallbackDoneCb}
            pendingTasks={pendingTasks}
            onMarkTaskDone={handleMarkTaskDoneCb}
            onSnoozeTask={handleSnoozeTaskCb}
            onSendTaskNow={handleSendTaskNowCb}
            onCancelTask={handleCancelTaskCb}
            onScheduleReplyMessage={onScheduleReplyMessage}
            onTakeOverChat={handleTakeOverChatCb}
            onToggleAttachmentPicker={handleToggleAttachmentPicker}
            onToggleTrackPopover={handleToggleTrackPopover}
            onToggleLocationPopover={handleToggleLocationPopover}
            onToggleShortLinksPicker={handleToggleShortLinksPicker}
            onOpenTemplateDialog={handleOpenTemplateDialogCb}
            onOpenQuickRepliesModal={handleOpenQuickRepliesModalCb}
            onJumpToQuotedMessage={jumpToQuotedMessage}
            onMoveDraftToNote={moveDraftToNote}
            customerLanguage={effectiveTargetLanguage}
            onSelectTargetLanguage={setManualTargetLanguage}
            translatingDraft={translatingDraft}
            onTranslateDraft={handleTranslateDraftCb}
            onTypingActivity={reportTypingActivity}
            onSubmit={handleComposerSubmit}
            onShowToast={showToast}
          />
        </>
      )}
    </div>
  );
});
