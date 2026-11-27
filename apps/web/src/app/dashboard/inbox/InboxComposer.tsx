"use client";

import React, { useEffect, useState } from "react";
import {
  FileText,
  Link2,
  Lock,
  MapPin,
  Paperclip,
  Plus,
  SendHorizontal,
  Settings2,
  Truck,
  X,
  Zap,
} from "lucide-react";
import { MentionTextarea } from "@/components/MentionTextarea";
import type { StagedComposerAttachment } from "@/components/MediaAttachmentTools";
import type {
  ConversationDetailBundle,
  QuotedMessageRef,
  StaffOption,
} from "@/lib/inbox-server-data";
import { ComposerNonOwnerBanner } from "./ComposerNonOwnerBanner";
import { ComposerToolbarAndBars } from "./ComposerToolbarAndBars";
import { shouldRouteTextAsInternalNote } from "./inbox-helpers";

export type CombinedQuickReplyItem = {
  id?: string;
  cmd: string;
  title: string;
  body: string;
  isCustom?: boolean;
  staffName?: string;
};

export function InboxComposer({
  detail,
  staffList,
  isAssignedToCurrentUser,
  isAcrioHandling,
  composerMode,
  setComposerMode,
  windowOpen,
  replyText,
  setReplyText,
  replyingTo,
  setReplyingTo,
  stagedAttachment,
  setStagedAttachment,
  composerInputRef,
  matchingQuickReplies,
  showAttachmentPicker,
  showTrackPopover,
  showLocationPopover,
  showShortLinksPicker,
  showNoteForNonOwner,
  setShowNoteForNonOwner,
  takingOver,
  pendingCallback,
  onMarkPendingCallbackDone,
  onTakeOverChat,
  onToggleAttachmentPicker,
  onToggleTrackPopover,
  onToggleLocationPopover,
  onToggleShortLinksPicker,
  onOpenTemplateDialog,
  onOpenQuickRepliesModal,
  onJumpToQuotedMessage,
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
  replyText: string;
  setReplyText: (next: string | ((prev: string) => string)) => void;
  replyingTo: QuotedMessageRef | null;
  setReplyingTo: (ref: QuotedMessageRef | null) => void;
  stagedAttachment: StagedComposerAttachment | null;
  setStagedAttachment: (att: StagedComposerAttachment | null) => void;
  composerInputRef: React.RefObject<HTMLTextAreaElement | null>;
  matchingQuickReplies: CombinedQuickReplyItem[];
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
  } | null;
  onMarkPendingCallbackDone: () => void;
  onTakeOverChat: () => void;
  onToggleAttachmentPicker: () => void;
  onToggleTrackPopover: () => void;
  onToggleLocationPopover: () => void;
  onToggleShortLinksPicker: () => void;
  onOpenTemplateDialog: () => void;
  onOpenQuickRepliesModal: () => void;
  onJumpToQuotedMessage: (quoted: QuotedMessageRef) => void;
  onMoveDraftToNote: (text: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onShowToast: (msg: string) => void;
}) {
  const [showToolsMenu, setShowToolsMenu] = useState(false);

  useEffect(() => {
    if (!showToolsMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowToolsMenu(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showToolsMenu]);

  const activeConv = detail.conversation;
  const effectiveMode: "REPLY" | "TEMPLATE" | "NOTE" =
    !windowOpen && composerMode === "REPLY" ? "TEMPLATE" : composerMode;
  const isAtNote =
    effectiveMode === "NOTE" ||
    shouldRouteTextAsInternalNote(replyText, staffList);

  const canSend =
    Boolean(replyText.trim()) ||
    Boolean((effectiveMode === "REPLY" || isAtNote) && stagedAttachment);

  return (
    <>
      {pendingCallback && (
        <div className="px-4 py-2 bg-rose-50 border-t border-rose-200 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-rose-950 shrink-0">
          <span className="font-semibold">Callback requested</span>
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
            className="cc-press ml-auto px-3 py-1 rounded-full bg-[#00a884] hover:bg-[#008f6f] text-white font-semibold cursor-pointer"
          >
            Mark called
          </button>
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
          onSubmit={onSubmit}
          className={`px-2.5 sm:px-3.5 py-2 pb-safe border-t border-[#d1d7db] space-y-2 shrink-0 transition-colors duration-150 ${
            isAtNote ? "bg-[#fef9e7]" : "bg-[#f0f2f5]"
          }`}
        >
          <ComposerToolbarAndBars
            composerMode={effectiveMode}
            setComposerMode={setComposerMode}
            windowOpen={windowOpen}
            customLinksCount={detail.customLinks.length}
            stagedAttachment={stagedAttachment}
            setStagedAttachment={setStagedAttachment}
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
            matchingQuickReplies={matchingQuickReplies}
          />

          {!windowOpen && (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-white border border-[#d1d7db] px-3 py-2">
              <p className="text-xs text-[#54656f] truncate flex-1">
                24-hour chat window closed. Send a template to reopen this chat.
              </p>
              <button
                type="button"
                onClick={onOpenTemplateDialog}
                className="cc-press h-8 px-3 rounded-full bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <FileText className="w-3.5 h-3.5" />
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

          <div className="flex items-end gap-1.5 sm:gap-2 relative">
            <div className="flex items-center gap-0.5 shrink-0 pb-0.5 relative">
              <button
                type="button"
                onClick={() => setShowToolsMenu((v) => !v)}
                title="Attach, template, tracking, location, or quick replies"
                aria-label="Open chat tools"
                className={`cc-press w-9 h-9 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
                  showToolsMenu
                    ? "bg-[#00a884] text-white"
                    : "text-[#54656f] hover:bg-[#e2e7ea]"
                }`}
              >
                {showToolsMenu ? (
                  <X className="w-5 h-5" />
                ) : (
                  <Plus className="w-5 h-5" />
                )}
              </button>

              {windowOpen && (
                <button
                  type="button"
                  onClick={() => {
                    setShowToolsMenu(false);
                    onToggleAttachmentPicker();
                  }}
                  title="Attach photo, video, or PDF"
                  aria-label="Attach photo or PDF"
                  className={`cc-press hidden sm:inline-flex w-9 h-9 rounded-full items-center justify-center cursor-pointer transition-colors ${
                    showAttachmentPicker || stagedAttachment
                      ? "bg-[#e7fce3] text-[#008069]"
                      : "text-[#54656f] hover:bg-[#e2e7ea]"
                  }`}
                >
                  <Paperclip className="w-4 h-4" />
                </button>
              )}

              {showToolsMenu && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setShowToolsMenu(false)}
                  />
                  <div
                    style={{ ["--transform-origin" as string]: "bottom left" }}
                    className="cc-popover-in absolute left-0 bottom-full mb-2 w-56 rounded-2xl bg-white border border-neutral-200 shadow-xl py-1.5 z-40 text-xs"
                  >
                    {windowOpen && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowToolsMenu(false);
                          onToggleAttachmentPicker();
                        }}
                        className="w-full text-left px-3.5 py-2 hover:bg-neutral-50 flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                      >
                        <Paperclip className="w-4 h-4 text-[#00a884]" />
                        <span>Attach Photo / PDF</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setShowToolsMenu(false);
                        setComposerMode("TEMPLATE");
                        onOpenTemplateDialog();
                      }}
                      className="w-full text-left px-3.5 py-2 hover:bg-neutral-50 flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                    >
                      <FileText className="w-4 h-4 text-slate-600" />
                      <span>Send Template</span>
                    </button>

                    {windowOpen && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowToolsMenu(false);
                          onToggleTrackPopover();
                        }}
                        className="w-full text-left px-3.5 py-2 hover:bg-neutral-50 flex items-center gap-2.5 text-[#111b21] cursor-pointer"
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
                        className="w-full text-left px-3.5 py-2 hover:bg-neutral-50 flex items-center gap-2.5 text-[#111b21] cursor-pointer"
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
                        className="w-full text-left px-3.5 py-2 hover:bg-neutral-50 flex items-center gap-2.5 text-[#111b21] cursor-pointer"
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
                            composerInputRef.current?.focus();
                          }}
                          className="w-full text-left px-3.5 py-2 hover:bg-neutral-50 flex items-center gap-2.5 text-[#111b21] cursor-pointer"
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
                          className="w-full text-left px-3.5 py-2 hover:bg-neutral-50 flex items-center gap-2.5 text-[#54656f] cursor-pointer"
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
                enabled
                onPickMention={() => {
                  onShowToast(
                    "Tagged with @, so this will save as a private team note."
                  );
                }}
                people={staffList.map((s) => ({
                  id: s.id,
                  name: s.name,
                  role: s.role,
                }))}
                value={replyText}
                onChange={(v) => setReplyText(v)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && replyingTo) {
                    e.preventDefault();
                    setReplyingTo(null);
                    return;
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    onSubmit(e);
                  }
                }}
                placeholder={
                  isAtNote
                    ? "Write a private note for your team..."
                    : windowOpen
                    ? "Type a message (or / for quick replies, @ for team note)"
                    : "Type @teammate for a private team note..."
                }
                className={`w-full rounded-2xl px-3.5 py-2.5 text-sm text-[#111b21] placeholder:text-[#667781] resize-none focus:outline-none border transition-colors ${
                  isAtNote
                    ? "bg-white border-amber-400 focus:border-amber-500"
                    : "bg-white border-[#d1d7db] focus:border-[#00a884]"
                }`}
              />
            </div>

            {(windowOpen || isAtNote) && (
              <button
                type="submit"
                disabled={!canSend}
                title={isAtNote ? "Save private note" : "Send message"}
                aria-label={isAtNote ? "Save private note" : "Send message"}
                className={`cc-press w-10 h-10 rounded-full text-white flex items-center justify-center cursor-pointer disabled:opacity-45 shrink-0 mb-0.5 ${
                  isAtNote
                    ? "bg-amber-600 hover:bg-amber-700"
                    : "bg-[#00a884] hover:bg-[#008f6f]"
                }`}
              >
                {isAtNote ? (
                  <Lock className="w-4 h-4" />
                ) : (
                  <SendHorizontal className="w-4 h-4" />
                )}
              </button>
            )}
          </div>
        </form>
      )}
    </>
  );
}
