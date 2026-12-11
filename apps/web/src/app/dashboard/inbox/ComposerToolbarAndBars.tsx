"use client";

import React, { useEffect, useRef } from "react";
import { Camera, CornerUpLeft, FileText, Film, Mic, X, Zap } from "lucide-react";
import { StagedAttachmentBar } from "@/components/media-tools/MessageMediaCard";
import type { StagedComposerAttachment } from "@/components/media-tools/types";
import type { QuotedMessageRef } from "@/lib/inbox-server-data";
import type { CombinedQuickReplyItem } from "./InboxComposer";
import {
  describeQuotedReplyDisplay,
  QuotedReplyMediaThumb,
} from "./QuotedReplyCard";

export function ComposerToolbarAndBars({
  composerMode,
  setComposerMode,
  windowOpen,
  customLinksCount,
  stagedAttachment,
  stagedAttachments,
  setStagedAttachment,
  onRemoveStagedAttachmentAt,
  showAttachmentPicker,
  showTrackPopover,
  showLocationPopover,
  showShortLinksPicker,
  onToggleAttachmentPicker,
  onToggleTrackPopover,
  onToggleLocationPopover,
  onToggleShortLinksPicker,
  onOpenTemplateDialog,
  onOpenQuickRepliesModal,
  setReplyText,
  composerInputRef,
  replyingTo,
  setReplyingTo,
  onJumpToQuotedMessage,
  matchingQuickReplies,
  activeQuickReplyIdx = 0,
  onSelectQuickReply,
}: {
  composerMode: "REPLY" | "TEMPLATE" | "NOTE";
  setComposerMode: (m: "REPLY" | "TEMPLATE" | "NOTE") => void;
  windowOpen: boolean;
  customLinksCount: number;
  stagedAttachment: StagedComposerAttachment | null;
  stagedAttachments?: StagedComposerAttachment[];
  setStagedAttachment: (att: StagedComposerAttachment | null) => void;
  onRemoveStagedAttachmentAt?: (index: number) => void;
  showAttachmentPicker: boolean;
  showTrackPopover: boolean;
  showLocationPopover: boolean;
  showShortLinksPicker: boolean;
  onToggleAttachmentPicker: () => void;
  onToggleTrackPopover: () => void;
  onToggleLocationPopover: () => void;
  onToggleShortLinksPicker: () => void;
  onOpenTemplateDialog: () => void;
  onOpenQuickRepliesModal: () => void;
  setReplyText: (next: string | ((prev: string) => string)) => void;
  composerInputRef: React.RefObject<HTMLTextAreaElement | null>;
  replyingTo: QuotedMessageRef | null;
  setReplyingTo: (ref: QuotedMessageRef | null) => void;
  onJumpToQuotedMessage: (quoted: QuotedMessageRef) => void;
  matchingQuickReplies: CombinedQuickReplyItem[];
  activeQuickReplyIdx?: number;
  onSelectQuickReply?: (qr: CombinedQuickReplyItem) => void;
}) {
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (matchingQuickReplies.length === 0) return;
    optionRefs.current[activeQuickReplyIdx]?.scrollIntoView({ block: "nearest" });
  }, [activeQuickReplyIdx, matchingQuickReplies.length]);

  return (
    <>
      {composerMode === "TEMPLATE" && (
        <div className="flex items-center gap-1.5">
          {windowOpen && (
            <button
              type="button"
              onClick={() => setComposerMode("REPLY")}
              className="cc-press cc-btn cc-btn-sm bg-white border border-[#d1d7db] hover:border-[#008069] text-[#008069] text-xs font-semibold cursor-pointer"
            >
              <span>WhatsApp Reply</span>
            </button>
          )}
        </div>
      )}

      {replyingTo && (() => {
        const qDisplay = describeQuotedReplyDisplay(replyingTo);
        return (
          <div
            className={`flex items-center justify-between gap-2.5 rounded-lg bg-white px-3 py-2 border border-[#d1d7db] border-l-4 shadow-2xs ${
              replyingTo.senderType === "ACRIO" ||
              replyingTo.senderName === "ACRIO"
                ? "border-l-sky-600"
                : replyingTo.direction === "OUTBOUND"
                ? "border-l-[#008069]"
                : "border-l-[#e31837]"
            }`}
          >
            <button
              type="button"
              onClick={() => onJumpToQuotedMessage(replyingTo)}
              className="min-w-0 flex-1 text-left cursor-pointer flex items-center gap-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold">
                  <CornerUpLeft
                    className={`w-3.5 h-3.5 shrink-0 ${
                      replyingTo.senderType === "ACRIO" ||
                      replyingTo.senderName === "ACRIO"
                        ? "text-sky-700"
                        : replyingTo.direction === "OUTBOUND"
                        ? "text-[#008069]"
                        : "text-[#e31837]"
                    }`}
                  />
                  <span
                    className={`truncate ${
                      replyingTo.senderType === "ACRIO" ||
                      replyingTo.senderName === "ACRIO"
                        ? "text-sky-800"
                        : replyingTo.direction === "OUTBOUND"
                        ? "text-[#008069]"
                        : "text-[#e31837]"
                    }`}
                  >
                    Replying to {replyingTo.senderName}
                  </span>
                  <span className="text-[11px] font-normal text-[#667781] hidden sm:inline">
                    •{" "}
                    {composerMode === "NOTE"
                      ? "Attached to private team note"
                      : "Customer sees quoted message on WhatsApp"}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[#54656f] min-w-0">
                  {qDisplay.mediaKind === "IMAGE" && (
                    <Camera className="w-3.5 h-3.5 shrink-0 opacity-80" />
                  )}
                  {qDisplay.mediaKind === "VIDEO" && (
                    <Film className="w-3.5 h-3.5 shrink-0 opacity-80" />
                  )}
                  {qDisplay.mediaKind === "AUDIO" && (
                    <Mic className="w-3.5 h-3.5 shrink-0 text-[#008069]" />
                  )}
                  {qDisplay.mediaKind === "DOCUMENT" && (
                    <FileText className="w-3.5 h-3.5 shrink-0 text-[#008069]" />
                  )}
                  <p className="line-clamp-2 leading-snug break-words">
                    {qDisplay.labelText}
                  </p>
                </div>
              </div>
              {qDisplay.mediaKind && qDisplay.mediaKind !== "AUDIO" && (
                <QuotedReplyMediaThumb
                  quoted={replyingTo}
                  mediaKind={qDisplay.mediaKind}
                  compact
                />
              )}
            </button>
            <button
              type="button"
              onClick={() => setReplyingTo(null)}
              aria-label="Cancel quoted reply"
              title="Cancel quoted reply (Esc)"
              className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded-md text-[#667781] hover:text-[#111b21] hover:bg-neutral-100 inline-flex items-center justify-center cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })()}

      {stagedAttachment &&
        (composerMode === "REPLY" || composerMode === "NOTE") && (
          <StagedAttachmentBar
            attachment={stagedAttachment}
            attachments={stagedAttachments}
            onClear={() => setStagedAttachment(null)}
            onRemoveAt={onRemoveStagedAttachmentAt}
          />
        )}

      {matchingQuickReplies.length > 0 && (
        <div className="rounded-lg bg-white border border-[#d1d7db] shadow-md p-1.5 space-y-1 max-h-48 overflow-y-auto">
          <div className="px-2 py-0.5 text-[11px] font-semibold text-[#54656f] flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1">
              <Zap className="w-3 h-3 text-[#00a884]" />
              <span>Quick Replies (click to insert)</span>
            </span>
            <button
              type="button"
              onClick={onOpenQuickRepliesModal}
              className="text-[11px] font-semibold text-[#008069] hover:underline cursor-pointer"
            >
              + Manage Mine
            </button>
          </div>
          <div role="listbox" aria-label="Quick replies" className="space-y-0.5">
            {matchingQuickReplies.map((qr, idx) => (
              <button
                key={`${qr.id || qr.cmd}`}
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={idx === activeQuickReplyIdx}
                onClick={() => {
                  if (onSelectQuickReply) {
                    onSelectQuickReply(qr);
                    return;
                  }
                  setReplyText(qr.body);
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
                }}
                className={`w-full text-left px-2.5 py-1.5 rounded flex items-start justify-between gap-3 cursor-pointer ${
                  idx === activeQuickReplyIdx
                    ? "bg-[#e8f5f0] ring-1 ring-[#008069]/30"
                    : "hover:bg-[#f0f2f5]"
                }`}
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#111b21] flex items-center gap-1.5">
                    <span className="font-mono text-[#008069]">{qr.cmd}</span>
                    <span>{qr.title}</span>
                    {qr.isCustom && qr.staffName && (
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-[#e8f5f0] text-[#008069] font-medium">
                        {qr.staffName}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#54656f] truncate">{qr.body}</p>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
