"use client";

import React, { useEffect, useState } from "react";
import { Check, Clock, FileText, Loader2, Paperclip, Send, X } from "lucide-react";
import {
  AiThinkingOrb,
  LiveCountdownBadge,
  ThinkingLine,
  WhatsAppFormattedText,
} from "@cc/ui";
import type { ChatMessage, QuotedMessageRef } from "@/lib/inbox-server-data";

function sanitizeWindowErrorText(raw?: string | null): string {
  return String(raw || "")
    .replace(/\s*\(window_expires_at\s*<=\s*now\)/gi, "")
    .replace(/\b24-hour customer service window is closed\.?/gi, "24-hour WhatsApp chat window is closed.")
    .trim();
}

function isSendClaimActionLabel(act: Record<string, unknown> | string): boolean {
  const label =
    typeof act === "string"
      ? act
      : String(act.detail || act.type || "");
  return /^(?:sent reply to customer|shared .+ with customer|sent .+ to customer)/i.test(
    label.trim()
  );
}

interface PendingActionData {
  id?: string;
  status?: string;
  title?: string;
  messageText?: string;
  sourceLabel?: string;
  decidedByStaffName?: string;
  resolvedReason?: string;
  error?: string;
  attachment?: {
    url?: string;
    fileName?: string;
    mediaType?: string;
  } | null;
  candidateOptions?: Array<{
    id: string;
    title: string;
    sourceLabel: string;
    mediaUrl: string;
    mediaType: string;
    fileName: string;
    messageText?: string;
  }>;
}

