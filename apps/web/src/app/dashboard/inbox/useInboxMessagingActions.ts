"use client";

import { useEffect, useRef, useState } from "react";
import {
  describeAttachmentType,
  type PreSendFileConfirmationTarget,
  type StagedComposerAttachment,
} from "@/components/media-tools/types";
import type {
  ChatMessage,
  ConversationDetailBundle,
  QuotedMessageRef,
  StaffOption,
} from "@/lib/inbox-server-data";
import { useInboxStore, type InboxComposerMode } from "@/lib/inbox-store";
import type { VerifiedLocationInfo } from "./ComposerPopovers";
import type { MessagePolishModalState } from "./MessagePolishModal";
import {
  describeNoteResult,
  shouldRouteTextAsInternalNote,
  type CustomerDetectedLanguage,
  type MessageAiTranslationData,
} from "./inbox-helpers";
import { useInboxMediaAndTemplateActions } from "./useInboxMediaAndTemplateActions";

export interface UseInboxMessagingActionsParams {
  selectedId: string | null;
  detail: ConversationDetailBundle | null;
  currentUserName: string;
  staffList: StaffOption[];
  composerMode: InboxComposerMode;
  setComposerMode: (mode: InboxComposerMode) => void;
  getReplyText: () => string;
  replyingTo: QuotedMessageRef | null;
  setReplyingTo: (ref: QuotedMessageRef | null) => void;
  stagedAttachment: StagedComposerAttachment | null;
  setStagedAttachment: (att: StagedComposerAttachment | null) => void;
  stagedAttachments?: StagedComposerAttachment[];
  setStagedAttachments?: (atts: StagedComposerAttachment[]) => void;
  setDraft: (
    convId: string | null,
    mode: InboxComposerMode,
    next: string | ((prev: string) => string)
  ) => void;
  setPendingSendConfirm: (target: PreSendFileConfirmationTarget | null) => void;
  setShowAttachmentPicker: (open: boolean) => void;
  setTemplateDialogOpen: (open: boolean) => void;
  setShowTrackPopover: (open: boolean) => void;
  setShowLocationPopover: (open: boolean) => void;
  trackOrderId: string;
  trackBrand: "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53";
  trackProviderKey: string;
  trackAwbNumber: string;
  trackProviderUrl: string;
  trackButtonLabel: string;
  trackMessageText: string;
  resolveActiveVerifiedLocation: () => VerifiedLocationInfo;
  buildVerifiedLocationMessageText: () => string;
  optimisticSeqRef: React.MutableRefObject<number>;
  appendOptimisticMessage: (
    convId: string,
    msg: ChatMessage,
    threadPreviewText?: string
  ) => void;
  patchOptimisticMessage: (
    convId: string,
    tempId: string,
    patch: {
      id?: string;
      deliveryStatus?: string;
      waMessageId?: string | null;
      metadata?: Record<string, unknown> | null;
      body?: string;
    }
  ) => void;
  removeOptimisticMessage?: (convId: string, tempId: string) => void;
  fetchAndCacheDetail: (
    convId: string,
    updateProfileInputs?: boolean
  ) => Promise<void>;
  refreshThreadsSilently: (manual?: boolean) => Promise<void>;
  scheduleThreadsRefresh: (delayMs?: number) => void;
  showToast: (msg: string) => void;
  moveDraftToNote: (text: string) => void;
  effectiveWindowExpiresAt?: string | null;
  effectiveNowMs?: number;
}

