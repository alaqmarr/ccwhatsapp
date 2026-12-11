"use client";

import React from "react";
import Link from "next/link";
import type { StaffTaskRecord } from "@cc/database";
import {
  Check,
  Clock,
  Copy,
  ExternalLink,
  Paperclip,
  Pencil,
  Phone,
  Send,
  Trash2,
  User,
} from "lucide-react";
import {
  AiThinkingOrb,
  LiveCountdownBadge,
  WhatsAppFormattedText,
} from "@cc/ui";
import type { TaskStaffOption } from "./TaskCreateForm";
import { TaskInlineEditForm, type TaskEditValues } from "./TaskInlineEditForm";

export type TaskBucket = "OVERDUE" | "TODAY" | "UPCOMING" | "DONE";

function formatTaskPriorityLabel(priority: string): string {
  switch (String(priority || "").trim().toUpperCase()) {
    case "URGENT":
      return "Urgent";
    case "HIGH":
      return "High";
    default:
      return "Normal";
  }
}

function formatAttachmentMediaLabel(
  mediaType: string,
  fileName?: string | null,
  mimeType?: string | null
): string {
  const upper = String(mediaType || "").trim().toUpperCase();
  if (
    upper === "DOCUMENT" &&
    (/\.pdf$/i.test(fileName || "") || mimeType === "application/pdf")
  ) {
    return "PDF";
  }
  switch (upper) {
    case "DOCUMENT":
      return "Document";
    case "IMAGE":
      return "Image";
    case "VIDEO":
      return "Video";
    case "AUDIO":
      return "Audio";
    default: {
      const normalized = upper
        .toLowerCase()
        .replace(/[_-]+/g, " ")
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
      return normalized || "File";
    }
  }
}

