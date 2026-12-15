"use client";

import React, { useState } from "react";
import type { StaffTaskRecord } from "@cc/database";

export interface TaskStaffOption {
  id: string;
  name: string;
  role: string;
  department: string;
}

const CREATE_DUE_PRESETS = [
  { label: "In 30m", val: "in 30 minutes" },
  { label: "Today 4 PM", val: "today 4pm" },
  { label: "Tomorrow 11 AM", val: "tomorrow 11am" },
] as const;

export function TaskCreateForm({
  currentUserId,
  currentUserName,
  staffList,
  onCreated,
  onClose,
  onNotify,
}: {
  currentUserId: string;
  currentUserName: string;
  staffList: TaskStaffOption[];
  onCreated: (task: StaffTaskRecord) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}) {
  const [newTitle, setNewTitle] = useState("");
  const [newCustomerName, setNewCustomerName] = useState("");
  const [newCustomerPhone, setNewCustomerPhone] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newDueText, setNewDueText] = useState("today 4pm");
  const [newCustomDueAt, setNewCustomDueAt] = useState("");
  const [newAssigneeId, setNewAssigneeId] = useState(currentUserId);
  const [newPriority, setNewPriority] = useState<"NORMAL" | "HIGH" | "URGENT">(
    "NORMAL"
  );
  const [newAutoSendMsg, setNewAutoSendMsg] = useState("");
  const [creating, setCreating] = useState(false);

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim() || creating) return;
    setCreating(true);
    try {
      const assignee = staffList.find((s) => s.id === newAssigneeId);
      const cleanCustom = newCustomDueAt.trim();
      const customIso = cleanCustom
        ? (() => {
            const norm = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(cleanCustom)
              ? cleanCustom
              : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(cleanCustom)
              ? `${cleanCustom}:00`
              : cleanCustom;
            const d = new Date(
              /[zZ]|[+-]\d{2}:\d{2}$/.test(norm) ? norm : `${norm}+05:30`
            );
            return Number.isNaN(d.getTime()) ? null : d.toISOString();
          })()
        : null;
      const cleanPhone = newCustomerPhone.trim();
      const cleanScheduledMsg = newAutoSendMsg.trim();
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newTitle.trim(),
          customerName: newCustomerName.trim(),
          customerPhone: cleanPhone,
          description: newDescription.trim(),
          dueAt: customIso,
          dueText: customIso ? null : newDueText.trim(),
          assignedStaffId: newAssigneeId || currentUserId,
          assignedStaffName: assignee?.name || currentUserName,
          priority: newPriority,
          ...(cleanScheduledMsg
            ? {
                scheduledMessageText: cleanScheduledMsg,
                autoSendToClient: Boolean(cleanPhone),
              }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.task) {
        onCreated(data.task);
        setNewTitle("");
        setNewCustomerName("");
        setNewCustomerPhone("");
        setNewDescription("");
        setNewCustomDueAt("");
        setNewAutoSendMsg("");
        onClose();
        onNotify("Task saved.");
      } else {
        onNotify(data?.error || "Could not create task.");
      }
    } catch {
      onNotify("Network error while creating task.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void handleCreateTask(e)}
      className="cc-page-in rounded-xl bg-white border border-neutral-200 p-4 sm:p-5 space-y-3.5"
    >
      <div className="text-sm font-semibold text-neutral-900">
        Create Follow-Up Task
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="sm:col-span-2">
          <label
            htmlFor="task-new-title"
            className="block text-[11px] font-medium text-neutral-700 mb-1"
          >
            What needs to be done?
          </label>
          <input
            id="task-new-title"
            type="text"
            required
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="e.g. Follow up with Sunita Jain on Teak wood podium"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
          />
        </div>
        <div>
          <label
            htmlFor="task-new-custname"
            className="block text-[11px] font-medium text-neutral-700 mb-1"
          >
            Customer Name (Optional)
          </label>
          <input
            id="task-new-custname"
            type="text"
            value={newCustomerName}
            onChange={(e) => setNewCustomerName(e.target.value)}
            placeholder="e.g. Sunita Jain"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
          />
        </div>
        <div>
          <label
            htmlFor="task-new-custphone"
            className="block text-[11px] font-medium text-neutral-700 mb-1"
          >
            Customer Phone (Optional)
          </label>
          <input
            id="task-new-custphone"
            type="tel"
            value={newCustomerPhone}
            onChange={(e) => setNewCustomerPhone(e.target.value)}
            placeholder="e.g. +91 98..."
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <label
            htmlFor="task-new-due"
            className="block text-[11px] font-medium text-neutral-700 mb-1"
          >
            When (IST)
          </label>
          <div className="flex flex-wrap gap-1 mb-1.5">
            {CREATE_DUE_PRESETS.map((preset) => (
              <button
                key={preset.val}
                type="button"
                onClick={() => {
                  setNewDueText(preset.val);
                  setNewCustomDueAt("");
                }}
                className={`px-2.5 py-1 min-h-[44px] sm:min-h-6 rounded text-[11px] font-medium border cursor-pointer ${
                  !newCustomDueAt && newDueText === preset.val
                    ? "bg-[#e8f5f0] border-[#008069] text-[#008069]"
                    : "bg-neutral-50 border-neutral-200 text-neutral-700"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <input
            id="task-new-due"
            type="datetime-local"
            value={newCustomDueAt}
            onChange={(e) => setNewCustomDueAt(e.target.value)}
            className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-xs bg-white"
          />
        </div>
        <div>
          <label
            htmlFor="task-new-assignee"
            className="block text-[11px] font-medium text-neutral-700 mb-1"
          >
            Assign To
          </label>
          <select
            id="task-new-assignee"
            value={newAssigneeId}
            onChange={(e) => setNewAssigneeId(e.target.value)}
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
          >
            {staffList.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label
            htmlFor="task-new-priority"
            className="block text-[11px] font-medium text-neutral-700 mb-1"
          >
            Priority
          </label>
          <select
            id="task-new-priority"
            value={newPriority}
            onChange={(e) =>
              setNewPriority(e.target.value as "NORMAL" | "HIGH" | "URGENT")
            }
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
          >
            <option value="NORMAL">Normal</option>
            <option value="HIGH">High</option>
            <option value="URGENT">Urgent</option>
          </select>
        </div>
        <div>
          <label
            htmlFor="task-new-notes"
            className="block text-[11px] font-medium text-neutral-700 mb-1"
          >
            Notes / Context
          </label>
          <input
            id="task-new-notes"
            type="text"
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
            placeholder="Shared quote / details..."
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
          />
        </div>
      </div>

      {newCustomerPhone.trim().length >= 8 && (
        <div>
          <label
            htmlFor="task-new-msg"
            className="block text-[11px] font-medium text-neutral-700 mb-1"
          >
            Optional WhatsApp Follow-Up Message (auto-sends at due time if 24h
            chat window is open)
          </label>
          <textarea
            id="task-new-msg"
            rows={2}
            value={newAutoSendMsg}
            onChange={(e) => setNewAutoSendMsg(e.target.value)}
            placeholder="Write a clear message to send automatically at the scheduled time (optional)..."
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
          />
        </div>
      )}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={creating || !newTitle.trim()}
          className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-50"
        >
          {creating ? "Saving..." : "Save Task"}
        </button>
      </div>
    </form>
  );
}
