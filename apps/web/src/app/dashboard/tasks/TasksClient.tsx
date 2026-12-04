"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Check,
  CheckSquare,
  Clock,
  ExternalLink,
  Plus,
  Search,
  Send,
  Trash2,
  User,
} from "lucide-react";
import type { StaffTaskRecord } from "@cc/database";
import {
  AiThinkingOrb,
  LiveCountdownBadge,
  WhatsAppFormattedText,
} from "@cc/ui";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";

interface TaskStaffOption {
  id: string;
  name: string;
  role: string;
  department: string;
}

export function TasksClient({
  currentUserId,
  currentUserName,
  serverNowMs,
  initialTasks,
  staffList,
}: {
  currentUserId: string;
  currentUserName: string;
  serverNowMs: number;
  initialTasks: StaffTaskRecord[];
  staffList: TaskStaffOption[];
}) {
  const [tasks, setTasks] = useState<StaffTaskRecord[]>(initialTasks);
  const [nowMs, setNowMs] = useState<number>(serverNowMs);
  const [ownerFilter, setOwnerFilter] = useState<"ALL" | "MINE">("ALL");
  const [statusFilter, setStatusFilter] = useState<"PENDING" | "DONE" | "ALL">(
    "PENDING"
  );
  const [search, setSearch] = useState("");
  const [showCreateForm, setShowCreateForm] = useState(false);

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
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  };

  async function reloadTasks() {
    try {
      const res = await fetch("/api/tasks?status=ALL", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && Array.isArray(data.tasks)) {
        setTasks(data.tasks);
      }
    } catch {
      // ignore transient reload failure
    }
  }

  useEffect(() => {
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    const unsub = subscribeRealtimeEvent("task:updated", () => {
      void reloadTasks();
    });
    return () => {
      clearInterval(id);
      unsub();
    };
  }, []);

  const stats = useMemo(() => {
    let overdue = 0;
    let dueToday = 0;
    let upcoming = 0;
    let done = 0;
    const todayPrefix = new Date(nowMs + 19800000).toISOString().slice(0, 10);

    for (const t of tasks) {
      if (t.status === "DONE") {
        done++;
        continue;
      }
      if (t.status !== "PENDING") continue;
      if (!t.dueAt) {
        upcoming++;
        continue;
      }
      const dueMs = Date.parse(t.dueAt);
      if (Number.isNaN(dueMs)) {
        upcoming++;
        continue;
      }
      if (dueMs < nowMs) {
        overdue++;
      } else {
        const dueIstDay = new Date(dueMs + 19800000).toISOString().slice(0, 10);
        if (dueIstDay === todayPrefix) {
          dueToday++;
        } else {
          upcoming++;
        }
      }
    }
    return { overdue, dueToday, upcoming, done };
  }, [nowMs, tasks]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (statusFilter !== "ALL" && t.status !== statusFilter) return false;
      if (ownerFilter === "MINE" && t.assignedStaffId !== currentUserId) {
        return false;
      }
      if (q) {
        const hay = `${t.title} ${t.description} ${t.customerName} ${t.customerPhone} ${t.assignedStaffName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [currentUserId, ownerFilter, search, statusFilter, tasks]);

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim() || creating) return;
    setCreating(true);
    try {
      const assignee = staffList.find((s) => s.id === newAssigneeId);
      const customIso = newCustomDueAt
        ? new Date(`${newCustomDueAt}:00+05:30`).toISOString()
        : null;
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newTitle.trim(),
          customerName: newCustomerName.trim(),
          customerPhone: newCustomerPhone.trim(),
          description: newDescription.trim(),
          dueAt: customIso,
          dueText: customIso ? null : newDueText.trim(),
          assignedStaffId: newAssigneeId || currentUserId,
          assignedStaffName: assignee?.name || currentUserName,
          priority: newPriority,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.task) {
        setTasks((prev) => [data.task, ...prev]);
        setNewTitle("");
        setNewCustomerName("");
        setNewCustomerPhone("");
        setNewDescription("");
        setNewCustomDueAt("");
        setShowCreateForm(false);
        notify("Task saved.");
      } else {
        notify(data?.error || "Could not create task.");
      }
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleStatus(t: StaffTaskRecord) {
    const nextStatus = t.status === "DONE" ? "PENDING" : "DONE";
    setBusyId(t.id);
    try {
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: t.id, status: nextStatus }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.task) {
        setTasks((prev) =>
          prev.map((item) => (item.id === t.id ? data.task : item))
        );
        notify(nextStatus === "DONE" ? "Task completed." : "Task reopened.");
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleSnooze(t: StaffTaskRecord, snoozeMinutes: number) {
    setBusyId(t.id);
    try {
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: t.id, snoozeMinutes }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.task) {
        setTasks((prev) =>
          prev.map((item) => (item.id === t.id ? data.task : item))
        );
        notify(`Moved reminder to ${data.task.dueLabel || "new time"}.`);
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleReassign(t: StaffTaskRecord, nextStaffId: string) {
    const staff = staffList.find((s) => s.id === nextStaffId);
    setBusyId(t.id);
    try {
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: t.id,
          assignedStaffId: nextStaffId,
          assignedStaffName: staff?.name || "",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.task) {
        setTasks((prev) =>
          prev.map((item) => (item.id === t.id ? data.task : item))
        );
        notify(`Assigned to ${staff?.name || "staff"}.`);
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleSendNow(t: StaffTaskRecord) {
    setBusyId(t.id);
    try {
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: t.id, action: "send_now" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.task) {
        setTasks((prev) =>
          prev.map((item) => (item.id === t.id ? data.task : item))
        );
        notify("Scheduled message sent to client.");
      } else {
        notify(data?.error || "Could not send message.");
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(t: StaffTaskRecord) {
    setBusyId(t.id);
    try {
      const res = await fetch(`/api/tasks?id=${encodeURIComponent(t.id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setTasks((prev) => prev.filter((item) => item.id !== t.id));
        notify("Task removed.");
      }
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="w-full min-h-full bg-neutral-50 p-4 sm:p-6 space-y-5">
      {toast && (
        <div
          role="status"
          className="cc-toast-in fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-medium shadow-xl"
        >
          {toast}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-neutral-900 flex items-center gap-2">
            <CheckSquare className="w-5 h-5 text-[#008069]" />
            <span>Tasks &amp; Follow-Ups</span>
          </h1>
          <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
            Follow-ups created by @ACRIO from internal chat notes or added manually by your team.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          className="cc-btn cc-btn-primary cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>{showCreateForm ? "Close Form" : "New Task"}</span>
        </button>
      </div>

      {/* Stat summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl bg-white border border-neutral-200 p-4">
          <div className="text-xs font-medium text-neutral-600">Overdue</div>
          <div className="metric-value text-2xl font-bold text-rose-700 mt-1">
            {stats.overdue}
          </div>
        </div>
        <div className="rounded-xl bg-white border border-neutral-200 p-4">
          <div className="text-xs font-medium text-neutral-600">Due Today</div>
          <div className="metric-value text-2xl font-bold text-amber-700 mt-1">
            {stats.dueToday}
          </div>
        </div>
        <div className="rounded-xl bg-white border border-neutral-200 p-4">
          <div className="text-xs font-medium text-neutral-600">Upcoming</div>
          <div className="metric-value text-2xl font-bold text-[#008069] mt-1">
            {stats.upcoming}
          </div>
        </div>
        <div className="rounded-xl bg-white border border-neutral-200 p-4">
          <div className="text-xs font-medium text-neutral-600">Completed</div>
          <div className="metric-value text-2xl font-bold text-neutral-900 mt-1">
            {stats.done}
          </div>
        </div>
      </div>

      {/* New Task Inline Card */}
      {showCreateForm && (
        <form
          onSubmit={handleCreateTask}
          className="cc-page-in rounded-xl bg-white border border-neutral-200 p-4 sm:p-5 space-y-3.5"
        >
          <div className="text-sm font-semibold text-neutral-900">
            Create Follow-Up Task
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                What needs to be done?
              </label>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g. Follow up with Sunita Jain on Teak wood podium"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                Customer Name (Optional)
              </label>
              <input
                type="text"
                value={newCustomerName}
                onChange={(e) => setNewCustomerName(e.target.value)}
                placeholder="e.g. Sunita Jain"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                Customer Phone (Optional)
              </label>
              <input
                type="text"
                value={newCustomerPhone}
                onChange={(e) => setNewCustomerPhone(e.target.value)}
                placeholder="e.g. +91 98..."
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                When (IST)
              </label>
              <div className="flex flex-wrap gap-1 mb-1.5">
                {[
                  { label: "Today 4 PM", val: "today 4pm" },
                  { label: "In 2 Hours", val: "in 2 hours" },
                  { label: "Tomorrow 11 AM", val: "tomorrow 11am" },
                ].map((preset) => (
                  <button
                    key={preset.val}
                    type="button"
                    onClick={() => {
                      setNewDueText(preset.val);
                      setNewCustomDueAt("");
                    }}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium border cursor-pointer ${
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
                type="datetime-local"
                value={newCustomDueAt}
                onChange={(e) => setNewCustomDueAt(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-xs bg-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                Assign To
              </label>
              <select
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
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                Priority
              </label>
              <select
                value={newPriority}
                onChange={(e) =>
                  setNewPriority(
                    e.target.value as "NORMAL" | "HIGH" | "URGENT"
                  )
                }
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
              >
                <option value="NORMAL">Normal</option>
                <option value="HIGH">High</option>
                <option value="URGENT">Urgent</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                Notes / Context
              </label>
              <input
                type="text"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="Shared quote / details..."
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating || !newTitle.trim()}
              className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
            >
              {creating ? "Saving..." : "Save Task"}
            </button>
          </div>
        </form>
      )}

      {/* Filter Bar + Task Rows */}
      <div className="rounded-xl bg-white border border-neutral-200 overflow-hidden">
        <div className="p-3.5 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="cc-segmented">
              {(["PENDING", "DONE", "ALL"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`cc-segmented-item px-3 py-1 text-xs font-semibold cursor-pointer ${
                    statusFilter === st
                      ? "bg-white text-neutral-900 shadow-2xs"
                      : "text-neutral-600 hover:text-neutral-900"
                  }`}
                >
                  {st === "PENDING"
                    ? "Open"
                    : st === "DONE"
                    ? "Completed"
                    : "All"}
                </button>
              ))}
            </div>

            <div className="cc-segmented">
              {(["ALL", "MINE"] as const).map((ow) => (
                <button
                  key={ow}
                  type="button"
                  onClick={() => setOwnerFilter(ow)}
                  className={`cc-segmented-item px-3 py-1 text-xs font-semibold cursor-pointer ${
                    ownerFilter === ow
                      ? "bg-white text-neutral-900 shadow-2xs"
                      : "text-neutral-600 hover:text-neutral-900"
                  }`}
                >
                  {ow === "ALL" ? "All Team" : "My Tasks"}
                </button>
              ))}
            </div>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tasks or customers..."
              className="w-full rounded-lg border border-neutral-300 pl-8 pr-3 py-1.5 text-xs bg-white"
            />
          </div>
        </div>

        {filteredTasks.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <div className="mx-auto w-10 h-10 rounded-full bg-[#e8f5f0] text-[#008069] flex items-center justify-center">
              <CheckSquare className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-neutral-900">
              No tasks match this filter
            </p>
            <p className="text-xs text-neutral-600 max-w-md mx-auto">
              Mention @ACRIO in any internal chat note (for example: &quot;@ACRIO please follow-up with the customer by 4pm today&quot;) to create a task automatically.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-neutral-200">
            {filteredTasks.map((t) => {
              const dueMs =
                t.dueAt && !Number.isNaN(Date.parse(t.dueAt))
                  ? Date.parse(t.dueAt)
                  : null;
              const isOverdue =
                t.status === "PENDING" && dueMs !== null && dueMs < nowMs;
              const isDone = t.status === "DONE";
              const isRowBusy = busyId === t.id;

              return (
                <div
                  key={t.id}
                  className={`p-3.5 sm:px-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 transition-colors ${
                    isDone ? "bg-neutral-50/70 opacity-80" : "bg-white hover:bg-neutral-50/60"
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={() => void handleToggleStatus(t)}
                      title={isDone ? "Reopen task" : "Mark task done"}
                      className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 cursor-pointer ${
                        isDone
                          ? "bg-[#008069] border-[#008069] text-white"
                          : "bg-white border-neutral-300 hover:border-[#008069]"
                      }`}
                    >
                      {isDone && <Check className="w-3.5 h-3.5" />}
                    </button>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-sm font-semibold ${
                            isDone
                              ? "line-through text-neutral-500"
                              : "text-neutral-900"
                          }`}
                        >
                          {t.title}
                        </span>
                        {t.source === "ACRIO_NOTE" && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#e8f5f0] border border-emerald-200 text-[#008069] text-[10.5px] font-semibold">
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
                            className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${
                              t.priority === "URGENT"
                                ? "bg-rose-100 text-rose-800"
                                : "bg-amber-100 text-amber-800"
                            }`}
                          >
                            {t.priority}
                          </span>
                        )}
                      </div>

                      {t.description && (
                        <p className="text-xs text-neutral-600 leading-relaxed line-clamp-2">
                          {t.description}
                        </p>
                      )}

                      {t.autoSendToClient && t.scheduledMessageText && (
                        <div className="rounded-lg bg-[#f4fbf8] border border-[#008069]/25 px-3 py-2 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-[#008069]">
                              Scheduled WhatsApp message
                            </span>
                            {t.sentAt ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10.5px] font-semibold">
                                <Check className="w-3 h-3" />
                                <span>Sent to client</span>
                              </span>
                            ) : !isDone ? (
                              <LiveCountdownBadge
                                targetIso={t.dueAt}
                                prefix="Sends in"
                                dueNowLabel="Sending now..."
                                mode="sending"
                              />
                            ) : null}
                          </div>
                          <div className="rounded-md bg-white border border-neutral-200 px-2.5 py-1.5">
                            <WhatsAppFormattedText
                              text={t.scheduledMessageText}
                              className="text-xs leading-relaxed text-neutral-900"
                            />
                          </div>
                          {t.sendError && !t.sentAt && (
                            <p className="text-[11px] text-rose-700 font-medium">
                              {t.sendError}
                            </p>
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-500 pt-0.5">
                        {t.customerName && (
                          <span className="inline-flex items-center gap-1 font-medium text-neutral-700">
                            <User className="w-3 h-3 text-neutral-400" />
                            <span>
                              {t.customerName}
                              {t.customerPhone ? ` (${t.customerPhone})` : ""}
                            </span>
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
                              {isOverdue ? `Overdue • ${t.dueLabel}` : t.dueLabel}
                            </span>
                          </span>
                        )}
                        {!t.autoSendToClient && !isDone && t.dueAt && (
                          <LiveCountdownBadge
                            targetIso={t.dueAt}
                            prefix="Due in"
                            overduePrefix="Overdue"
                            mode="due"
                          />
                        )}
                        {t.createdByName && (
                          <span>Requested by {t.createdByName}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0 pl-8 lg:pl-0">
                    <select
                      aria-label="Assign task to team member"
                      disabled={isRowBusy}
                      value={t.assignedStaffId || ""}
                      onChange={(e) => void handleReassign(t, e.target.value)}
                      className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1 text-xs text-neutral-800"
                    >
                      <option value="">Unassigned</option>
                      {staffList.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>

                    {!isDone && t.autoSendToClient && t.scheduledMessageText && t.conversationId && (
                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => void handleSendNow(t)}
                        className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer"
                      >
                        <Send className="w-3 h-3" />
                        <span>Send Now</span>
                      </button>
                    )}

                    {!isDone && (
                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => void handleSnooze(t, 60)}
                        className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
                      >
                        +1h
                      </button>
                    )}

                    {t.conversationId && (
                      <Link
                        href={`/dashboard/inbox?chat=${encodeURIComponent(
                          t.conversationId
                        )}`}
                        className="cc-btn cc-btn-sm bg-[#e8f5f0] hover:bg-[#d8efe6] text-[#008069] border border-emerald-200"
                      >
                        <span>Open Chat</span>
                        <ExternalLink className="w-3 h-3" />
                      </Link>
                    )}

                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={() => void handleDelete(t)}
                      title="Delete task"
                      aria-label="Delete task"
                      className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
