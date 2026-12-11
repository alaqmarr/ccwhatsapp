"use client";

import React, { useMemo, useState } from "react";
import { AtSign, Loader2, Lock, ShieldCheck, UserCheck } from "lucide-react";
import { AiThinkingOrb } from "@cc/ui";
import { MentionTextarea } from "@/components/MentionTextarea";
import type { StaffOption } from "@/lib/inbox-server-data";

export function ComposerNonOwnerBanner({
  isAcrioHandling,
  assignedStaffName,
  assignedTeamName,
  showNoteForNonOwner,
  setShowNoteForNonOwner,
  takingOver,
  onTakeOverChat,
  composerInputRef,
  staffList,
  replyText,
  setReplyText,
  onSubmit,
}: {
  isAcrioHandling: boolean;
  assignedStaffName?: string | null;
  assignedTeamName?: string | null;
  showNoteForNonOwner: boolean;
  setShowNoteForNonOwner: React.Dispatch<React.SetStateAction<boolean>>;
  setComposerMode: (m: "REPLY" | "TEMPLATE" | "NOTE") => void;
  composerMode: "REPLY" | "TEMPLATE" | "NOTE";
  windowOpen?: boolean;
  takingOver: boolean;
  onTakeOverChat: () => void;
  composerInputRef: React.RefObject<HTMLTextAreaElement | null>;
  staffList: StaffOption[];
  replyText: string;
  setReplyText: (next: string | ((prev: string) => string)) => void;
  onSubmit: (
    e: React.FormEvent,
    modeOverride?: "REPLY" | "TEMPLATE" | "NOTE"
  ) => Promise<boolean | void> | boolean | void;
}) {
  const [submittingNote, setSubmittingNote] = useState(false);
  const firstAssignee = assignedStaffName?.split(" ")[0] || "Teammate";
  const mentionPeople = useMemo(
    () =>
      staffList.map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
      })),
    [staffList]
  );

  async function submitNonOwnerNote(e: React.FormEvent) {
    e.preventDefault();
    if (submittingNote || !replyText.trim()) return;
    setSubmittingNote(true);
    try {
      const ok = await onSubmit(e, "NOTE");
      if (ok !== false) {
        setShowNoteForNonOwner(false);
      }
    } finally {
      setSubmittingNote(false);
    }
  }

  return (
    <div className="px-3 sm:px-4 py-2.5 border-t border-[#d1d7db] bg-neutral-50 space-y-2 shrink-0">
      <div
        className={`rounded-xl border bg-white px-3 sm:px-3.5 py-2.5 cc-bubble-surface flex items-center justify-between gap-2.5 ${
          isAcrioHandling ? "border-emerald-200/90" : "border-amber-200/90"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {isAcrioHandling ? (
            <div className="w-7 h-7 rounded-full bg-emerald-50 border border-emerald-200/80 flex items-center justify-center shrink-0">
              <AiThinkingOrb
                state="listening"
                size={20}
                theme="light"
                paused
                label="ACRIO is handling this chat"
              />
            </div>
          ) : (
            <div className="w-7 h-7 rounded-full bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-3.5 h-3.5" />
            </div>
          )}
          <div className="min-w-0">
            <div className="text-xs font-semibold text-neutral-900 truncate">
              {isAcrioHandling ? (
                "Handled by ACRIO"
              ) : (
                <>
                  <span className="sm:hidden">Handled by {firstAssignee}</span>
                  <span className="hidden sm:inline">
                    Currently handled by {assignedStaffName || "another teammate"}
                    {assignedTeamName ? ` (${assignedTeamName})` : ""}
                  </span>
                </>
              )}
            </div>
            <p className="hidden sm:block text-[11px] text-neutral-600 truncate">
              Take over the chat to reply, or type @ to ping a teammate.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              const nextOpen = !showNoteForNonOwner;
              setShowNoteForNonOwner(nextOpen);
              if (!nextOpen) return;

              let nextCursorPos = replyText.length;
              if (!replyText.trim().startsWith("@")) {
                if (!replyText.includes("@")) {
                  const hasExisting = replyText.trim().length > 0;
                  setReplyText(hasExisting ? `@ ${replyText}` : "@");
                  nextCursorPos = 1;
                } else {
                  nextCursorPos = replyText.lastIndexOf("@") + 1;
                }
              } else {
                nextCursorPos =
                  replyText.trim() === "@"
                    ? replyText.indexOf("@") + 1
                    : replyText.length;
              }

              requestAnimationFrame(() => {
                setTimeout(() => {
                  const el = composerInputRef.current;
                  if (!el) return;
                  el.focus();
                  const pos = Math.min(nextCursorPos, el.value.length);
                  el.setSelectionRange(pos, pos);
                }, 20);
              });
            }}
            title="Ping a teammate or @ACRIO privately"
            aria-label="Ping a teammate privately"
            className={`cc-press cc-btn cc-btn-sm min-h-[44px] sm:min-h-0 border text-xs font-medium cursor-pointer ${
              showNoteForNonOwner
                ? "border-amber-400 bg-amber-100 text-amber-950"
                : "border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-700"
            }`}
          >
            <AtSign className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Ping</span>
          </button>
          <button
            type="button"
            disabled={takingOver}
            onClick={onTakeOverChat}
            className="cc-press cc-btn cc-btn-sm min-h-[44px] sm:min-h-0 bg-[#008069] hover:bg-[#006b57] text-white text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            {takingOver ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <UserCheck className="w-3.5 h-3.5" />
            )}
            <span className="sm:hidden">
              {takingOver ? "..." : "Take Over"}
            </span>
            <span className="hidden sm:inline">
              {takingOver
                ? "Taking over..."
                : isAcrioHandling
                ? "Take Over Chat"
                : `Take Over from ${firstAssignee}`}
            </span>
          </button>
        </div>
      </div>

      {showNoteForNonOwner && (
        <form
          onSubmit={(e) => void submitNonOwnerNote(e)}
          className="flex items-end gap-1.5 bg-[#fef9e7] border border-amber-200 rounded-lg p-2"
        >
          <MentionTextarea
            textareaRef={composerInputRef}
            rows={2}
            enabled
            people={mentionPeople}
            value={replyText}
            onChange={(v) => setReplyText(v)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submitNonOwnerNote(e);
              }
            }}
            placeholder="@teammate or @ACRIO (private note only)..."
            className="w-full rounded-md px-2.5 py-1.5 text-xs bg-white border border-amber-300 focus:outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-400/40 resize-none"
          />
          <button
            type="submit"
            disabled={!replyText.trim() || submittingNote}
            className="h-11 sm:h-9 px-3 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
          >
            {submittingNote ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Lock className="w-3 h-3" />
            )}
            <span>{submittingNote ? "Saving..." : "Note"}</span>
          </button>
        </form>
      )}
    </div>
  );
}
