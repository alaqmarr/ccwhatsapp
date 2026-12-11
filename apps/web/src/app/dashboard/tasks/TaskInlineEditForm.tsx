"use client";

import React, { useState } from "react";
import type { StaffTaskRecord } from "@cc/database";

export interface TaskEditValues {
  title: string;
  description: string;
  priority: "NORMAL" | "HIGH" | "URGENT";
  duePreset: string;
  customDueAt: string;
  scheduledMessageText: string;
}

const EDIT_DUE_PRESETS = [
  { label: "In 30m", val: "in 30 minutes" },
  { label: "In 2h", val: "in 2 hours" },
  { label: "Today 4 PM", val: "today 4pm" },
  { label: "Tmrw 11 AM", val: "tomorrow 11am" },
] as const;

function toIstLocalInputValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return new Date(ms + 19800000).toISOString().slice(0, 16);
}

export function TaskInlineEditForm({
  task,
  isBusy,
  onSave,
  onCancel,
}: {
  task: StaffTaskRecord;
  isBusy: boolean;
  onSave: (task: StaffTaskRecord, values: TaskEditValues) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [editTitle, setEditTitle] = useState(task.title);
  const [editDescription, setEditDescription] = useState(task.description || "");
  const [editPriority, setEditPriority] = useState<"NORMAL" | "HIGH" | "URGENT">(
    task.priority === "URGENT" || task.priority === "HIGH"
      ? task.priority
      : "NORMAL"
  );
  const [editDuePreset, setEditDuePreset] = useState("");
  const [editCustomDueAt, setEditCustomDueAt] = useState(() =>
    toIstLocalInputValue(task.dueAt)
  );
  const [editScheduledMessageText, setEditScheduledMessageText] = useState(
    task.scheduledMessageText || ""
  );

  return (
    <div className="ml-8 rounded-xl bg-neutral-50 border border-neutral-200 p-3 space-y-2.5 cc-page-in">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div className="sm:col-span-2">
          <label
            htmlFor={`task-edit-title-${task.id}`}
            className="block text-[11px] font-medium text-neutral-600 mb-1"
          >
            Task title
          </label>
          <input
            id={`task-edit-title-${task.id}`}
            type="text"
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            className="w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs"
          />
        </div>
        <div>
          <label
            htmlFor={`task-edit-priority-${task.id}`}
            className="block text-[11px] font-medium text-neutral-600 mb-1"
          >
            Priority
          </label>
          <select
            id={`task-edit-priority-${task.id}`}
            value={editPriority}
            onChange={(e) =>
              setEditPriority(e.target.value as "NORMAL" | "HIGH" | "URGENT")
            }
            className="w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="NORMAL">Normal</option>
            <option value="HIGH">High</option>
            <option value="URGENT">Urgent</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div>
          <label
            htmlFor={`task-edit-due-${task.id}`}
            className="block text-[11px] font-medium text-neutral-600 mb-1"
          >
            Due time (IST)
          </label>
          <div className="flex flex-wrap gap-1 mb-1">
            {EDIT_DUE_PRESETS.map((p) => (
              <button
                key={p.val}
                type="button"
                onClick={() => {
                  setEditDuePreset(p.val);
                  setEditCustomDueAt("");
                }}
                className={`px-2.5 py-1 min-h-[44px] sm:min-h-6 rounded text-[11px] font-medium border cursor-pointer ${
                  editDuePreset === p.val
                    ? "bg-[#e8f5f0] border-[#008069] text-[#008069]"
                    : "bg-white border-neutral-200 text-neutral-700"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <input
            id={`task-edit-due-${task.id}`}
            type="datetime-local"
            value={editCustomDueAt}
            onChange={(e) => {
              setEditCustomDueAt(e.target.value);
              setEditDuePreset("");
            }}
            className="w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs"
          />
        </div>

        <div>
          <label
            htmlFor={`task-edit-notes-${task.id}`}
            className="block text-[11px] font-medium text-neutral-600 mb-1"
          >
            Notes / context
          </label>
          <textarea
            id={`task-edit-notes-${task.id}`}
            rows={2}
            value={editDescription}
            onChange={(e) => setEditDescription(e.target.value)}
            className="w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs"
          />
        </div>
      </div>

      {task.autoSendToClient && (
        <div>
          <label
            htmlFor={`task-edit-msg-${task.id}`}
            className="block text-[11px] font-medium text-[#008069] mb-1"
          >
            Scheduled WhatsApp message text
          </label>
          <textarea
            id={`task-edit-msg-${task.id}`}
            rows={3}
            value={editScheduledMessageText}
            onChange={(e) => setEditScheduledMessageText(e.target.value)}
            className="w-full rounded-lg border border-[#008069]/35 bg-white px-2.5 py-1.5 text-xs"
          />
        </div>
      )}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={isBusy || !editTitle.trim()}
          onClick={() =>
            void onSave(task, {
              title: editTitle,
              description: editDescription,
              priority: editPriority,
              duePreset: editDuePreset,
              customDueAt: editCustomDueAt,
              scheduledMessageText: editScheduledMessageText,
            })
          }
          className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-50"
        >
          Save Changes
        </button>
      </div>
    </div>
  );
}