export function useInboxMessagingActions(p: UseInboxMessagingActionsParams) {
  const [acrioActionBusyId, setAcrioActionBusyId] = useState<string | null>(
    null
  );
  const [pendingAcrioNote, setPendingAcrioNote] = useState<{
    conversationId: string;
    prompt: string;
    startedAt: number;
  } | null>(null);
  const [pendingPolish, setPendingPolish] =
    useState<MessagePolishModalState | null>(null);
  const [sendingComposer, setSendingComposer] = useState(false);
  const sendingComposerRef = useRef(false);
  const polishAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    polishAbortRef.current?.abort();
    polishAbortRef.current = null;
    setPendingPolish(null);
    p.setPendingSendConfirm(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.selectedId]);

  const mediaAndTemplate = useInboxMediaAndTemplateActions({
    selectedId: p.selectedId,
    detail: p.detail,
    currentUserName: p.currentUserName,
    setComposerMode: p.setComposerMode,
    replyingTo: p.replyingTo,
    setReplyingTo: p.setReplyingTo,
    setShowTrackPopover: p.setShowTrackPopover,
    setShowLocationPopover: p.setShowLocationPopover,
    trackOrderId: p.trackOrderId,
    trackBrand: p.trackBrand,
    trackProviderKey: p.trackProviderKey,
    trackAwbNumber: p.trackAwbNumber,
    trackProviderUrl: p.trackProviderUrl,
    trackButtonLabel: p.trackButtonLabel,
    trackMessageText: p.trackMessageText,
    resolveActiveVerifiedLocation: p.resolveActiveVerifiedLocation,
    buildVerifiedLocationMessageText: p.buildVerifiedLocationMessageText,
    optimisticSeqRef: p.optimisticSeqRef,
    appendOptimisticMessage: p.appendOptimisticMessage,
    patchOptimisticMessage: p.patchOptimisticMessage,
    scheduleThreadsRefresh: p.scheduleThreadsRefresh,
    showToast: p.showToast,
  });

  const activeConv = p.detail?.conversation || null;

  async function executeComposerSend(opts?: {
    targetConvId?: string;
    overrideAttachment?: StagedComposerAttachment | null;
    overrideAttachments?: StagedComposerAttachment[];
    overrideCaption?: string;
    modeOverride?: "REPLY" | "NOTE";
    aiTranslation?: MessageAiTranslationData | null;
  }): Promise<boolean> {
    const storeMode = useInboxStore.getState().composerMode;
    const prevComposerMode = p.composerMode;
    const targetConvId = opts?.targetConvId || p.selectedId;
    const currentReplyText = p.getReplyText();
    const rawDraftToRestore = currentReplyText;
    const rawCaptionText = (
      opts?.overrideCaption !== undefined ? opts.overrideCaption : currentReplyText
    ).trim();
    const isAtNote =
      prevComposerMode === "NOTE" ||
      storeMode === "NOTE" ||
      shouldRouteTextAsInternalNote(rawCaptionText, p.staffList);
    const effectiveMode =
      opts?.modeOverride || (isAtNote ? "NOTE" : "REPLY");
    const multiOverride =
      opts?.overrideAttachments && opts.overrideAttachments.length > 0
        ? opts.overrideAttachments
        : null;
    const queuedAttachments: StagedComposerAttachment[] = multiOverride
      ? multiOverride
      : opts?.overrideAttachment !== undefined
      ? opts.overrideAttachment
        ? [opts.overrideAttachment]
        : []
      : p.stagedAttachments && p.stagedAttachments.length > 0
      ? p.stagedAttachments
      : p.stagedAttachment
      ? [p.stagedAttachment]
      : [];

    if (!targetConvId || (!rawCaptionText && queuedAttachments.length === 0) || !p.detail) {
      return false;
    }
    if (sendingComposerRef.current) return false;

    sendingComposerRef.current = true;
    setSendingComposer(true);
    try {
      const currentConvId = targetConvId;
      const activeReplyRef = p.replyingTo;
      const resolvedExpiry = p.effectiveWindowExpiresAt ?? activeConv?.windowExpiresAt;
      const resolvedNow = p.effectiveNowMs ?? Date.now();
      const windowOpenNow = Boolean(
        resolvedExpiry && new Date(String(resolvedExpiry)).getTime() > resolvedNow
      );

      if (effectiveMode !== "NOTE") {
        p.setDraft(currentConvId, effectiveMode, "");
        p.setDraft(currentConvId, prevComposerMode, "");
        useInboxStore.getState().setStagedAttachmentsForConv(currentConvId, []);
        if (useInboxStore.getState().selectedId === currentConvId) {
          p.setReplyingTo(null);
          p.setShowAttachmentPicker(false);
        }
      } else if (prevComposerMode !== "NOTE" && rawDraftToRestore) {
        p.setDraft(currentConvId, "NOTE", rawDraftToRestore);
      }

      const iterations =
        queuedAttachments.length > 0
          ? queuedAttachments.map((att, idx) => ({
              att,
              caption: idx === 0 ? rawCaptionText : att.suggestedCaption || "",
            }))
          : [{ att: null as StagedComposerAttachment | null, caption: rawCaptionText }];

      for (let idx = 0; idx < iterations.length; idx++) {
        const { att: activeAtt, caption: itemCaption } = iterations[idx];
        const textToSend =
          itemCaption ||
          (activeAtt
            ? activeAtt.productName
              ? `*${activeAtt.productName}*${
                  activeAtt.variantName ? ` (${activeAtt.variantName})` : ""
                }`
              : `[${activeAtt.mediaType}] ${activeAtt.fileName}`
            : "");
        const tempId = `optimistic_${Date.now()}_${++p.optimisticSeqRef.current}`;
        const nowIso = new Date().toISOString();
        const stepReplyRef = idx === 0 ? activeReplyRef : null;
        const optimisticMetadata: Record<string, unknown> | null =
          stepReplyRef || activeAtt || opts?.aiTranslation
            ? {
                ...(stepReplyRef ? { replyTo: stepReplyRef } : {}),
                ...(opts?.aiTranslation ? { aiTranslation: opts.aiTranslation } : {}),
                ...(activeAtt
                  ? {
                      media: {
                        mediaId: activeAtt.mediaId,
                        waMediaId: activeAtt.waMediaId,
                        mediaType: activeAtt.mediaType,
                        url: activeAtt.url,
                        fileName: activeAtt.fileName,
                        mimeType: activeAtt.mimeType,
                        sizeBytes: activeAtt.sizeBytes,
                        productName: activeAtt.productName,
                        variantName: activeAtt.variantName,
                      },
                    }
                  : {}),
              }
            : null;
        const optimisticMsg: ChatMessage =
          effectiveMode === "NOTE"
            ? {
                id: tempId,
                direction: "INTERNAL",
                senderType: "STAFF_NOTE",
                senderName: p.currentUserName,
                messageType: "INTERNAL_NOTE",
                billingCategory: "INTERNAL",
                body: textToSend,
                templateName: null,
                deliveryStatus: "SAVED",
                createdAt: nowIso,
                metadata: optimisticMetadata,
              }
            : {
                id: tempId,
                direction: "OUTBOUND",
                senderType: "STAFF",
                senderName: p.currentUserName,
                messageType: activeAtt ? activeAtt.mediaType : "TEXT",
                billingCategory: "FREE_CHAT",
                body: textToSend,
                templateName: null,
                deliveryStatus: "SENDING",
                createdAt: nowIso,
                metadata: optimisticMetadata,
              };

        p.appendOptimisticMessage(currentConvId, optimisticMsg, textToSend);

        const mentionsAcrio =
          effectiveMode === "NOTE" && /(?:^|\s)@acrio\b/i.test(textToSend);
        if (mentionsAcrio) {
          setPendingAcrioNote({
            conversationId: currentConvId,
            prompt: textToSend.replace(/@acrio\b/gi, "").trim(),
            startedAt: Date.now(),
          });
        }

        try {
          if (effectiveMode === "NOTE") {
            const noteRes = await fetch(`/api/conversations/${currentConvId}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "add_internal_note",
                noteText: textToSend,
                attachment: activeAtt || undefined,
                replyToMessageId: stepReplyRef?.messageId || undefined,
                replyTo: stepReplyRef || undefined,
              }),
            });
            const noteData = await noteRes.json().catch(() => ({}));
            if (!noteRes.ok || noteData?.ok === false) {
              p.removeOptimisticMessage?.(currentConvId, tempId);
              if (prevComposerMode !== "NOTE") {
                p.setDraft(currentConvId, "NOTE", "");
              }
              p.setDraft(currentConvId, prevComposerMode, rawDraftToRestore);
              const remainingAtts = iterations
                .slice(idx)
                .map((it) => it.att)
                .filter((a): a is StagedComposerAttachment => Boolean(a));
              if (remainingAtts.length > 0) {
                useInboxStore
                  .getState()
                  .setStagedAttachmentsForConv(currentConvId, remainingAtts);
              }
              p.showToast(noteData?.error || "Failed to save internal note.");
              return false;
            }
            if (noteData.noteId) {
              p.patchOptimisticMessage(currentConvId, tempId, {
                id: String(noteData.noteId),
                deliveryStatus: "SAVED",
              });
            }
            p.showToast(describeNoteResult(noteData));
            if (noteData.askedAcrio || noteData.accidentalReplyDetected) {
              await p.fetchAndCacheDetail(currentConvId, false);
            }
          } else {
            const res = await fetch(`/api/conversations/${currentConvId}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "send_message",
                text: itemCaption,
                messageType: activeAtt ? activeAtt.mediaType : "TEXT",
                attachment: activeAtt || undefined,
                replyToMessageId: stepReplyRef?.messageId || undefined,
                replyTo: stepReplyRef || undefined,
                aiTranslation: opts?.aiTranslation || undefined,
              }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) {
              if (!data.messageId) {
                p.removeOptimisticMessage?.(currentConvId, tempId);
                if (rawDraftToRestore) {
                  p.setDraft(currentConvId, effectiveMode, rawDraftToRestore);
                }
              } else {
                p.patchOptimisticMessage(currentConvId, tempId, {
                  id: data.messageId,
                  deliveryStatus: "FAILED",
                  metadata: {
                    ...(optimisticMetadata || {}),
                    ...(data.metaErrorCode ? { errorCode: data.metaErrorCode } : {}),
                    errorMessage: data.error || "Message failed to send.",
                  },
                });
              }
              const remainingAtts = iterations
                .slice(idx)
                .map((it) => it.att)
                .filter((a): a is StagedComposerAttachment => Boolean(a));
              if (remainingAtts.length > 0) {
                useInboxStore
                  .getState()
                  .setStagedAttachmentsForConv(currentConvId, remainingAtts);
              }
              p.showToast(data.error || "Message failed to send.");
              return false;
            }
            p.patchOptimisticMessage(currentConvId, tempId, {
              id: String(data.messageId || tempId),
              deliveryStatus: String(data.deliveryStatus || "SENT"),
              waMessageId: data.waMessageId ? String(data.waMessageId) : null,
            });
            p.scheduleThreadsRefresh(150);
          }
        } catch {
          const remainingAtts = iterations
            .slice(idx)
            .map((it) => it.att)
            .filter((a): a is StagedComposerAttachment => Boolean(a));
          if (remainingAtts.length > 0) {
            useInboxStore
              .getState()
              .setStagedAttachmentsForConv(currentConvId, remainingAtts);
          }
          if (effectiveMode === "NOTE") {
            p.removeOptimisticMessage?.(currentConvId, tempId);
            if (prevComposerMode !== "NOTE") {
              p.setDraft(currentConvId, "NOTE", "");
            }
            p.setDraft(currentConvId, prevComposerMode, rawDraftToRestore);
            p.showToast("Network error while saving internal note.");
            return false;
          }
          p.removeOptimisticMessage?.(currentConvId, tempId);
          if (rawDraftToRestore) {
            p.setDraft(currentConvId, effectiveMode, rawDraftToRestore);
          }
          p.showToast("Network error while sending. Your draft was restored.");
          return false;
        } finally {
          if (mentionsAcrio) {
            setPendingAcrioNote((prev) =>
              prev?.conversationId === currentConvId ? null : prev
            );
          }
        }
      }

      if (effectiveMode === "NOTE") {
        p.setDraft(currentConvId, "NOTE", "");
        p.setDraft(currentConvId, prevComposerMode, "");
        useInboxStore.getState().setStagedAttachmentsForConv(currentConvId, []);
        if (useInboxStore.getState().selectedId === currentConvId) {
          p.setComposerMode(windowOpenNow ? "REPLY" : "TEMPLATE");
          p.setReplyingTo(null);
          p.setShowAttachmentPicker(false);
        }
      }

      return true;
    } finally {
      sendingComposerRef.current = false;
      setSendingComposer(false);
      p.setPendingSendConfirm(null);
    }
  }

  async function handleComposerSubmit(
    e: React.FormEvent,
    modeOverride?: InboxComposerMode
  ): Promise<boolean> {
    e.preventDefault();
    const storeMode = useInboxStore.getState().composerMode;
    const requestedMode =
      modeOverride ?? (storeMode === "NOTE" ? "NOTE" : p.composerMode);
    const currentReplyText = p.getReplyText();
    const isAtNote =
      requestedMode === "NOTE" ||
      shouldRouteTextAsInternalNote(currentReplyText, p.staffList);
    const queuedAtts =
      p.stagedAttachments && p.stagedAttachments.length > 0
        ? p.stagedAttachments
        : p.stagedAttachment
        ? [p.stagedAttachment]
        : [];
    const hasStagedAtt =
      (requestedMode === "REPLY" || isAtNote) && queuedAtts.length > 0;
    if (!p.selectedId || (!currentReplyText.trim() && !hasStagedAtt) || !p.detail) {
      return false;
    }

    // Whenever @ is used, save automatically as an internal note and switch right back cleanly
    if (isAtNote) {
      return await executeComposerSend({ modeOverride: "NOTE" });
    }

    const resolvedExpiry = p.effectiveWindowExpiresAt ?? activeConv?.windowExpiresAt;
    const resolvedNow = p.effectiveNowMs ?? Date.now();
    const windowOpen = Boolean(
      resolvedExpiry && new Date(String(resolvedExpiry)).getTime() > resolvedNow
    );
    if (!windowOpen) {
      p.setComposerMode("TEMPLATE");
      p.setTemplateDialogOpen(true);
      p.showToast(
        "24-hour window is closed. Choose a template, or type @ for a private note."
      );
      return true;
    }

    if (modeOverride === "TEMPLATE") {
      p.setTemplateDialogOpen(true);
      return true;
    }

    if (requestedMode === "TEMPLATE") {
      p.setComposerMode("REPLY");
    }

    if (
      requestedMode === "REPLY" &&
      queuedAtts.length === 1 &&
      queuedAtts[0].mediaType === "DOCUMENT"
    ) {
      const singleDoc = queuedAtts[0];
      p.setPendingSendConfirm({
        convId: p.selectedId,
        mode: "SEND",
        staged: singleDoc,
        fileName: singleDoc.fileName,
        fileTypeLabel: describeAttachmentType(
          singleDoc.fileName,
          singleDoc.mimeType || "application/pdf",
          singleDoc.mediaType
        ),
        mimeType: singleDoc.mimeType || "application/pdf",
        sizeBytes: singleDoc.sizeBytes ?? null,
        mediaType: singleDoc.mediaType,
        previewUrl: singleDoc.url,
        recipientName:
          p.detail.customer?.name ||
          activeConv?.customerName ||
          activeConv?.customerPhone ||
          "Customer",
        recipientPhone: activeConv?.customerPhone || "",
        captionPreview: currentReplyText.trim() || undefined,
      });
      return true;
    }

    const trimmedDraft = currentReplyText.trim();
    const isUrlOnly = /^https?:\/\/\S+$/i.test(trimmedDraft);
    if (trimmedDraft.length >= 2 && !isUrlOnly) {
      const convId = p.selectedId;
      const recipientName =
        p.detail.customer?.name ||
        activeConv?.customerName ||
        activeConv?.customerPhone ||
        "Customer";

      polishAbortRef.current?.abort();
      const ctrl = new AbortController();
      polishAbortRef.current = ctrl;

      setPendingPolish({
        convId,
        recipientName,
        originalText: trimmedDraft,
        enhancedText: trimmedDraft,
        loading: true,
        changed: false,
      });

      try {
        const res = await fetch(`/api/conversations/${convId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "polish_message",
            text: trimmedDraft,
          }),
          signal: ctrl.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!ctrl.signal.aborted) {
          const nextEnhanced =
            typeof data?.enhancedText === "string" && data.enhancedText.trim()
              ? data.enhancedText.trim()
              : trimmedDraft;
          const customerLanguage =
            (data?.customerLanguage as CustomerDetectedLanguage | null | undefined) ?? null;
          const nativeText =
            typeof data?.nativeText === "string" && data.nativeText.trim()
              ? data.nativeText.trim()
              : null;
          setPendingPolish((prev) =>
            prev && prev.convId === convId && prev.originalText === trimmedDraft
              ? {
                  ...prev,
                  enhancedText: nextEnhanced,
                  nativeText,
                  customerLanguage,
                  changed: Boolean(data?.changed ?? nextEnhanced !== trimmedDraft),
                  loading: false,
                }
              : prev
          );
        }
      } catch {
        if (!ctrl.signal.aborted) {
          setPendingPolish((prev) =>
            prev && prev.convId === convId && prev.originalText === trimmedDraft
              ? { ...prev, enhancedText: trimmedDraft, changed: false, loading: false }
              : prev
          );
        }
      }
      return true;
    }

    return await executeComposerSend();
  }

  function handleCancelPolish() {
    polishAbortRef.current?.abort();
    polishAbortRef.current = null;
    setPendingPolish(null);
  }

  async function handleSendPolishedChoice(
    chosenText: string,
    aiTranslationMeta?: MessageAiTranslationData | null
  ) {
    const cleanChoice = chosenText.trim();
    const lockedConvId = pendingPolish?.convId;
    polishAbortRef.current?.abort();
    polishAbortRef.current = null;
    setPendingPolish(null);
    if (!cleanChoice) return;
    if (lockedConvId && p.selectedId !== lockedConvId) {
      p.showToast("Switched chat before sending; message was not sent.");
      return;
    }
    await executeComposerSend({
      targetConvId: lockedConvId || p.selectedId || undefined,
      overrideCaption: cleanChoice,
      modeOverride: "REPLY",
      aiTranslation: aiTranslationMeta || null,
    });
  }

  async function handleSimulateCustomerRead() {
    if (!p.selectedId) return;
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "simulate_customer_read" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        p.showToast(data?.error || "Could not mark messages as read.");
        return;
      }
      p.showToast("Marked outbound messages as Read by customer.");
      await Promise.all([
        p.fetchAndCacheDetail(p.selectedId, false),
        p.refreshThreadsSilently(),
      ]);
    } catch {
      p.showToast("Network error while marking messages as read.");
    }
  }

  async function handleConfirmAcrioAction(
    noteMessageId: string,
    decision: "CONFIRM" | "CANCEL",
    selectedOptionId?: string
  ) {
    if (!p.selectedId || acrioActionBusyId) return;
    setAcrioActionBusyId(noteMessageId);
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "confirm_acrio_note_action",
          noteMessageId,
          decision,
          ...(selectedOptionId ? { selectedOptionId } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        p.showToast(data.error || "Could not complete ACRIO action.");
        void p.fetchAndCacheDetail(p.selectedId, false);
        return;
      }
      p.showToast(
        decision === "CANCEL"
          ? "ACRIO action cancelled."
          : "Confirmed and shared with customer on WhatsApp."
      );
      await Promise.all([
        p.fetchAndCacheDetail(p.selectedId, false),
        p.refreshThreadsSilently(false),
      ]);
    } catch {
      p.showToast("Network error while confirming ACRIO action.");
    } finally {
      setAcrioActionBusyId(null);
    }
  }

  async function handleSendNoteInChat(
    noteMessageId: string,
    customText?: string,
    dismissOnly?: boolean
  ) {
    if (!p.selectedId || acrioActionBusyId) return;
    const cleanCustomText =
      typeof customText === "string" ? customText.trim() : undefined;
    if (!dismissOnly && cleanCustomText !== undefined && !cleanCustomText) {
      return;
    }
    const convId = p.selectedId;
    setAcrioActionBusyId(noteMessageId);

    const tempId = !dismissOnly
      ? `optimistic_${Date.now()}_${++p.optimisticSeqRef.current}`
      : null;
    if (tempId && cleanCustomText) {
      p.appendOptimisticMessage(convId, {
        id: tempId,
        direction: "OUTBOUND",
        senderType: "STAFF",
        senderName: p.currentUserName,
        messageType: "TEXT",
        billingCategory: "FREE_CHAT",
        body: cleanCustomText,
        templateName: null,
        deliveryStatus: "SENDING",
        createdAt: new Date().toISOString(),
        metadata: null,
      });
    }

    try {
      const res = await fetch(`/api/conversations/${convId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_note_in_chat",
          noteMessageId,
          ...(cleanCustomText ? { customText: cleanCustomText } : {}),
          ...(dismissOnly ? { dismissOnly: true } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        if (tempId) {
          p.patchOptimisticMessage(convId, tempId, {
            deliveryStatus: "FAILED",
          });
        }
        p.showToast(data.error || "Could not send note in chat.");
        return;
      }
      if (tempId) {
        p.patchOptimisticMessage(convId, tempId, {
          id: String(data.messageId || tempId),
          deliveryStatus: String(data.deliveryStatus || "SENT"),
          waMessageId: data.waMessageId ? String(data.waMessageId) : null,
        });
      }
      p.showToast(
        dismissOnly
          ? "Kept as an internal team note."
          : "Sent to customer on WhatsApp chat!"
      );
      void p.fetchAndCacheDetail(convId, false);
      p.scheduleThreadsRefresh(150);
    } catch {
      if (tempId) {
        p.patchOptimisticMessage(convId, tempId, { deliveryStatus: "FAILED" });
      }
      p.showToast("Network error while sending note in chat.");
    } finally {
      setAcrioActionBusyId(null);
    }
  }

  async function handleUploadCompanyDocForNote(
    noteMessageId: string,
    missingDoc: { slug?: string; title?: string; keywords?: string },
    file: File
  ) {
    if (!p.selectedId || acrioActionBusyId) return;
    setAcrioActionBusyId(noteMessageId);
    try {
      const form = new FormData();
      form.append("file", file);
      const upRes = await fetch("/api/media/upload", {
        method: "POST",
        body: form,
      });
      const upData = await upRes.json().catch(() => ({}));
      if (!upRes.ok || !upData.ok || !upData.attachment) {
        p.showToast(upData.error || "File upload failed.");
        return;
      }
      const att = upData.attachment as {
        mediaId?: string;
        waMediaId?: string;
        mediaType?: string;
        url: string;
        fileName?: string;
        mimeType?: string;
      };
      const attachRes = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "attach_company_doc_to_acrio_note",
          noteMessageId,
          slug: missingDoc.slug || "company-document",
          title: missingDoc.title || "Company Document",
          keywords: missingDoc.keywords || "",
          mediaId: att.mediaId,
          waMediaId: att.waMediaId,
          mediaUrl: att.url,
          mediaType: att.mediaType || "DOCUMENT",
          fileName: att.fileName || file.name,
          mimeType: att.mimeType || file.type,
        }),
      });
      const attachData = await attachRes.json().catch(() => ({}));
      if (!attachRes.ok || !attachData.ok) {
        p.showToast(
          attachData.error || "Could not save document for sharing."
        );
        return;
      }
      p.showToast(
        `${missingDoc.title || "Document"} saved! Click Confirm & Share with Client to send.`
      );
      await p.fetchAndCacheDetail(p.selectedId, false);
    } catch {
      p.showToast("Network error while uploading document.");
    } finally {
      setAcrioActionBusyId(null);
    }
  }

  async function handleRetryFailedMessage(
    messageId: string,
    opts?: { asDocument?: boolean }
  ) {
    const convId = p.selectedId;
    if (!convId || !messageId) return;
    p.patchOptimisticMessage(convId, messageId, {
      deliveryStatus: "SENDING",
    });
    try {
      const res = await fetch(`/api/conversations/${convId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "retry_message",
          messageId,
          ...(opts?.asDocument ? { asDocument: true } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        p.patchOptimisticMessage(convId, messageId, {
          deliveryStatus: "FAILED",
          metadata: {
            ...(p.detail?.messages.find((m) => m.id === messageId)?.metadata || {}),
            ...(data.errorCode ? { errorCode: data.errorCode } : {}),
            errorMessage: data.error || "Could not resend message.",
          },
        });
        p.showToast(data.error || "Could not resend message.");
        return;
      }
      p.patchOptimisticMessage(convId, messageId, {
        deliveryStatus: String(data.deliveryStatus || "SENT"),
        waMessageId: data.waMessageId ? String(data.waMessageId) : null,
      });
      p.showToast("Message resent to customer.");
      void p.fetchAndCacheDetail(convId, false);
      p.scheduleThreadsRefresh(150);
    } catch {
      p.patchOptimisticMessage(convId, messageId, {
        deliveryStatus: "FAILED",
        metadata: {
          ...(p.detail?.messages.find((m) => m.id === messageId)?.metadata || {}),
          errorMessage: "Network error while retrying.",
        },
      });
      p.showToast("Network error while retrying message.");
    }
  }

  return {
    ...mediaAndTemplate,
    acrioActionBusyId,
    pendingAcrioNote,
    pendingPolish,
    sendingComposer,
    handleCancelPolish,
    handleSendPolishedChoice,
    executeComposerSend,
    handleComposerSubmit,
    handleRetryFailedMessage,
    handleSimulateCustomerRead,
    handleConfirmAcrioAction,
    handleSendNoteInChat,
    handleUploadCompanyDocForNote,
  };
}
