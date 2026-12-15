"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Badge } from "@astryxdesign/core/Badge";
import type {
  StaffTaskScheduledAction,
  StaffTaskScheduledAttachment,
} from "@cc/database";
import {
  Calculator,
  CheckSquare,
  Clock,
  FileText,
  Languages,
  Link2,
  Loader2,
  Lock,
  MapPin,
  Mic,
  Paperclip,
  Plus,
  SendHorizontal,
  Settings2,
  Smile,
  Square,
  Trash2,
  Truck,
  X,
  Zap,
} from "lucide-react";
import {
  AiThinkingOrb,
  LiveCountdownBadge,
  UploadCard,
  VoiceGlowFrame,
  WhatsAppFormattedText,
} from "@cc/ui";
import { MentionTextarea } from "@/components/MentionTextarea";
import type { StagedComposerAttachment } from "@/components/media-tools/types";
import { getDraftKey, useInboxStore } from "@/lib/inbox-store";
import type {
  ConversationDetailBundle,
  QuotedMessageRef,
  StaffOption,
} from "@/lib/inbox-server-data";
import { ComposerNonOwnerBanner } from "./ComposerNonOwnerBanner";
import { ComposerToolbarAndBars } from "./ComposerToolbarAndBars";
import {
  SUPPORTED_INBOX_LANGUAGES,
  shouldRouteTextAsInternalNote,
  type CustomerDetectedLanguage,
} from "./inbox-helpers";

const QuickQuotePopover = dynamic(
  () => import("./QuickQuotePopover").then((m) => m.QuickQuotePopover),
  { ssr: false }
);

const NON_ENGLISH_LANGUAGES = SUPPORTED_INBOX_LANGUAGES.filter(
  (l) => l.code !== "en"
);

