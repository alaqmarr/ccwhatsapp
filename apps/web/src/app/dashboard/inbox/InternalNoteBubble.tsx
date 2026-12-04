"use client";

import React from "react";
import { Lock } from "lucide-react";
import {
  WhatsAppFormattedText,
  formatTimeIst,
  sanitizeLeakedAiJsonText,
  stripWhatsAppFormatting,
} from "@cc/ui";
import {
  MessageMediaRenderer,
  extractMessageMedia,
  type NormalizedMessageMedia,
} from "@/components/MediaAttachmentTools";
import type {
  ChatMessage,
  QuotedMessageRef,
  StaffOption,
} from "@/lib/inbox-server-data";
import { emphasizeMentions, extractQuotedReply } from "./inbox-helpers";
import { InternalNoteAcrioActions } from "./InternalNoteAcrioActions";
import { InternalNoteMistakeGuard } from "./InternalNoteMistakeGuard";

export const InternalNoteBubble = React.memo(function InternalNoteBubble({
  message: m,
  staffList,
  isHighlighted,
  isAssignedToCurrentUser,
  acrioActionBusyId,
  onJumpToQuotedMessage,
  onOpenMediaPreview,
  onOpenNewChatWithPhone,
  onCopyToast,
  onSendNoteInChat,
  onMoveNoteToReplyBox,
  onConfirmAcrioAction,
  onUploadCompanyDocForNote,
  onUseSuggestedReply,
}: {
  message: ChatMessage;
  staffList: StaffOption[];
  isHighlighted: boolean;
  isAssignedToCurrentUser: boolean;
  acrioActionBusyId: string | null;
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
}) {
  const isAcrioNote = m.senderName === "ACRIO";
  const quotedReply = extractQuotedReply(m);
  const noteMedia = extractMessageMedia(m);
  const isBusy = acrioActionBusyId === m.id;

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
            <Lock
              className={`w-3.5 h-3.5 shrink-0 ${
                isAcrioNote ? "text-[#008069]" : "text-amber-700"
              }`}
            />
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
          <span
            className={`font-normal text-[11px] tabular-nums shrink-0 ${
              isAcrioNote ? "text-[#667781]" : "text-amber-800/80"
            }`}
          >
            {formatTimeIst(m.createdAt)}
          </span>
        </div>

        {quotedReply && (
          <button
            type="button"
            onClick={() => onJumpToQuotedMessage(quotedReply)}
            className="w-full text-left mb-1.5 rounded-md px-2.5 py-1.5 bg-amber-100/85 hover:bg-amber-200/70 border-l-[3.5px] border-amber-600 transition cursor-pointer"
          >
            <div className="text-[11px] font-semibold text-amber-950 truncate">
              {quotedReply.senderName}
            </div>
            <div className="text-[12px] text-amber-900/85 line-clamp-2 leading-snug">
              {stripWhatsAppFormatting(quotedReply.body)}
            </div>
          </button>
        )}

        <WhatsAppFormattedText
          text={emphasizeMentions(
            isAcrioNote ? sanitizeLeakedAiJsonText(m.body) : m.body,
            staffList
          )}
          className="text-[13px] leading-relaxed"
          onPhoneClick={onOpenNewChatWithPhone}
        />

        {noteMedia && (
          <div className="mt-2">
            <MessageMediaRenderer
              media={noteMedia}
              onOpenPreview={onOpenMediaPreview}
            />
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