export function InternalNoteAcrioActions({
  message: m,
  quotedReply,
  isBusy,
  isAssignedToCurrentUser,
  windowOpen,
  onOpenTemplateDialog,
  onMoveNoteToReplyBox,
  onConfirmAcrioAction,
  onUploadCompanyDocForNote,
  onCopyToast,
  onUseSuggestedReply,
}: {
  message: ChatMessage;
  quotedReply: QuotedMessageRef | null;
  isBusy: boolean;
  isAssignedToCurrentUser: boolean;
  windowOpen?: boolean;
  onOpenTemplateDialog?: () => void;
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
  onCopyToast: (msg: string) => void;
  onUseSuggestedReply: (reply: string) => void;
}) {
  const [schedLocalStatus, setSchedLocalStatus] = useState<
    "PENDING" | "DONE" | "CANCELLED" | null
  >(null);
  const [schedBusy, setSchedBusy] = useState(false);

  const meta = m.metadata;
  const scheduledTask =
    meta && typeof meta.scheduledTask === "object" && meta.scheduledTask !== null
      ? (meta.scheduledTask as {
          id?: string;
          title?: string;
          status?: "PENDING" | "DONE" | "CANCELLED";
          dueAt?: string | null;
          dueLabel?: string;
          scheduledMessageText?: string;
          assignedStaffName?: string;
          customerName?: string;
          sentMessageId?: string | null;
          completedByName?: string | null;
          lastSendError?: string | null;
        })
      : null;

  useEffect(() => {
    setSchedLocalStatus(null);
  }, [scheduledTask?.id, scheduledTask?.status, scheduledTask?.dueAt]);

  if (!meta) return null;

  const effectiveSchedStatus: "PENDING" | "DONE" | "CANCELLED" =
    scheduledTask?.status === "DONE" || scheduledTask?.status === "CANCELLED"
      ? scheduledTask.status
      : schedLocalStatus ?? "PENDING";

  const pa =
    typeof meta.pendingAction === "object" && meta.pendingAction !== null
      ? (meta.pendingAction as PendingActionData)
      : null;

  const cleanPendingError = sanitizeWindowErrorText(pa?.error);
  const isPaWindowClosed =
    pa?.status === "FAILED" &&
    (windowOpen === false ||
      /24-hour|window_expires_at|window is closed|approved .*template/i.test(
        pa?.error || ""
      ));
  const showTemplateRecoveryForPa = isPaWindowClosed && windowOpen === false;

  const hasChoices =
    Boolean(pa) &&
    Array.isArray(pa?.candidateOptions) &&
    (pa?.candidateOptions?.length ?? 0) > 1;

  const isTextChoiceList =
    hasChoices &&
    Boolean(
      pa?.candidateOptions?.some((o) => Boolean(o.messageText) && !o.mediaUrl)
    );

  const missingDoc =
    typeof meta.missingCompanyDoc === "object" &&
    meta.missingCompanyDoc !== null &&
    (meta.missingCompanyDoc as { status?: string }).status === "NEEDS_UPLOAD"
      ? (meta.missingCompanyDoc as {
          slug?: string;
          title?: string;
          keywords?: string;
        })
      : null;

  const rawActionsExecuted = Array.isArray(meta.actionsExecuted)
    ? (meta.actionsExecuted as (Record<string, unknown> | string)[])
    : [];

  const actionsExecuted = rawActionsExecuted.filter((act) => {
    const label =
      typeof act === "string"
        ? act
        : String(act.detail || act.type || "");
    if (
      (pa?.status === "FAILED" ||
        pa?.status === "CONFIRMED" ||
        pa?.status === "RESOLVED") &&
      isSendClaimActionLabel(act)
    ) {
      return false;
    }
    if (
      scheduledTask &&
      effectiveSchedStatus !== "PENDING" &&
      /^Scheduled follow-up message for /i.test(label.trim())
    ) {
      return false;
    }
    return true;
  });

  const suggestedReply =
    !meta.pendingAction &&
    !meta.missingCompanyDoc &&
    typeof meta.suggestedReply === "string" &&
    meta.suggestedReply.trim()
      ? meta.suggestedReply
      : null;

  const suggestedReplyUsed =
    typeof meta.suggestedReplyUsed === "object" &&
    meta.suggestedReplyUsed !== null
      ? (meta.suggestedReplyUsed as { usedByStaffName?: string })
      : null;

  return (
    <>
      {pa &&
        (pa.status === "CONFIRMED" ? (
          <div className="mt-2 pt-2 border-t border-neutral-200/80 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800">
            <Check className="w-3.5 h-3.5 text-emerald-700" />
            <span>
              Confirmed &amp; shared with client
              {pa.decidedByStaffName ? ` by ${pa.decidedByStaffName}` : ""}
            </span>
          </div>
        ) : pa.status === "RESOLVED" ? (
          <div className="mt-2 pt-2 border-t border-neutral-200/80 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800">
            <Check className="w-3.5 h-3.5 text-emerald-700" />
            <span>
              {pa.resolvedReason || "Handled in chat"}
              {pa.decidedByStaffName ? ` by ${pa.decidedByStaffName}` : ""}
            </span>
          </div>
        ) : pa.status === "CANCELLED" ? (
          <div className="mt-2 pt-2 border-t border-neutral-200/80 flex items-center gap-1.5 text-[11px] font-medium text-neutral-600">
            <X className="w-3.5 h-3.5" />
            <span>
              Action cancelled
              {pa.decidedByStaffName ? ` by ${pa.decidedByStaffName}` : ""}
            </span>
          </div>
        ) : (
          <div className="mt-2.5 rounded-xl bg-white border border-neutral-200/80 p-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-900">
                {isTextChoiceList
                  ? "Choose how to send this in the customer's WhatsApp chat:"
                  : hasChoices
                  ? "Select which document to confirm & send to client:"
                  : pa.title || "Confirm client action"}
              </span>
              {!hasChoices && pa.attachment?.fileName && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#e8f5f0] text-[#008069] border border-emerald-200/80 text-[11px] font-medium max-w-full">
                  <FileText className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {pa.attachment.fileName}
                    {pa.sourceLabel ? ` (${pa.sourceLabel})` : ""}
                  </span>
                </span>
              )}
            </div>

            {hasChoices && pa.candidateOptions ? (
              <div className="space-y-1.5">
                {pa.candidateOptions.map((opt, idx) => (
                  <div
                    key={opt.id}
                    className="rounded-lg border border-neutral-200/80 bg-slate-50/70 px-2.5 py-2 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[11.5px] font-semibold text-slate-900 truncate">
                        {idx + 1}. {opt.title}
                      </div>
                      {opt.messageText && !opt.mediaUrl ? (
                        <div className="mt-1 text-[12px] text-[#111b21] bg-white border border-neutral-200/80 rounded-lg px-2 py-1 font-medium">
                          {opt.messageText}
                        </div>
                      ) : (
                        <div className="text-[10.5px] text-neutral-600 truncate">
                          Source: {opt.sourceLabel} • {opt.fileName}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {opt.mediaUrl && (
                        <a
                          href={opt.mediaUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="cc-btn cc-btn-sm cc-btn-secondary"
                        >
                          View
                        </a>
                      )}
                      {opt.messageText && !opt.mediaUrl && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            onMoveNoteToReplyBox(
                              opt.messageText || "",
                              quotedReply
                            )
                          }
                          className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
                        >
                          Edit in Reply Box
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          onConfirmAcrioAction(m.id, "CONFIRM", opt.id)
                        }
                        className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
                      >
                        {isBusy ? (
                          <AiThinkingOrb
                            state="working"
                            size={20}
                            theme="dark"
                            label="Executing ACRIO action"
                          />
                        ) : (
                          <Check className="w-3 h-3" />
                        )}
                        <span>
                          {isBusy
                            ? "Sending..."
                            : opt.messageText && !opt.mediaUrl
                            ? "Send in Chat"
                            : "Confirm & Send"}
                        </span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              pa.messageText && (
                <div className="bg-[#f8fafc] border border-neutral-200 rounded-lg px-2.5 py-2">
                  <WhatsAppFormattedText
                    text={pa.messageText}
                    className="text-[12.5px] leading-relaxed text-[#111b21]"
                  />
                </div>
              )
            )}

            {pa.status === "FAILED" && cleanPendingError && (
              <p className="text-[11px] text-rose-700">
                {showTemplateRecoveryForPa
                  ? "Could not send: 24-hour WhatsApp chat window is closed. Send an approved template instead."
                  : `Previous send failed: ${cleanPendingError}`}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {showTemplateRecoveryForPa && onOpenTemplateDialog ? (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onOpenTemplateDialog}
                  className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Send Template</span>
                </button>
              ) : (
                !hasChoices && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onConfirmAcrioAction(m.id, "CONFIRM")}
                    className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
                  >
                    {isBusy ? (
                      <AiThinkingOrb
                        state="working"
                        size={20}
                        theme="dark"
                        label="Sharing with client"
                      />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isBusy
                        ? "Sharing with client..."
                        : pa.status === "FAILED"
                        ? "Retry & Share with Client"
                        : "Confirm & Share with Client"}
                    </span>
                  </button>
                )
              )}
              {!hasChoices && pa.attachment?.url && (
                <a
                  href={pa.attachment.url}
                  target="_blank"
                  rel="noreferrer"
                  className="cc-btn cc-btn-sm cc-btn-secondary"
                >
                  View File
                </a>
              )}
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onConfirmAcrioAction(m.id, "CANCEL")}
                className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer disabled:opacity-50"
              >
                {showTemplateRecoveryForPa ? "Dismiss" : "Cancel"}
              </button>
            </div>
            {isBusy && (
              <div className="pt-2 border-t border-neutral-200/80 flex items-center gap-2">
                <AiThinkingOrb
                  state="working"
                  size={20}
                  theme="light"
                  label="Running ACRIO action"
                />
                <ThinkingLine
                  steps={[
                    "Preparing attachment and message...",
                    "Sending update to customer chat...",
                  ]}
                  size="xs"
                  showTrack
                />
              </div>
            )}
          </div>
        ))}

      {missingDoc && (
        <div className="mt-2.5 rounded-xl bg-white border border-neutral-200/80 p-2.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-slate-900 font-medium">
            Upload once to save permanently &amp; confirm sharing:
          </span>
          <label
            className={`cc-btn cc-btn-sm cc-btn-primary cursor-pointer ${
              isBusy ? "opacity-50 pointer-events-none" : ""
            }`}
          >
            {isBusy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Paperclip className="w-3.5 h-3.5" />
            )}
            <span>
              {isBusy
                ? "Uploading..."
                : `Upload ${missingDoc.title || "Document"}`}
            </span>
            <input
              type="file"
              accept=".pdf,image/*"
              className="hidden"
              disabled={isBusy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) {
                  onUploadCompanyDocForNote(m.id, missingDoc, f);
                }
              }}
            />
          </label>
        </div>
      )}

      {scheduledTask && scheduledTask.scheduledMessageText && (
        <div
          className={`mt-2.5 rounded-xl border p-3 space-y-2 ${
            effectiveSchedStatus === "DONE"
              ? "bg-emerald-50/60 border-emerald-200"
              : effectiveSchedStatus === "CANCELLED"
              ? "bg-neutral-50 border-neutral-200"
              : "bg-[#f4fbf8] border-[#008069]/30"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={`inline-flex items-center gap-1.5 text-[11.5px] font-semibold ${
                effectiveSchedStatus === "CANCELLED"
                  ? "text-neutral-600"
                  : "text-[#008069]"
              }`}
            >
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>
                Scheduled follow-up
                {scheduledTask.customerName
                  ? ` for ${scheduledTask.customerName}`
                  : ""}
              </span>
            </span>
            {effectiveSchedStatus === "DONE" ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10.5px] font-semibold">
                <Check className="w-3 h-3" />
                <span>
                  {scheduledTask.sentMessageId ? "Sent to client" : "Completed"}
                  {scheduledTask.completedByName
                    ? ` by ${scheduledTask.completedByName}`
                    : ""}
                </span>
              </span>
            ) : effectiveSchedStatus === "CANCELLED" ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-neutral-200 text-neutral-700 text-[10.5px] font-semibold">
                <X className="w-3 h-3" />
                <span>
                  Cancelled
                  {scheduledTask.completedByName
                    ? ` by ${scheduledTask.completedByName}`
                    : ""}
                </span>
              </span>
            ) : (
              <LiveCountdownBadge
                targetIso={scheduledTask.dueAt}
                prefix="Sends in"
                dueNowLabel="Sending now..."
                mode="sending"
              />
            )}
          </div>

          <div className="rounded-lg bg-white border border-neutral-200 px-3 py-2">
            <WhatsAppFormattedText
              text={scheduledTask.scheduledMessageText}
              className="text-[12.5px] leading-relaxed text-[#111b21]"
            />
          </div>

          {effectiveSchedStatus === "PENDING" && scheduledTask.lastSendError && (
            <p className="text-[11px] text-rose-700">
              {sanitizeWindowErrorText(scheduledTask.lastSendError)}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#54656f]">
            <span>
              {scheduledTask.dueLabel ? `Scheduled: ${scheduledTask.dueLabel}` : ""}
              {scheduledTask.assignedStaffName
                ? `${scheduledTask.dueLabel ? " • " : ""}Owner: ${scheduledTask.assignedStaffName}`
                : ""}
            </span>
            {effectiveSchedStatus === "PENDING" && scheduledTask.id && (
              <div className="flex items-center gap-1.5">
                {windowOpen === false && onOpenTemplateDialog ? (
                  <button
                    type="button"
                    disabled={schedBusy}
                    onClick={onOpenTemplateDialog}
                    className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3 h-3" />
                    <span>Send Template</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={schedBusy}
                    onClick={async () => {
                      if (!scheduledTask.id || schedBusy) return;
                      setSchedBusy(true);
                      try {
                        const res = await fetch("/api/tasks", {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            id: scheduledTask.id,
                            action: "send_now",
                          }),
                        });
                        const data = await res.json().catch(() => ({}));
                        if (res.ok && data?.ok) {
                          setSchedLocalStatus("DONE");
                          onCopyToast("Scheduled follow-up sent to client.");
                        } else {
                          onCopyToast(data?.error || "Could not send message.");
                        }
                      } finally {
                        setSchedBusy(false);
                      }
                    }}
                    className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3 h-3" />
                    <span>{schedBusy ? "Sending..." : "Send Now"}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={schedBusy}
                  onClick={async () => {
                    if (!scheduledTask.id || schedBusy) return;
                    setSchedBusy(true);
                    try {
                      const res = await fetch("/api/tasks", {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          id: scheduledTask.id,
                          status: "CANCELLED",
                        }),
                      });
                      if (res.ok) {
                        setSchedLocalStatus("CANCELLED");
                        onCopyToast("Scheduled follow-up cancelled.");
                      }
                    } finally {
                      setSchedBusy(false);
                    }
                  }}
                  className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer disabled:opacity-50"
                >
                  <span>Cancel</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {actionsExecuted.length > 0 && (
        <div className="mt-2 pt-2 border-t border-neutral-200/80 flex flex-wrap gap-1.5">
          {actionsExecuted.map((act, idx) => (
            <span
              key={`${m.id}_act_${idx}`}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#e8f5f0] text-[#008069] border border-emerald-200 text-[11px] font-semibold max-w-full"
            >
              <Check className="w-3 h-3 shrink-0" />
              <span className="truncate">
                {typeof act === "string"
                  ? act
                  : String(act.detail || act.type || "Action done")}
              </span>
            </span>
          ))}
        </div>
      )}

      {suggestedReply &&
        (suggestedReplyUsed ? (
          <div className="mt-2 pt-2 border-t border-neutral-200/80 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800">
            <Check className="w-3.5 h-3.5 text-emerald-700" />
            <span>
              Reply sent
              {suggestedReplyUsed.usedByStaffName
                ? ` by ${suggestedReplyUsed.usedByStaffName}`
                : ""}
            </span>
          </div>
        ) : (
          <div className="mt-2 pt-2 border-t border-neutral-200/80 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-slate-700">
              Suggested reply ready:
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(suggestedReply);
                  onCopyToast("Suggested reply copied.");
                }}
                className="cc-pill cc-pill-sm bg-white border border-neutral-200 text-slate-700 hover:bg-neutral-50 text-[11px] font-medium cursor-pointer"
              >
                <span>Copy</span>
              </button>
              {isAssignedToCurrentUser && (
                <button
                  type="button"
                  onClick={() => onUseSuggestedReply(suggestedReply)}
                  className="cc-pill cc-pill-sm bg-[#00a884] hover:bg-[#008f6f] text-white text-[11px] font-semibold cursor-pointer"
                >
                  <span>Use Reply</span>
                </button>
              )}
            </div>
          </div>
        ))}
    </>
  );
}