const VoiceRecordingTimer = React.memo(function VoiceRecordingTimer() {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      setSecs((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, []);
  const formatted = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  return (
    <span className="font-mono tabular-nums text-neutral-600">{formatted}</span>
  );
});
import {
  extractFilesFromClipboard,
  uploadChatFileToStage,
} from "./inbox-media-upload";

const QUICK_EMOJIS = [
  "🙏", "👍", "✅", "😊", "👋", "🎉", "❤️",
  "🔥", "📦", "🚚", "📞", "📍", "💰", "📄",
  "⭐", "🤝", "👌", "✨", "📐", "🏭", "⏱️",
  "✔️", "🙌", "💬", "📸", "🛠️", "🧾", "🔔",
];

export type CombinedQuickReplyItem = {
  id?: string;
  cmd: string;
  title: string;
  body: string;
  isCustom?: boolean;
  staffName?: string;
};

export const InboxComposer = React.memo(function InboxComposer({
  detail,
  staffList,
  isAssignedToCurrentUser,
  isAcrioHandling,
  composerMode,
  setComposerMode,
  windowOpen,
  setReplyText,
  replyingTo,
  setReplyingTo,
  stagedAttachment,
  stagedAttachments,
  setStagedAttachment,
  onAddStagedAttachments,
  onRemoveStagedAttachmentAt,
  composerInputRef,
  allQuickReplies,
  showAttachmentPicker,
  showTrackPopover,
  showLocationPopover,
  showShortLinksPicker,
  showNoteForNonOwner,
  setShowNoteForNonOwner,
  takingOver,
  pendingCallback,
  onMarkPendingCallbackDone,
  pendingTasks = [],
  onMarkTaskDone,
  onSnoozeTask,
  onSendTaskNow,
  onCancelTask,
  onScheduleReplyMessage,
  onTakeOverChat,
  onToggleAttachmentPicker,
  onToggleTrackPopover,
  onToggleLocationPopover,
  onToggleShortLinksPicker,
  onOpenTemplateDialog,
  onOpenQuickRepliesModal,
  onJumpToQuotedMessage,
  customerLanguage,
  onSelectTargetLanguage,
  translatingDraft,
  onTranslateDraft,
  onTypingActivity,
  onSubmit,
  onShowToast,
}: {
  detail: ConversationDetailBundle;
  staffList: StaffOption[];
  isAssignedToCurrentUser: boolean;
  isAcrioHandling: boolean;
  composerMode: "REPLY" | "TEMPLATE" | "NOTE";
  setComposerMode: (m: "REPLY" | "TEMPLATE" | "NOTE") => void;
  windowOpen: boolean;
  setReplyText: (next: string | ((prev: string) => string)) => void;
  replyingTo: QuotedMessageRef | null;
  setReplyingTo: (ref: QuotedMessageRef | null) => void;
  stagedAttachment: StagedComposerAttachment | null;
  stagedAttachments?: StagedComposerAttachment[];
  setStagedAttachment: (att: StagedComposerAttachment | null) => void;
  onAddStagedAttachments?: (atts: StagedComposerAttachment[]) => void;
  onRemoveStagedAttachmentAt?: (index: number) => void;
  composerInputRef: React.RefObject<HTMLTextAreaElement | null>;
  allQuickReplies: CombinedQuickReplyItem[];
  showAttachmentPicker: boolean;
  showTrackPopover: boolean;
  showLocationPopover: boolean;
  showShortLinksPicker: boolean;
  showNoteForNonOwner: boolean;
  setShowNoteForNonOwner: React.Dispatch<React.SetStateAction<boolean>>;
  takingOver: boolean;
  pendingCallback: {
    id: string;
    slot: string;
    topic: string;
    phone: string;
    assignedStaffId?: string;
    assignedStaffName?: string;
    createdAt?: string;
  } | null;
  onMarkPendingCallbackDone: () => void;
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
  onMarkTaskDone?: (taskId: string) => void;
  onSnoozeTask?: (taskId: string, minutes: number) => void;
  onSendTaskNow?: (taskId: string) => void;
  onCancelTask?: (taskId: string) => void;
  onScheduleReplyMessage?: (params: {
    messageText?: string;
    scheduledAttachment?: StaffTaskScheduledAttachment | null;
    dueAt?: string | null;
    dueText?: string | null;
  }) => Promise<boolean>;
  onTakeOverChat: () => void;
  onToggleAttachmentPicker: () => void;
  onToggleTrackPopover: () => void;
  onToggleLocationPopover: () => void;
  onToggleShortLinksPicker: () => void;
  onOpenTemplateDialog: () => void;
  onOpenQuickRepliesModal: () => void;
  onJumpToQuotedMessage: (quoted: QuotedMessageRef) => void;
  onMoveDraftToNote: (text: string) => void;
  customerLanguage?: CustomerDetectedLanguage | null;
  onSelectTargetLanguage?: (lang: CustomerDetectedLanguage | null) => void;
  translatingDraft?: boolean;
  onTranslateDraft?: () => void;
  onTypingActivity?: () => void;
  onSubmit: (
    e: React.FormEvent,
    modeOverride?: "REPLY" | "TEMPLATE" | "NOTE"
  ) => Promise<boolean | void> | boolean | void;
  onShowToast: (msg: string) => void;
}) {
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [showEmojiMenu, setShowEmojiMenu] = useState(false);
  const [showQuickQuote, setShowQuickQuote] = useState(false);
  const [showLanguagePicker, setShowLanguagePicker] = useState(false);
  const [showSchedulePopover, setShowSchedulePopover] = useState(false);
  const [schedCustomDt, setSchedCustomDt] = useState("");
  const [schedulingBusy, setSchedulingBusy] = useState(false);
  const [uploadingFileName, setUploadingFileName] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordStream, setRecordStream] = useState<MediaStream | null>(null);
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [activeQuickReplyIdx, setActiveQuickReplyIdx] = useState(0);
  const [dismissedQuickReplyFor, setDismissedQuickReplyFor] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingConvIdRef = useRef<string | null>(null);
  const activeConvIdRef = useRef<string>(detail.conversation.id);
  const isMountedRef = useRef(true);
  const recordingGenRef = useRef(0);
  const recordChunksRef = useRef<Blob[]>([]);
  activeConvIdRef.current = detail.conversation.id;

  useEffect(() => {
    setShowQuickQuote(false);
    setShowLanguagePicker(false);
    setShowSchedulePopover(false);
    setDismissedQuickReplyFor(null);
  }, [detail.conversation.id]);

  useEffect(() => {
    if (!showToolsMenu && !showEmojiMenu && !showQuickQuote && !showLanguagePicker && !showSchedulePopover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        setShowToolsMenu(false);
        setShowEmojiMenu(false);
        setShowQuickQuote(false);
        setShowLanguagePicker(false);
        setShowSchedulePopover(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showToolsMenu, showEmojiMenu, showQuickQuote, showLanguagePicker, showSchedulePopover]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      recordingGenRef.current += 1;
      const rec = recorderRef.current;
      if (rec) {
        rec.onstop = () => {
          rec.stream.getTracks().forEach((tr) => tr.stop());
        };
        if (rec.state !== "inactive") {
          rec.stop();
        } else {
          rec.stream.getTracks().forEach((tr) => tr.stop());
        }
      }
      recorderRef.current = null;
      recordingConvIdRef.current = null;
      recordChunksRef.current = [];
    };
  }, []);

  const activeConv = detail.conversation;
  const replyText = useInboxStore(
    (s) => s.draftsByKey[getDraftKey(activeConv.id, s.composerMode)] ?? ""
  );
  const mentionPeople = useMemo(
    () =>
      staffList.map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
      })),
    [staffList]
  );

  const matchingQuickReplies = useMemo(() => {
    if (composerMode !== "REPLY" || !replyText.startsWith("/")) return [];
    const q = replyText.trim().toLowerCase();
    return allQuickReplies.filter(
      (item) =>
        item.cmd.toLowerCase().startsWith(q) ||
        item.title.toLowerCase().includes(q.slice(1))
    );
  }, [composerMode, replyText, allQuickReplies]);

  const visibleQuickReplies =
    dismissedQuickReplyFor === replyText ? [] : matchingQuickReplies;

  useEffect(() => {
    recordingGenRef.current += 1;
    if (
      recording &&
      recordingConvIdRef.current &&
      recordingConvIdRef.current !== activeConv.id
    ) {
      const rec = recorderRef.current;
      if (rec && rec.state !== "inactive") {
        rec.onstop = () => {
          rec.stream.getTracks().forEach((tr) => tr.stop());
        };
        rec.stop();
      }
      recorderRef.current = null;
      recordingConvIdRef.current = null;
      recordChunksRef.current = [];
      setRecordStream(null);
      setRecording(false);
      onShowToast("Voice recording stopped when switching chats.");
    }
  }, [activeConv.id, onShowToast, recording]);

  const effectiveMode: "REPLY" | "TEMPLATE" | "NOTE" =
    !windowOpen && composerMode === "REPLY" ? "TEMPLATE" : composerMode;
  const isAtNote =
    effectiveMode === "NOTE" ||
    shouldRouteTextAsInternalNote(replyText, staffList);

  const selectQuickReplyItem = useCallback(
    (qr: CombinedQuickReplyItem) => {
      setReplyText(qr.body);
      setActiveQuickReplyIdx(0);
      composerInputRef.current?.focus();
      if (qr.id) {
        void fetch("/api/quick-replies", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "increment_usage",
            id: qr.id,
          }),
        }).catch(() => {});
      }
    },
    [composerInputRef, setReplyText]
  );

  const handleUploadAndStageFiles = useCallback(
    async (incomingFiles: File[]) => {
      const files = incomingFiles.filter(Boolean);
      if (files.length === 0) return;
      if (!isAssignedToCurrentUser) {
        onShowToast("Take over this chat first to attach files.");
        return;
      }
      const startConvId = activeConvIdRef.current;
      const switchedToNote = !windowOpen && !isAtNote;
      const uploaded: StagedComposerAttachment[] = [];
      try {
        for (let i = 0; i < files.length; i += 1) {
          if (!isMountedRef.current || activeConvIdRef.current !== startConvId) {
            return;
          }
          const file = files[i];
          setUploadingFileName(
            files.length > 1
              ? `${file.name || "file"} (${i + 1}/${files.length})`
              : file.name || "file"
          );
          const res = await uploadChatFileToStage(file);
          if (!res.ok) {
            if (activeConvIdRef.current === startConvId) {
              onShowToast(res.error);
            }
            continue;
          }
          uploaded.push(res.attachment);
        }
        if (uploaded.length === 0) return;
        if (!isMountedRef.current || activeConvIdRef.current !== startConvId) {
          useInboxStore.getState().addStagedAttachmentsForConv(startConvId, uploaded);
          onShowToast(
            `Uploaded ${uploaded.length} file${uploaded.length === 1 ? "" : "s"} to the previous chat draft.`
          );
          return;
        }
        if (onAddStagedAttachments && (uploaded.length > 1 || stagedAttachment)) {
          onAddStagedAttachments(uploaded);
        } else {
          setStagedAttachment(uploaded[0]);
        }
        if (switchedToNote) {
          setComposerMode("NOTE");
          onShowToast(
            `Attached ${uploaded[0].fileName} to private team note. Press Enter to post.`
          );
        } else {
          if (windowOpen && effectiveMode === "TEMPLATE") {
            setComposerMode("REPLY");
          }
          onShowToast(
            uploaded.length === 1
              ? `Attached ${uploaded[0].fileName}. Press Enter to send.`
              : `Attached ${uploaded.length} files. Press Enter to send.`
          );
        }
        setTimeout(() => composerInputRef.current?.focus(), 20);
      } catch {
        onShowToast("Could not upload file right now.");
      } finally {
        setUploadingFileName(null);
      }
    },
    [
      composerInputRef,
      effectiveMode,
      isAssignedToCurrentUser,
      isAtNote,
      onAddStagedAttachments,
      onShowToast,
      setComposerMode,
      setStagedAttachment,
      stagedAttachment,
      windowOpen,
    ]
  );

  const handleUploadAndStageFile = useCallback(
    async (file: File) => {
      await handleUploadAndStageFiles([file]);
    },
    [handleUploadAndStageFiles]
  );

  const handlePasteFiles = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const files = extractFilesFromClipboard(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      void handleUploadAndStageFiles(files);
    },
    [handleUploadAndStageFiles]
  );

  const insertEmojiAtCursor = (emoji: string) => {
    const el = composerInputRef.current;
    if (!el) {
      setReplyText((prev) => `${prev}${emoji}`);
      return;
    }
    const start = el.selectionStart ?? replyText.length;
    const end = el.selectionEnd ?? replyText.length;
    const next = `${replyText.slice(0, start)}${emoji}${replyText.slice(end)}`;
    setReplyText(next);
    const pos = start + emoji.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };

  const startVoiceRecording = async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      onShowToast("Voice recording is not supported in this browser.");
      return;
    }
    const startConvId = activeConv.id;
    const myGen = ++recordingGenRef.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (
        !isMountedRef.current ||
        activeConvIdRef.current !== startConvId ||
        recordingGenRef.current !== myGen
      ) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      const preferredMime = MediaRecorder.isTypeSupported("audio/ogg;codecs=opus")
        ? "audio/ogg;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "";
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      recordChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recordChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        if (isMountedRef.current) setRecordStream(null);
      };
      recorderRef.current = recorder;
      recordingConvIdRef.current = startConvId;
      recorder.start();
      setRecordStream(stream);
      setRecording(true);
    } catch {
      onShowToast("Allow microphone access to record a voice note.");
    }
  };

  const cancelVoiceRecording = () => {
    recordingGenRef.current += 1;
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.onstop = () => {
        rec.stream.getTracks().forEach((tr) => tr.stop());
      };
      rec.stop();
    }
    recorderRef.current = null;
    recordingConvIdRef.current = null;
    recordChunksRef.current = [];
    setRecordStream(null);
    setRecording(false);
  };

  const finishVoiceRecording = () => {
    const rec = recorderRef.current;
    const targetConvId = recordingConvIdRef.current;
    if (!rec || rec.state === "inactive") {
      setRecordStream(null);
      setRecording(false);
      return;
    }
    rec.onstop = () => {
      rec.stream.getTracks().forEach((tr) => tr.stop());
      const mime = rec.mimeType || "audio/mp4";
      const lowMime = mime.toLowerCase();
      const ext = lowMime.includes("ogg")
        ? "ogg"
        : lowMime.includes("mp4") || lowMime.includes("m4a")
        ? "m4a"
        : lowMime.includes("webm")
        ? "webm"
        : "ogg";
      const blob = new Blob(recordChunksRef.current, { type: mime });
      recordChunksRef.current = [];
      if (
        !isMountedRef.current ||
        !targetConvId ||
        activeConvIdRef.current !== targetConvId
      ) {
        return;
      }
      if (blob.size > 0) {
        const file = new File([blob], `voice-note-${Date.now()}.${ext}`, {
          type: mime,
        });
        setUploadingVoice(true);
        void handleUploadAndStageFile(file).finally(() => {
          if (isMountedRef.current) setUploadingVoice(false);
        });
      }
    };
    rec.stop();
    recorderRef.current = null;
    recordingConvIdRef.current = null;
    setRecordStream(null);
    setRecording(false);
  };

  const canSend =
    Boolean(replyText.trim()) ||
    Boolean(
      (effectiveMode === "REPLY" || isAtNote) &&
        (stagedAttachment || (stagedAttachments && stagedAttachments.length > 0))
    );

  return (
    <>
      {(pendingTasks.length > 0 || pendingCallback) && (
        <div className="max-h-36 sm:max-h-44 overflow-y-auto scroll-contain shrink-0">
          {pendingTasks.length > 0 && (
            <div className="px-4 py-2.5 bg-[#f4fbf8] border-t border-[#008069]/25 space-y-2 text-xs">
              {pendingTasks.map((tsk) => {
                const hasAttachment = Boolean(tsk.scheduledAttachment?.url);
                const isCrmAction = Boolean(
                  tsk.scheduledAction?.type &&
                    !hasAttachment &&
                    !tsk.scheduledMessageText?.trim()
                );
                const isAutoScheduled =
                  Boolean(tsk.scheduledAction?.type) ||
                  (Boolean(tsk.autoSendToClient) &&
                    Boolean(tsk.scheduledMessageText?.trim() || hasAttachment));
                const isOverdue =
                  Boolean(tsk.dueAt) &&
                  !Number.isNaN(Date.parse(tsk.dueAt!)) &&
                  Date.parse(tsk.dueAt!) < Date.now();
                return (
                  <div
                    key={tsk.id}
                    className="rounded-lg bg-white border border-[#008069]/25 px-3 py-2 space-y-1.5 shadow-2xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 flex-1">
                        <span className="inline-flex items-center gap-1 font-semibold text-[#008069] shrink-0">
                          {isAutoScheduled ? (
                            <Clock className="w-3.5 h-3.5" />
                          ) : (
                            <CheckSquare className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {isCrmAction
                              ? "Scheduled action"
                              : hasAttachment
                              ? "Scheduled file"
                              : isAutoScheduled
                              ? "Scheduled message"
                              : "Task"}
                          </span>
                        </span>
                        <span className="font-semibold text-[#111b21] truncate max-w-full">
                          {tsk.title}
                        </span>
                        {tsk.dueAt && (
                          <LiveCountdownBadge
                            targetIso={tsk.dueAt}
                            prefix={
                              isCrmAction
                                ? "Runs in"
                                : isAutoScheduled
                                ? "Sends in"
                                : "Due in"
                            }
                            dueNowLabel={
                              isCrmAction
                                ? "Running now..."
                                : isAutoScheduled
                                ? "Sending now..."
                                : "Due now"
                            }
                            overduePrefix="Overdue by"
                            mode={isAutoScheduled ? "sending" : "due"}
                          />
                        )}
                        {tsk.dueLabel && (
                          <span
                            className={`px-2 py-0.5 rounded-md text-[11px] font-medium shrink-0 ${
                              isOverdue && !isAutoScheduled
                                ? "bg-rose-50 text-rose-800 border border-rose-200"
                                : "bg-neutral-100 text-[#54656f]"
                            }`}
                          >
                            {tsk.dueLabel}
                          </span>
                        )}
                        {tsk.assignedStaffName && (
                          <span className="px-2 py-0.5 rounded-md bg-neutral-50 border border-neutral-200 text-[#54656f] text-[11px] font-medium shrink-0">
                            {tsk.assignedStaffName.split(" ")[0]}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isAutoScheduled && onSendTaskNow && (
                          <button
                            type="button"
                            onClick={() => onSendTaskNow(tsk.id)}
                            className="cc-press cc-btn cc-btn-sm cc-btn-primary text-[11px] cursor-pointer"
                          >
                            {isCrmAction ? "Run Now" : "Send Now"}
                          </button>
                        )}
                        {onSnoozeTask && (
                          <button
                            type="button"
                            onClick={() => onSnoozeTask(tsk.id, 60)}
                            title="Move scheduled time ahead by 1 hour"
                            className="cc-press cc-btn cc-btn-sm cc-btn-secondary text-[11px] cursor-pointer"
                          >
                            +1h
                          </button>
                        )}
                        {isAutoScheduled && onCancelTask ? (
                          <button
                            type="button"
                            onClick={() => onCancelTask(tsk.id)}
                            className="cc-press cc-btn cc-btn-sm bg-white border border-neutral-300 hover:bg-rose-50 hover:text-rose-700 text-[#54656f] text-[11px] font-semibold cursor-pointer"
                          >
                            Cancel
                          </button>
                        ) : (
                          onMarkTaskDone && (
                            <button
                              type="button"
                              onClick={() => onMarkTaskDone(tsk.id)}
                              className="cc-press cc-btn cc-btn-sm cc-btn-primary text-[11px] cursor-pointer"
                            >
                              Mark Done
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    {tsk.scheduledAttachment?.url && (
                      <div className="rounded-md bg-neutral-50 border border-neutral-200 px-2.5 py-1.5 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Paperclip className="w-3.5 h-3.5 text-[#008069] shrink-0" />
                          <span className="text-[12px] font-medium text-[#111b21] truncate">
                            {tsk.scheduledAttachment.title ||
                              tsk.scheduledAttachment.fileName ||
                              "Attached file"}
                          </span>
                          {tsk.scheduledAttachment.mediaType && (
                            <span className="px-1.5 py-0.5 rounded bg-neutral-200/70 text-neutral-700 text-[11px] font-semibold shrink-0">
                              {tsk.scheduledAttachment.mediaType === "DOCUMENT" &&
                              (/\.pdf$/i.test(tsk.scheduledAttachment.fileName || "") ||
                                tsk.scheduledAttachment.mimeType === "application/pdf")
                                ? "PDF"
                                : tsk.scheduledAttachment.mediaType}
                            </span>
                          )}
                        </div>
                        <a
                          href={tsk.scheduledAttachment.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] font-semibold text-[#008069] hover:underline shrink-0"
                        >
                          View
                        </a>
                      </div>
                    )}

                    {tsk.scheduledAction?.type && (
                      <div className="rounded-md bg-neutral-50 border border-neutral-200 px-2.5 py-1.5 text-[12px] font-medium text-[#111b21]">
                        {tsk.scheduledAction.label || tsk.title}
                      </div>
                    )}

                    {isAutoScheduled && tsk.scheduledMessageText?.trim() && (
                      <div className="rounded-md bg-neutral-50 border border-neutral-200 px-2.5 py-1.5">
                        <WhatsAppFormattedText
                          text={tsk.scheduledMessageText}
                          className="text-[12px] leading-relaxed text-[#111b21]"
                        />
                      </div>
                    )}

                    {tsk.sendError && (
                      <p className="text-[11px] font-medium text-rose-700">
                        {tsk.sendError}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {pendingCallback && (
            <div className="px-4 py-2 bg-rose-50 border-t border-rose-200 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-rose-950">
              <span className="font-semibold">Callback requested</span>
              {pendingCallback.assignedStaffName && (
                <Badge
                  variant="teal"
                  label={`Assigned to: ${pendingCallback.assignedStaffName}`}
                />
              )}
              <span>
                Wants a call in the <strong>{pendingCallback.slot}</strong>
                {pendingCallback.topic ? ` about ${pendingCallback.topic}` : ""}
              </span>
              <a
                href={`tel:${pendingCallback.phone}`}
                className="font-semibold text-[#008069] hover:underline"
              >
                {pendingCallback.phone}
              </a>
              <button
                type="button"
                onClick={onMarkPendingCallbackDone}
                className="cc-press cc-btn cc-btn-sm cc-btn-primary ml-auto font-semibold cursor-pointer"
              >
                Mark called
              </button>
            </div>
          )}
        </div>
      )}

      {!isAssignedToCurrentUser ? (
        <ComposerNonOwnerBanner
          isAcrioHandling={isAcrioHandling}
          assignedStaffName={activeConv.assignedStaffName}
          assignedTeamName={activeConv.assignedTeamName}
          showNoteForNonOwner={showNoteForNonOwner}
          setShowNoteForNonOwner={setShowNoteForNonOwner}
          setComposerMode={setComposerMode}
          composerMode={composerMode}
          windowOpen={windowOpen}
          takingOver={takingOver}
          onTakeOverChat={onTakeOverChat}
          composerInputRef={composerInputRef}
          staffList={staffList}
          replyText={replyText}
          setReplyText={setReplyText}
          onSubmit={onSubmit}
        />
      ) : (
        <form
          onSubmit={(e) => void onSubmit(e)}
          className={`px-3 sm:px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] border-t border-[#d1d7db] space-y-2 shrink-0 transition-colors duration-150 ${
            isAtNote ? "bg-[#fef9e7]" : "bg-[#f0f2f5]"
          }`}
        >
          <ComposerToolbarAndBars
            composerMode={effectiveMode}
            setComposerMode={setComposerMode}
            windowOpen={windowOpen}
            customLinksCount={detail.customLinks.length}
            stagedAttachment={stagedAttachment}
            stagedAttachments={stagedAttachments}
            setStagedAttachment={setStagedAttachment}
            onRemoveStagedAttachmentAt={onRemoveStagedAttachmentAt}
            showAttachmentPicker={showAttachmentPicker}
            showTrackPopover={showTrackPopover}
            showLocationPopover={showLocationPopover}
            showShortLinksPicker={showShortLinksPicker}
            onToggleAttachmentPicker={onToggleAttachmentPicker}
            onToggleTrackPopover={onToggleTrackPopover}
            onToggleLocationPopover={onToggleLocationPopover}
            onToggleShortLinksPicker={onToggleShortLinksPicker}
            onOpenTemplateDialog={onOpenTemplateDialog}
            onOpenQuickRepliesModal={onOpenQuickRepliesModal}
            setReplyText={setReplyText}
            composerInputRef={composerInputRef}
            replyingTo={replyingTo}
            setReplyingTo={setReplyingTo}
            onJumpToQuotedMessage={onJumpToQuotedMessage}
            matchingQuickReplies={visibleQuickReplies}
            activeQuickReplyIdx={activeQuickReplyIdx}
            onSelectQuickReply={selectQuickReplyItem}
          />

          {uploadingFileName && !uploadingVoice && (
            <UploadCard
              fileName={uploadingFileName}
              subtitle="Uploading file to attach..."
              mediaType="FILE"
              status="uploading"
              compact
            />
          )}

          {!windowOpen && (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-white border border-[#d1d7db] px-3 py-2">
              <p className="text-xs text-[#54656f] truncate flex-1">
                24-hour chat window closed. Send a template to reopen this chat.
              </p>
              <button
                type="button"
                onClick={() => {
                  onOpenTemplateDialog();
                }}
                className="cc-press cc-btn cc-btn-sm cc-btn-primary cursor-pointer shrink-0"
              >
                <FileText className="w-4 h-4" />
                <span>Send Template</span>
              </button>
            </div>
          )}

          {isAtNote && (
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-amber-100/90 border border-amber-300 text-[11.5px] font-medium text-amber-950">
              <span className="inline-flex items-center gap-1.5 truncate">
                <Lock className="w-3 h-3 shrink-0" />
                <span className="truncate">
                  Private team note. Only your team sees this.
                </span>
              </span>
              {effectiveMode === "NOTE" && windowOpen && (
                <button
                  type="button"
                  onClick={() => setComposerMode("REPLY")}
                  className="text-[11px] font-semibold text-amber-900 hover:underline shrink-0 cursor-pointer"
                >
                  Back to chat
                </button>
              )}
            </div>
          )}

          {!isAtNote &&
            windowOpen &&
            customerLanguage &&
            customerLanguage.languageCode !== "en" && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-emerald-50/95 border border-emerald-200 text-[11.5px] text-emerald-950">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <Languages className="w-3.5 h-3.5 text-[#008069] shrink-0" />
                  <span className="truncate">
                    Reply language: <strong>{customerLanguage.languageName}</strong>. Choose{" "}
                    {customerLanguage.languageName} or English when sending.
                  </span>
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {onSelectTargetLanguage && (
                    <select
                      aria-label="Reply translation language"
                      value={customerLanguage.languageCode}
                      onChange={(e) => {
                        const chosen = NON_ENGLISH_LANGUAGES.find(
                          (l) => l.code === e.target.value
                        );
                        if (!chosen) {
                          onSelectTargetLanguage(null);
                          return;
                        }
                        onSelectTargetLanguage({
                          languageCode: chosen.code,
                          languageName: chosen.name,
                          script: chosen.script,
                        });
                      }}
                      className="rounded-md bg-white border border-emerald-300 px-2 py-0.5 text-[11px] font-medium text-neutral-800 cursor-pointer"
                    >
                      {SUPPORTED_INBOX_LANGUAGES.filter((l) => l.code !== "en").map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.name} ({l.nativeLabel})
                        </option>
                      ))}
                    </select>
                  )}
                  {onTranslateDraft && (
                    <button
                      type="button"
                      disabled={translatingDraft || !replyText.trim()}
                      onClick={onTranslateDraft}
                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-white border border-emerald-300 hover:bg-emerald-100/70 disabled:opacity-45 text-[11px] font-semibold text-[#008069] cursor-pointer shrink-0 transition-colors"
                    >
                      {translatingDraft ? (
                        <>
                          <AiThinkingOrb
                            state="connecting"
                            size={20}
                            theme="light"
                            label={`Translating draft to ${customerLanguage.languageName}`}
                          />
                          <span>Translating...</span>
                        </>
                      ) : (
                        <span>Translate draft to {customerLanguage.languageName}</span>
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}

          {recording || uploadingVoice ? (
            <VoiceGlowFrame
              active={recording || uploadingVoice}
              stream={recording ? recordStream : null}
              processing={uploadingVoice && !recording}
              theme="light"
              scale={0.85}
            >
              <div className="rounded-2xl bg-white border border-[#008069]/35 px-3.5 py-2.5 cc-page-in shadow-2xs">
                <div className="relative z-10 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#111b21]">
                    {recording ? (
                      <>
                        <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-pulse" />
                        <span className="text-rose-700">Recording voice note</span>
                        <VoiceRecordingTimer />
                      </>
                    ) : (
                      <>
                        <span className="cc-live-dot" aria-hidden="true" />
                        <span className="text-[#008069]">Attaching voice note...</span>
                      </>
                    )}
                  </div>
                  {recording && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={cancelVoiceRecording}
                        title="Discard voice note"
                        aria-label="Discard voice note"
                        className="cc-press min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-2 rounded-full text-neutral-500 hover:bg-neutral-100 hover:text-rose-700 inline-flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={finishVoiceRecording}
                        title="Attach voice note"
                        className="cc-press cc-btn cc-btn-sm bg-[#008069] hover:bg-[#006b57] text-white text-xs font-semibold cursor-pointer"
                      >
                        <Square className="w-3 h-3 fill-current" />
                        <span>Done</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </VoiceGlowFrame>
          ) : (
            <div className="flex items-end gap-1.5 sm:gap-2 relative">
              <div className="flex items-center gap-0.5 shrink-0 relative">
                <button
                  type="button"
                  onClick={() => {
                    setShowEmojiMenu(false);
                    setShowQuickQuote(false);
                    setShowLanguagePicker(false);
                    setShowToolsMenu((v) => !v);
                  }}
                  title="Attach, template, tracking, location, or quick replies"
                  aria-label="Open chat tools"
                  aria-expanded={showToolsMenu}
                  className={`cc-press w-11 h-11 sm:w-10 sm:h-10 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
                    showToolsMenu
                      ? "bg-[#008069] text-white"
                      : "text-[#54656f] hover:bg-[#e2e7ea]"
                  }`}
                >
                  {showToolsMenu ? (
                    <X className="w-5 h-5" />
                  ) : (
                    <Plus className="w-5 h-5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowToolsMenu(false);
                    setShowQuickQuote(false);
                    setShowLanguagePicker(false);
                    setShowEmojiMenu((v) => !v);
                  }}
                  title="Insert emoji"
                  aria-label="Insert emoji"
                  aria-expanded={showEmojiMenu}
                  className={`cc-press w-11 h-11 sm:w-10 sm:h-10 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
                    showEmojiMenu
                      ? "bg-[#e7fce3] text-[#008069]"
                      : "text-[#54656f] hover:bg-[#e2e7ea]"
                  }`}
                >
                  <Smile className="w-5 h-5" />
                </button>

                {windowOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setShowEmojiMenu(false);
                      setShowQuickQuote(false);
                      setShowLanguagePicker(false);
                      onToggleAttachmentPicker();
                    }}
                    title="Attach photo, video, or PDF (or press Ctrl+V / drag & drop)"
                    aria-label="Attach photo or PDF"
                    className={`cc-press hidden sm:inline-flex w-10 h-10 rounded-full items-center justify-center cursor-pointer transition-colors ${
                      showAttachmentPicker || stagedAttachment
                        ? "bg-[#e7fce3] text-[#008069]"
                        : "text-[#54656f] hover:bg-[#e2e7ea]"
                    }`}
                  >
                    <Paperclip className="w-[18px] h-[18px]" />
                  </button>
                )}

                {windowOpen && effectiveMode !== "NOTE" && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setShowEmojiMenu(false);
                      setShowLanguagePicker(false);
                      setShowQuickQuote((v) => !v);
                    }}
                    title="Quick Quote & GST Calculator"
                    aria-label="Quick Quote & GST Calculator"
                    className={`cc-press hidden sm:inline-flex w-10 h-10 rounded-full items-center justify-center cursor-pointer transition-colors ${
                      showQuickQuote
                        ? "bg-[#e7fce3] text-[#008069]"
                        : "text-[#54656f] hover:bg-[#e2e7ea]"
                    }`}
                  >
                    <Calculator className="w-[18px] h-[18px]" />
                  </button>
                )}

                {windowOpen && effectiveMode !== "NOTE" && onSelectTargetLanguage && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setShowEmojiMenu(false);
                      setShowQuickQuote(false);
                      setShowLanguagePicker((v) => !v);
                    }}
                    title="Translate reply into customer's language"
                    aria-label="Choose reply translation language"
                    aria-expanded={showLanguagePicker}
                    className={`cc-press hidden sm:inline-flex w-10 h-10 rounded-full items-center justify-center cursor-pointer transition-colors ${
                      showLanguagePicker || (customerLanguage && customerLanguage.languageCode !== "en")
                        ? "bg-[#e7fce3] text-[#008069]"
                        : "text-[#54656f] hover:bg-[#e2e7ea]"
                    }`}
                  >
                    <Languages className="w-[18px] h-[18px]" />
                  </button>
                )}

                {showLanguagePicker && onSelectTargetLanguage && (
                  <>
                    <div
                      aria-hidden="true"
                      className="fixed inset-0 z-30"
                      onClick={() => setShowLanguagePicker(false)}
                    />
                    <div
                      role="dialog"
                      aria-modal="true"
                      aria-label="Choose reply translation language"
                      style={{ ["--transform-origin" as string]: "bottom left" }}
                      className="cc-popover-in absolute left-0 bottom-full mb-2 w-72 max-w-[calc(100vw-1rem)] max-h-80 overflow-y-auto rounded-2xl bg-white border border-neutral-200 shadow-xl p-2 z-40"
                    >
                      <div className="px-2 py-1 text-[11px] font-semibold text-neutral-600 border-b border-neutral-100 mb-1">
                        Reply Translation Language
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        {SUPPORTED_INBOX_LANGUAGES.map((lang) => {
                          const isSelected = customerLanguage?.languageCode === lang.code;
                          return (
                            <button
                              key={lang.code}
                              type="button"
                              onClick={() => {
                                if (lang.code === "en") {
                                  onSelectTargetLanguage(null);
                                } else {
                                  onSelectTargetLanguage({
                                    languageCode: lang.code,
                                    languageName: lang.name,
                                    script: lang.script,
                                  });
                                }
                                setShowLanguagePicker(false);
                              }}
                              className={`text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition-colors ${
                                isSelected
                                  ? "bg-[#e7fce3] text-[#008069] font-semibold"
                                  : "hover:bg-[#f0f2f5] text-[#111b21]"
                              }`}
                            >
                              <div className="truncate">{lang.name}</div>
                              <div className="text-[10.5px] text-neutral-500 truncate">
                                {lang.nativeLabel}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                {showQuickQuote && (
                  <QuickQuotePopover
                    customerName={activeConv.customerName}
                    onClose={() => setShowQuickQuote(false)}
                    onInsertEstimate={(formatted) => {
                      setComposerMode("REPLY");
                      setReplyText((prev) =>
                        prev.trim() ? `${prev.trimEnd()}\n\n${formatted}` : formatted
                      );
                      setTimeout(() => composerInputRef.current?.focus(), 20);
                    }}
                  />
                )}

                {showEmojiMenu && (
                  <>
                    <div
                      aria-hidden="true"
                      className="fixed inset-0 z-30"
                      onClick={() => setShowEmojiMenu(false)}
                    />
                    <div
                      role="dialog"
                      aria-modal="true"
                      aria-label="Emoji picker"
                      style={{ ["--transform-origin" as string]: "bottom left" }}
                      className="cc-popover-in absolute left-0 bottom-full mb-2 w-64 max-w-[calc(100vw-1rem)] rounded-2xl bg-white border border-neutral-200 shadow-xl p-2.5 z-40"
                    >
                      <div className="grid grid-cols-7 gap-1">
                        {QUICK_EMOJIS.map((em) => (
                          <button
                            key={em}
                            type="button"
                            aria-label={`Insert emoji ${em}`}
                            onClick={() => {
                              insertEmojiAtCursor(em);
                              setShowEmojiMenu(false);
                            }}
                            className="cc-press h-8 w-8 rounded-lg hover:bg-[#f0f2f5] text-lg flex items-center justify-center cursor-pointer"
                          >
                            {em}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                {showToolsMenu && (
                  <>
                    <div
                      aria-hidden="true"
                      className="fixed inset-0 z-30"
                      onClick={() => setShowToolsMenu(false)}
                    />
                    <div
                      role="dialog"
                      aria-modal="true"
                      aria-label="Chat tools"
                      style={{ ["--transform-origin" as string]: "bottom left" }}
                      className="cc-popover-in absolute left-0 bottom-full mb-2 w-60 max-w-[calc(100vw-1rem)] rounded-2xl bg-white border border-neutral-200/80 shadow-xl p-1.5 z-40 text-xs space-y-0.5"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setShowToolsMenu(false);
                          if (!windowOpen && effectiveMode !== "NOTE") {
                            setComposerMode("NOTE");
                          }
                          onToggleAttachmentPicker();
                        }}
                        className="cc-press w-full text-left px-3 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                      >
                        <Paperclip className="w-4 h-4 text-[#00a884]" />
                        <span>
                          {windowOpen && effectiveMode !== "NOTE"
                            ? "Attach Photo / PDF"
                            : "Attach Photo / PDF to Note"}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setShowToolsMenu(false);
                          setComposerMode("TEMPLATE");
                          onOpenTemplateDialog();
                        }}
                        className="cc-press w-full text-left px-3 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                      >
                        <FileText className="w-4 h-4 text-neutral-600" />
                        <span>Send Template</span>
                      </button>

                      {windowOpen && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowToolsMenu(false);
                            setComposerMode("REPLY");
                            setShowQuickQuote(true);
                          }}
                          className="cc-press w-full text-left px-3 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                        >
                          <Calculator className="w-4 h-4 text-[#00a884]" />
                          <span>Quick Quote &amp; GST Calculator</span>
                        </button>
                      )}

                      {windowOpen && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowToolsMenu(false);
                            onToggleTrackPopover();
                          }}
                          className="cc-press w-full text-left px-3 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                        >
                          <Truck className="w-4 h-4 text-[#00a884]" />
                          <span>Send Order Tracking</span>
                        </button>
                      )}

                      {windowOpen && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowToolsMenu(false);
                            onToggleLocationPopover();
                          }}
                          className="cc-press w-full text-left px-3 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                        >
                          <MapPin className="w-4 h-4 text-[#00a884]" />
                          <span>Share Factory Location</span>
                        </button>
                      )}

                      {windowOpen && detail.customLinks.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowToolsMenu(false);
                            onToggleShortLinksPicker();
                          }}
                          className="cc-press w-full text-left px-3 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                        >
                          <Link2 className="w-4 h-4 text-[#00a884]" />
                          <span>Product Links ({detail.customLinks.length})</span>
                        </button>
                      )}

                      {windowOpen && (
                        <>
                          <div className="my-1 border-t border-neutral-100" />
                          <button
                            type="button"
                            onClick={() => {
                              setShowToolsMenu(false);
                              setComposerMode("REPLY");
                              setReplyText((prev) =>
                                prev.startsWith("/") ? prev : "/"
                              );
                              requestAnimationFrame(() => {
                                const el = composerInputRef.current;
                                if (!el) return;
                                el.focus();
                                const pos = el.value.length;
                                el.setSelectionRange(pos, pos);
                              });
                            }}
                            className="cc-press w-full text-left px-3 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                          >
                            <Zap className="w-4 h-4 text-amber-600" />
                            <span>Quick Replies (/)</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setShowToolsMenu(false);
                              onOpenQuickRepliesModal();
                            }}
                            className="cc-press w-full text-left px-3 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#54656f] cursor-pointer"
                          >
                            <Settings2 className="w-4 h-4" />
                            <span>Manage Quick Replies</span>
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className="flex-1 min-w-0">
                <MentionTextarea
                  textareaRef={composerInputRef}
                  rows={1}
                  autoGrow
                  enabled
                  onPaste={handlePasteFiles}
                  onPickMention={() => {
                    onShowToast(
                      "Tagged with @, so this will save as a private team note."
                    );
                  }}
                  people={mentionPeople}
                  value={replyText}
                  onChange={(v) => {
                    setActiveQuickReplyIdx(0);
                    if (dismissedQuickReplyFor !== null && v !== dismissedQuickReplyFor) {
                      setDismissedQuickReplyFor(null);
                    }
                    setReplyText(v);
                    if (v.trim() && effectiveMode === "REPLY" && onTypingActivity) {
                      onTypingActivity();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (visibleQuickReplies.length > 0) {
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setActiveQuickReplyIdx(
                          (idx) => (idx + 1) % visibleQuickReplies.length
                        );
                        return;
                      }
                      if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setActiveQuickReplyIdx(
                          (idx) =>
                            (idx - 1 + visibleQuickReplies.length) %
                            visibleQuickReplies.length
                        );
                        return;
                      }
                      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                        e.preventDefault();
                        const chosen =
                          visibleQuickReplies[activeQuickReplyIdx] ||
                          visibleQuickReplies[0];
                        if (chosen) selectQuickReplyItem(chosen);
                        return;
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setDismissedQuickReplyFor(replyText);
                        return;
                      }
                    }
                    if (
                      e.key === "Escape" &&
                      replyingTo &&
                      !showToolsMenu &&
                      !showEmojiMenu &&
                      !showQuickQuote &&
                      !showLanguagePicker &&
                      !showSchedulePopover
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      setReplyingTo(null);
                      return;
                    }
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void onSubmit(e);
                    }
                  }}
                  placeholder={
                    isAtNote
                      ? "Write a private note for your team..."
                      : windowOpen
                      ? "Type a message, paste image (Ctrl+V), or type /"
                      : "Type @teammate for a private team note..."
                  }
                  className={`w-full min-h-[40px] rounded-[20px] px-4 py-[9px] text-sm leading-[20px] text-[#111b21] placeholder:text-[#667781] resize-none focus:outline-none border transition-colors ${
                    isAtNote
                      ? "bg-white border-amber-400 focus:border-amber-500 focus:ring-2 focus:ring-amber-400/35"
                      : "bg-white border-[#d1d7db] focus:border-[#008069] focus:ring-2 focus:ring-[#008069]/30"
                  }`}
                />
              </div>

              {(windowOpen || isAtNote) &&
                (!canSend && windowOpen && !isAtNote ? (
                  <button
                    type="button"
                    onClick={() => void startVoiceRecording()}
                    title="Record voice note"
                    aria-label="Record voice note"
                    className="cc-press w-11 h-11 sm:w-10 sm:h-10 rounded-full bg-[#008069] hover:bg-[#006b57] text-white flex items-center justify-center cursor-pointer shrink-0"
                  >
                    <Mic className="w-[18px] h-[18px]" />
                  </button>
                ) : (
                  <div className="flex items-center gap-1 shrink-0 relative">
                    {windowOpen &&
                      !isAtNote &&
                      (replyText.trim().length > 0 || Boolean(stagedAttachment?.url)) &&
                      onScheduleReplyMessage && (() => {
                        const schedAtt: StaffTaskScheduledAttachment | null =
                          stagedAttachment?.url
                            ? {
                                mediaId: stagedAttachment.mediaId,
                                waMediaId: stagedAttachment.waMediaId,
                                mediaType: stagedAttachment.mediaType,
                                url: stagedAttachment.url,
                                fileName: stagedAttachment.fileName,
                                mimeType: stagedAttachment.mimeType,
                                title:
                                  stagedAttachment.productName ||
                                  stagedAttachment.fileName,
                              }
                            : null;
                        return (
                        <>
                          <button
                            type="button"
                            onClick={() => setShowSchedulePopover((v) => !v)}
                            title={
                              schedAtt
                                ? "Schedule message & file to send later"
                                : "Schedule message to send later"
                            }
                            aria-label="Schedule message to send later"
                            aria-expanded={showSchedulePopover}
                            className={`cc-press w-11 h-11 sm:w-10 sm:h-10 rounded-full border flex items-center justify-center cursor-pointer shrink-0 transition-colors ${
                              showSchedulePopover
                                ? "bg-[#e8f5f0] border-[#008069] text-[#008069]"
                                : "bg-white border-[#d1d7db] text-[#54656f] hover:text-[#008069] hover:border-[#008069]"
                            }`}
                          >
                            <Clock className="w-[17px] h-[17px]" />
                          </button>

                          {showSchedulePopover && (
                            <>
                              <div
                                aria-hidden="true"
                                className="fixed inset-0 z-30"
                                onClick={() => setShowSchedulePopover(false)}
                              />
                              <div
                                role="dialog"
                                aria-modal="true"
                                aria-label="Schedule message"
                                style={{
                                  ["--transform-origin" as string]:
                                    "bottom right",
                                }}
                                className="cc-popover-in absolute right-0 bottom-full mb-2 w-72 max-w-[calc(100vw-1rem)] rounded-2xl bg-white border border-neutral-200 shadow-xl p-3 z-40 space-y-2.5 text-xs"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="font-semibold text-[#111b21] flex items-center gap-1.5">
                                    <Clock className="w-3.5 h-3.5 text-[#008069]" />
                                    <span>
                                      {schedAtt
                                        ? "Schedule File & Message (IST)"
                                        : "Schedule Message (IST)"}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => setShowSchedulePopover(false)}
                                    aria-label="Close schedule popover"
                                    className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1 rounded-md text-neutral-500 hover:bg-neutral-100 inline-flex items-center justify-center cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                                <div className="grid grid-cols-2 gap-1.5">
                                  {[
                                    { label: "In 30 min", dueText: "in 30 mins" },
                                    { label: "In 1 hour", dueText: "in 1 hour" },
                                    { label: "Today 4 PM", dueText: "today 4pm" },
                                    {
                                      label: "Tomorrow 10 AM",
                                      dueText: "tomorrow 10am",
                                    },
                                  ].map((opt) => (
                                    <button
                                      key={opt.dueText}
                                      type="button"
                                      disabled={schedulingBusy}
                                      onClick={async () => {
                                        if (!onScheduleReplyMessage || schedulingBusy)
                                          return;
                                        setSchedulingBusy(true);
                                        try {
                                          const ok =
                                            await onScheduleReplyMessage({
                                              messageText: replyText.trim(),
                                              scheduledAttachment: schedAtt,
                                              dueText: opt.dueText,
                                            });
                                          if (ok) {
                                            setReplyText("");
                                            if (schedAtt) {
                                              if (onRemoveStagedAttachmentAt) {
                                                onRemoveStagedAttachmentAt(0);
                                              } else {
                                                setStagedAttachment(null);
                                              }
                                            }
                                            setShowSchedulePopover(false);
                                          }
                                        } finally {
                                          setSchedulingBusy(false);
                                        }
                                      }}
                                      className="cc-press px-2.5 py-1.5 rounded-lg bg-[#f4fbf8] hover:bg-[#e8f5f0] border border-[#008069]/25 text-[#008069] font-semibold cursor-pointer text-center"
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                                <div className="pt-1 border-t border-neutral-100 space-y-1.5">
                                  <label
                                    htmlFor="cc-sched-custom-dt"
                                    className="block text-[11px] font-medium text-[#54656f]"
                                  >
                                    Custom IST date &amp; time
                                  </label>
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      id="cc-sched-custom-dt"
                                      aria-label="Custom IST date and time"
                                      type="datetime-local"
                                      value={schedCustomDt}
                                      onChange={(e) =>
                                        setSchedCustomDt(e.target.value)
                                      }
                                      className="flex-1 min-w-0 rounded-lg border border-neutral-300 px-2 py-1 text-[11px] bg-white"
                                    />
                                    <button
                                      type="button"
                                      disabled={schedulingBusy || !schedCustomDt}
                                      onClick={async () => {
                                        if (
                                          !onScheduleReplyMessage ||
                                          !schedCustomDt ||
                                          schedulingBusy
                                        )
                                          return;
                                        const parsedDt = new Date(
                                          `${schedCustomDt}:00+05:30`
                                        );
                                        if (Number.isNaN(parsedDt.getTime())) {
                                          onShowToast?.(
                                            "Enter a valid date and time."
                                          );
                                          return;
                                        }
                                        setSchedulingBusy(true);
                                        try {
                                          const dueIso = parsedDt.toISOString();
                                          const ok =
                                            await onScheduleReplyMessage({
                                              messageText: replyText.trim(),
                                              scheduledAttachment: schedAtt,
                                              dueAt: dueIso,
                                            });
                                          if (ok) {
                                            setReplyText("");
                                            if (schedAtt) {
                                              if (onRemoveStagedAttachmentAt) {
                                                onRemoveStagedAttachmentAt(0);
                                              } else {
                                                setStagedAttachment(null);
                                              }
                                            }
                                            setSchedCustomDt("");
                                            setShowSchedulePopover(false);
                                          }
                                        } finally {
                                          setSchedulingBusy(false);
                                        }
                                      }}
                                      className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-45"
                                    >
                                      Set
                                    </button>
                                  </div>
                                </div>
                              </div>
                            </>
                          )}
                        </>
                        );
                      })()}

                    <button
                      type="submit"
                      disabled={!canSend}
                      title={isAtNote ? "Save private note" : "Send message"}
                      aria-label={isAtNote ? "Save private note" : "Send message"}
                      className={`cc-press w-11 h-11 sm:w-10 sm:h-10 rounded-full text-white flex items-center justify-center cursor-pointer disabled:opacity-45 shrink-0 ${
                        isAtNote
                          ? "bg-amber-600 hover:bg-amber-700"
                          : "bg-[#008069] hover:bg-[#006b57]"
                      }`}
                    >
                      {isAtNote ? (
                        <Lock className="w-[18px] h-[18px]" />
                      ) : (
                        <SendHorizontal className="w-[18px] h-[18px]" />
                      )}
                    </button>
                  </div>
                ))}
            </div>
          )}
        </form>
      )}
    </>
  );
});