export const TaskRowCard = React.memo(function TaskRowCard({
  task: t,
  sectionKey,
  isOverdue,
  isRowBusy,
  isEditing,
  isConfirmingDelete,
  staffList,
  onToggleStatus,
  onReassign,
  onSendNow,
  onReschedule,
  onToggleEdit,
  onSaveEdit,
  onCancelEdit,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onCopyPhone,
}: {
  task: StaffTaskRecord;
  sectionKey: TaskBucket;
  isOverdue: boolean;
  isRowBusy: boolean;
  isEditing: boolean;
  isConfirmingDelete: boolean;
  staffList: TaskStaffOption[];
  onToggleStatus: (t: StaffTaskRecord) => void;
  onReassign: (t: StaffTaskRecord, staffId: string) => void;
  onSendNow: (t: StaffTaskRecord) => void;
  onReschedule: (
    t: StaffTaskRecord,
    opts: { snoozeMinutes?: number; dueText?: string }
  ) => void;
  onToggleEdit: (t: StaffTaskRecord, currentlyEditing: boolean) => void;
  onSaveEdit: (t: StaffTaskRecord, values: TaskEditValues) => void | Promise<void>;
  onCancelEdit: () => void;
  onRequestDelete: (id: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (t: StaffTaskRecord) => void;
  onCopyPhone: (phone: string) => void;
}) {
  const isDone = t.status === "DONE";
  const hasAttachment = Boolean(t.scheduledAttachment?.url);
  const isCrmAction = Boolean(
    t.scheduledAction?.type &&
      !hasAttachment &&
      !t.scheduledMessageText?.trim()
  );
  const isAutoScheduled =
    Boolean(t.scheduledAction?.type) ||
    (Boolean(t.autoSendToClient) &&
      Boolean(t.scheduledMessageText?.trim() || hasAttachment));

  return (
    <div
      className={`p-3.5 sm:px-4 space-y-3 border-b border-neutral-200 transition-colors border-l-4 ${
        isOverdue
          ? "border-l-rose-500 bg-white hover:bg-neutral-50/70"
          : sectionKey === "TODAY"
          ? "border-l-amber-400 bg-white hover:bg-neutral-50/70"
          : isDone
          ? "border-l-transparent bg-neutral-50/70 opacity-85"
          : "border-l-emerald-500/40 bg-white hover:bg-neutral-50/60"
      }`}
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-2 sm:gap-3 min-w-0 flex-1">
          <button
            type="button"
            role="checkbox"
            aria-checked={isDone}
            aria-label={
              isDone ? `Mark "${t.title}" as not done` : `Mark "${t.title}" as done`
            }
            disabled={isRowBusy}
            onClick={() => onToggleStatus(t)}
            title={isDone ? "Reopen task" : "Mark task done"}
            className="-ml-2 -mt-2 sm:ml-0 sm:mt-0.5 min-w-[44px] min-h-[44px] sm:min-w-5 sm:min-h-5 sm:w-5 sm:h-5 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <span
              className={`w-5 h-5 rounded-md border flex items-center justify-center ${
                isDone
                  ? "bg-[#008069] border-[#008069] text-white"
                  : "bg-white border-neutral-300 hover:border-[#008069]"
              }`}
            >
              {isDone && <Check className="w-3.5 h-3.5" />}
            </span>
          </button>

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`text-sm font-semibold ${
                  isDone ? "line-through text-neutral-500" : "text-neutral-900"
                }`}
              >
                {t.title}
              </span>
              {t.source === "ACRIO_NOTE" && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#e8f5f0] border border-emerald-200 text-[#008069] text-[11px] font-semibold">
                  <AiThinkingOrb
                    state="breathing"
                    size={20}
                    theme="light"
                    paused
                    label="Created by ACRIO"
                  />
                  <span>via @ACRIO</span>
                </span>
              )}
              {t.priority !== "NORMAL" && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                    t.priority === "URGENT"
                      ? "bg-rose-100 text-rose-800"
                      : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {formatTaskPriorityLabel(t.priority)}
                </span>
              )}
            </div>

            {t.description && (
              <p className="text-xs text-neutral-600 leading-relaxed line-clamp-2">
                {t.description}
              </p>
            )}

            {isAutoScheduled && (
              <div className="rounded-lg bg-[#f4fbf8] border border-[#008069]/25 px-3 py-2 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[#008069]">
                    {isCrmAction
                      ? "Scheduled action"
                      : hasAttachment
                      ? "Scheduled file share"
                      : "Scheduled WhatsApp message"}
                  </span>
                  {t.sentAt || (isDone && isCrmAction) ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">
                      <Check className="w-3 h-3" />
                      <span>
                        {isCrmAction ? "Executed" : "Sent to client"}
                      </span>
                    </span>
                  ) : !isDone ? (
                    <LiveCountdownBadge
                      targetIso={t.dueAt}
                      prefix={isCrmAction ? "Runs in" : "Sends in"}
                      dueNowLabel={
                        isCrmAction ? "Running now..." : "Sending now..."
                      }
                      mode="sending"
                    />
                  ) : null}
                </div>
                {t.scheduledAttachment?.url && (
                  <div className="rounded-md bg-white border border-neutral-200 px-2.5 py-1.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Paperclip className="w-3.5 h-3.5 text-[#008069] shrink-0" />
                      <span className="text-xs font-medium text-neutral-900 truncate">
                        {t.scheduledAttachment.title ||
                          t.scheduledAttachment.fileName ||
                          "Attached file"}
                      </span>
                      {t.scheduledAttachment.mediaType && (
                        <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-600 text-[11px] font-semibold shrink-0">
                          {formatAttachmentMediaLabel(
                            t.scheduledAttachment.mediaType,
                            t.scheduledAttachment.fileName,
                            t.scheduledAttachment.mimeType
                          )}
                        </span>
                      )}
                    </div>
                    <a
                      href={t.scheduledAttachment.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] font-semibold text-[#008069] hover:underline shrink-0"
                    >
                      View
                    </a>
                  </div>
                )}
                {t.scheduledAction?.type && (
                  <div className="rounded-md bg-white border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-900">
                    {t.scheduledAction.label || t.title}
                  </div>
                )}
                {t.scheduledMessageText?.trim() && (
                  <div className="rounded-md bg-white border border-neutral-200 px-2.5 py-1.5">
                    <WhatsAppFormattedText
                      text={t.scheduledMessageText}
                      className="text-xs leading-relaxed text-neutral-900"
                    />
                  </div>
                )}
                {t.sendError && !t.sentAt && (
                  <p className="text-[11px] text-rose-700 font-medium">
                    {t.sendError}
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-500 pt-0.5">
              {(t.customerName || t.customerPhone) && (
                <span className="inline-flex items-center gap-1.5 font-medium text-neutral-700">
                  <User className="w-3 h-3 text-neutral-500" />
                  {t.customerName && <span>{t.customerName}</span>}
                  {t.customerPhone && (
                    <>
                      <a
                        href={`tel:${t.customerPhone}`}
                        className="inline-flex items-center gap-0.5 text-[#008069] hover:underline font-mono"
                        title={`Call ${t.customerPhone}`}
                      >
                        <Phone className="w-3 h-3" />
                        <span>{t.customerPhone}</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => onCopyPhone(t.customerPhone)}
                        title="Copy phone number"
                        aria-label={`Copy phone number for ${
                          t.customerName || t.customerPhone
                        }`}
                        className="min-w-[44px] min-h-[44px] sm:min-w-6 sm:min-h-6 inline-flex items-center justify-center rounded-lg hover:bg-neutral-100 text-neutral-500 hover:text-neutral-800 cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </>
                  )}
                </span>
              )}
              {t.dueLabel && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold ${
                    isOverdue
                      ? "bg-rose-100 text-rose-800"
                      : isDone
                      ? "bg-neutral-100 text-neutral-600"
                      : "bg-amber-50 text-amber-900 border border-amber-200"
                  }`}
                >
                  <Clock className="w-3 h-3" />
                  <span>
                    {isOverdue ? `Overdue · ${t.dueLabel}` : t.dueLabel}
                  </span>
                </span>
              )}
              {!isAutoScheduled && !isDone && t.dueAt && (
                <LiveCountdownBadge
                  targetIso={t.dueAt}
                  prefix="Due in"
                  overduePrefix="Overdue"
                  mode="due"
                />
              )}
              {t.createdByName && <span>Requested by {t.createdByName}</span>}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full pl-8 lg:pl-0">
          <select
            aria-label="Assign task to team member"
            disabled={isRowBusy}
            value={t.assignedStaffId || ""}
            onChange={(e) => onReassign(t, e.target.value)}
            className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1 min-h-[44px] sm:min-h-8 text-xs text-neutral-800"
          >
            <option value="">Unassigned</option>
            {staffList.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          {!isDone && isAutoScheduled && t.conversationId && (
            <button
              type="button"
              disabled={isRowBusy}
              onClick={() => onSendNow(t)}
              className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer"
            >
              <Send className="w-3 h-3" />
              <span>{isCrmAction ? "Run Now" : "Send Now"}</span>
            </button>
          )}

          {!isDone && (
            <div className="inline-flex items-center rounded-lg border border-neutral-200 bg-neutral-50 p-0.5 text-[11px] font-medium text-neutral-700">
              <button
                type="button"
                disabled={isRowBusy}
                onClick={() => onReschedule(t, { snoozeMinutes: 30 })}
                className="px-2.5 py-1 min-h-[44px] sm:min-h-6 rounded hover:bg-white cursor-pointer"
                title="Snooze 30 minutes"
              >
                +30m
              </button>
              <button
                type="button"
                disabled={isRowBusy}
                onClick={() => onReschedule(t, { snoozeMinutes: 60 })}
                className="px-2.5 py-1 min-h-[44px] sm:min-h-6 rounded hover:bg-white cursor-pointer"
                title="Snooze 1 hour"
              >
                +1h
              </button>
              <button
                type="button"
                disabled={isRowBusy}
                onClick={() => onReschedule(t, { dueText: "tomorrow 11am" })}
                className="px-2.5 py-1 min-h-[44px] sm:min-h-6 rounded hover:bg-white cursor-pointer"
                title="Reschedule to tomorrow 11 AM IST"
              >
                Tmrw 11am
              </button>
            </div>
          )}

          {!isDone && (
            <button
              type="button"
              disabled={isRowBusy}
              onClick={() => onToggleEdit(t, isEditing)}
              title="Edit task"
              aria-label="Edit task"
              className={`min-w-[44px] min-h-[44px] sm:min-w-8 sm:min-h-8 inline-flex items-center justify-center rounded-lg border cursor-pointer ${
                isEditing
                  ? "bg-[#e8f5f0] border-[#008069] text-[#008069]"
                  : "bg-white border-neutral-200 text-neutral-600 hover:text-neutral-900 hover:bg-neutral-50"
              }`}
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          )}

          {t.conversationId && (
            <Link
              href={`/dashboard/inbox?chat=${encodeURIComponent(t.conversationId)}`}
              prefetch={false}
              className="cc-btn cc-btn-sm min-h-[44px] sm:min-h-8 bg-[#e8f5f0] hover:bg-[#d8efe6] text-[#008069] border border-emerald-200"
            >
              <span>Open Chat</span>
              <ExternalLink className="w-3 h-3" />
            </Link>
          )}

          {isConfirmingDelete ? (
            <div className="inline-flex items-center gap-1 rounded-lg bg-rose-50 border border-rose-200 px-2 py-1 text-[11px]">
              <span className="font-semibold text-rose-800">Delete?</span>
              <button
                type="button"
                disabled={isRowBusy}
                onClick={() => onConfirmDelete(t)}
                className="px-3 py-1 sm:px-1.5 sm:py-0.5 min-h-[44px] sm:min-h-6 rounded bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
              >
                Yes
              </button>
              <button
                type="button"
                disabled={isRowBusy}
                onClick={onCancelDelete}
                className="px-3 py-1 sm:px-1.5 sm:py-0.5 min-h-[44px] sm:min-h-6 rounded bg-white border border-neutral-300 text-neutral-700 hover:bg-neutral-100 cursor-pointer"
              >
                No
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={isRowBusy}
              onClick={() => onRequestDelete(t.id)}
              title="Delete task"
              aria-label="Delete task"
              className="min-w-[44px] min-h-[44px] sm:min-w-8 sm:min-h-8 inline-flex items-center justify-center rounded-lg text-neutral-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {isEditing && (
        <TaskInlineEditForm
          key={t.id}
          task={t}
          isBusy={isRowBusy}
          onSave={onSaveEdit}
          onCancel={onCancelEdit}
        />
      )}
    </div>
  );
});
