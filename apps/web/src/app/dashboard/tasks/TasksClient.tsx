"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Check,
  CheckSquare,
  Clock,
  Copy,
  ExternalLink,
  Pencil,
  Phone,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  User,
  X,
} from "lucide-react";
import type { StaffTaskRecord } from "@cc/database";
import {
  AiThinkingOrb,
  LiveCountdownBadge,
  WhatsAppFormattedText,
} from "@cc/ui";
import {
  DASHBOARD_STALE_TIME_MS,
  dashboardKeys,
  fetchTasksData,
} from "@/lib/dashboard-queries";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";

interface TaskStaffOption {
  id: string;
  name: string;
  role: string;
  department: string;
}

type TaskBucket = "OVERDUE" | "TODAY" | "UPCOMING" | "DONE";
type BucketFilter = "ALL" | TaskBucket;

const OWNER_STORAGE_KEY = "cc_tasks_owner_filter";

function getTaskBucket(t: StaffTaskRecord, nowMs: number): TaskBucket {
  if (t.status === "DONE" || t.status === "CANCELLED") return "DONE";
  if (!t.dueAt) return "UPCOMING";
  const dueMs = Date.parse(t.dueAt);
  if (Number.isNaN(dueMs)) return "UPCOMING";
  if (dueMs < nowMs) return "OVERDUE";
  const todayPrefix = new Date(nowMs + 19800000).toISOString().slice(0, 10);
  const dueIstDay = new Date(dueMs + 19800000).toISOString().slice(0, 10);
  return dueIstDay === todayPrefix ? "TODAY" : "UPCOMING";
}

function toIstLocalInputValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return new Date(ms + 19800000).toISOString().slice(0, 16);
}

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
  const queryClient = useQueryClient();
  const tasksQuery = useQuery<StaffTaskRecord[], Error>({
    queryKey: dashboardKeys.tasks,
    queryFn: fetchTasksData,
    initialData: initialTasks,
    staleTime: DASHBOARD_STALE_TIME_MS,
  });
  const refetchTasks = tasksQuery.refetch;
  const tasks = tasksQuery.data ?? initialTasks;
  const updateTasksCache = useCallback(
    (updater: (prev: StaffTaskRecord[]) => StaffTaskRecord[]) => {
      queryClient.setQueryData<StaffTaskRecord[]>(
        dashboardKeys.tasks,
        (prev) => updater(prev ?? initialTasks)
      );
    },
    [initialTasks, queryClient]
  );
  const [nowMs, setNowMs] = useState<number>(serverNowMs);
  const [ownerFilter, setOwnerFilter] = useState<"ALL" | "MINE">("MINE");
  const [statusFilter, setStatusFilter] = useState<"PENDING" | "DONE" | "ALL">(
    "PENDING"
  );
  const [bucketFilter, setBucketFilter] = useState<BucketFilter>("ALL");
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
  const [newAutoSendMsg, setNewAutoSendMsg] = useState("");
  const [creating, setCreating] = useState(false);

  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editPriority, setEditPriority] = useState<"NORMAL" | "HIGH" | "URGENT">(
    "NORMAL"
  );
  const [editDuePreset, setEditDuePreset] = useState("");
  const [editCustomDueAt, setEditCustomDueAt] = useState("");
  const [editScheduledMessageText, setEditScheduledMessageText] = useState("");

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const refreshing = tasksQuery.isFetching;
  const loadError = tasksQuery.error?.message ?? "";
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tasksUrlHydratedRef = useRef(false);
  const tasksFromPopstateRef = useRef(false);
  const pendingEditTaskRef = useRef<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const sp = getClientSearchParams();
    const urlOwner = (sp.get("owner") || "").toUpperCase();
    if (urlOwner === "ALL" || urlOwner === "MINE") {
      setOwnerFilter(urlOwner);
    } else {
      try {
        const saved = window.localStorage.getItem(OWNER_STORAGE_KEY);
        if (saved === "ALL" || saved === "MINE") {
          setOwnerFilter(saved);
        }
      } catch {
        // ignore storage access issues
      }
    }
    const urlStatus = (sp.get("status") || "").toUpperCase();
    if (urlStatus === "PENDING" || urlStatus === "DONE" || urlStatus === "ALL") {
      setStatusFilter(urlStatus);
    }
    const urlBucket = (sp.get("bucket") || "").toUpperCase();
    if (
      urlBucket === "OVERDUE" ||
      urlBucket === "TODAY" ||
      urlBucket === "UPCOMING" ||
      urlBucket === "DONE"
    ) {
      setBucketFilter(urlBucket);
    }
    const qParam = sp.get("q");
    if (qParam && qParam.trim()) {
      setSearch(qParam);
    }
    const editId = sp.get("edit")?.trim();
    if (editId) {
      pendingEditTaskRef.current = editId;
    }
    tasksUrlHydratedRef.current = true;
  }, []);

  useEffect(() => {
    const editId = pendingEditTaskRef.current;
    if (!editId) return;
    const match = tasks.find((t) => t.id === editId);
    if (match) {
      pendingEditTaskRef.current = null;
      openEditTask(match);
    }
  }, [tasks]);

  usePopstateSync((params) => {
    tasksFromPopstateRef.current = true;
    const urlOwner = (params.get("owner") || "").toUpperCase();
    setOwnerFilter(urlOwner === "ALL" ? "ALL" : "MINE");
    const urlStatus = (params.get("status") || "").toUpperCase();
    setStatusFilter(
      urlStatus === "DONE" || urlStatus === "ALL" ? urlStatus : "PENDING"
    );
    const urlBucket = (params.get("bucket") || "").toUpperCase();
    setBucketFilter(
      urlBucket === "OVERDUE" ||
        urlBucket === "TODAY" ||
        urlBucket === "UPCOMING" ||
        urlBucket === "DONE"
        ? urlBucket
        : "ALL"
    );
    setSearch(params.get("q") || "");
    const editId = params.get("edit")?.trim() || null;
    if (editId) {
      const match = tasks.find((t) => t.id === editId);
      if (match) openEditTask(match);
    } else {
      pendingEditTaskRef.current = null;
      setEditingTaskId(null);
    }
    setTimeout(() => {
      tasksFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!tasksUrlHydratedRef.current || tasksFromPopstateRef.current) return;
    syncUrlParams(
      {
        owner: ownerFilter !== "MINE" ? ownerFilter : null,
        status: statusFilter !== "PENDING" ? statusFilter : null,
        bucket: bucketFilter !== "ALL" ? bucketFilter : null,
        q: search.trim() || null,
      },
      "replace"
    );
  }, [ownerFilter, statusFilter, bucketFilter, search]);

  useEffect(() => {
    if (!tasksUrlHydratedRef.current || tasksFromPopstateRef.current) return;
    if (pendingEditTaskRef.current) return;
    syncUrlParams(
      { edit: editingTaskId || null },
      editingTaskId ? "push" : "replace"
    );
  }, [editingTaskId]);

  const handleSetOwnerFilter = (next: "ALL" | "MINE") => {
    setOwnerFilter(next);
    try {
      window.localStorage.setItem(OWNER_STORAGE_KEY, next);
    } catch {
      // ignore storage access issues
    }
  };

  const reloadTasks = useCallback(
    async (_manual = false) => {
      await refetchTasks();
    },
    [refetchTasks]
  );

  useEffect(() => {
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeRealtimeEvent("task:updated", () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        void queryClient.invalidateQueries({ queryKey: dashboardKeys.tasks });
      }, 600);
    });
    return () => {
      clearInterval(id);
      if (debounce) clearTimeout(debounce);
      unsub();
    };
  }, [queryClient]);

  const ownerCounts = useMemo(() => {
    let mineOpen = 0;
    let allOpen = 0;
    for (const t of tasks) {
      if (t.status !== "PENDING") continue;
      allOpen++;
      if (t.assignedStaffId === currentUserId) mineOpen++;
    }
    return { mineOpen, allOpen };
  }, [currentUserId, tasks]);

  const ownerScopedTasks = useMemo(() => {
    if (ownerFilter === "MINE") {
      return tasks.filter((t) => t.assignedStaffId === currentUserId);
    }
    return tasks;
  }, [currentUserId, ownerFilter, tasks]);

  const stats = useMemo(() => {
    let overdue = 0;
    let dueToday = 0;
    let upcoming = 0;
    let done = 0;

    for (const t of ownerScopedTasks) {
      if (t.status === "CANCELLED") continue;
      const bucket = getTaskBucket(t, nowMs);
      if (bucket === "DONE") done++;
      else if (bucket === "OVERDUE") overdue++;
      else if (bucket === "TODAY") dueToday++;
      else upcoming++;
    }
    return { overdue, dueToday, upcoming, done };
  }, [nowMs, ownerScopedTasks]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ownerScopedTasks.filter((t) => {
      if (t.status === "CANCELLED") return false;
      const bucket = getTaskBucket(t, nowMs);
      if (bucketFilter !== "ALL") {
        if (bucket !== bucketFilter) return false;
      } else if (statusFilter !== "ALL" && t.status !== statusFilter) {
        return false;
      }
      if (q) {
        const hay =
          `${t.title} ${t.description} ${t.customerName} ${t.customerPhone} ${t.assignedStaffName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [bucketFilter, nowMs, ownerScopedTasks, search, statusFilter]);

  const groupedSections = useMemo(() => {
    const buckets: Record<TaskBucket, StaffTaskRecord[]> = {
      OVERDUE: [],
      TODAY: [],
      UPCOMING: [],
      DONE: [],
    };
    for (const t of filteredTasks) {
      buckets[getTaskBucket(t, nowMs)].push(t);
    }
    const defs: Array<{
      key: TaskBucket;
      title: string;
      headerClass: string;
      badgeClass: string;
      rows: StaffTaskRecord[];
    }> = [
      {
        key: "OVERDUE",
        title: "Overdue",
        headerClass: "bg-rose-50/75 text-rose-900 border-b border-rose-200/80",
        badgeClass: "bg-rose-100 text-rose-800",
        rows: buckets.OVERDUE,
      },
      {
        key: "TODAY",
        title: "Due Today",
        headerClass: "bg-amber-50/70 text-amber-950 border-b border-amber-200/80",
        badgeClass: "bg-amber-100 text-amber-900",
        rows: buckets.TODAY,
      },
      {
        key: "UPCOMING",
        title: "Upcoming",
        headerClass: "bg-[#f4fbf8] text-[#008069] border-b border-emerald-200/70",
        badgeClass: "bg-emerald-100 text-[#008069]",
        rows: buckets.UPCOMING,
      },
      {
        key: "DONE",
        title: "Completed",
        headerClass: "bg-neutral-100/80 text-neutral-700 border-b border-neutral-200",
        badgeClass: "bg-neutral-200 text-neutral-700",
        rows: buckets.DONE,
      },
    ];
    return defs.filter((s) => s.rows.length > 0);
  }, [filteredTasks, nowMs]);

  function openEditTask(t: StaffTaskRecord) {
    setConfirmDeleteId(null);
    setEditingTaskId(t.id);
    setEditTitle(t.title);
    setEditDescription(t.description || "");
    setEditPriority(
      t.priority === "URGENT" || t.priority === "HIGH" ? t.priority : "NORMAL"
    );
    setEditDuePreset("");
    setEditCustomDueAt(toIstLocalInputValue(t.dueAt));
    setEditScheduledMessageText(t.scheduledMessageText || "");
  }

  async function handleSaveEdit(t: StaffTaskRecord) {
    if (!editTitle.trim() || busyId) return;
    const prevTasks =
      queryClient.getQueryData<StaffTaskRecord[]>(dashboardKeys.tasks) ?? tasks;
    const trimmedTitle = editTitle.trim();
    const trimmedDesc = editDescription.trim();
    const trimmedSched = editScheduledMessageText.trim();
    const optimisticDueAt = editDuePreset
      ? t.dueAt
      : editCustomDueAt
      ? new Date(`${editCustomDueAt}:00+05:30`).toISOString()
      : t.dueAt;
    updateTasksCache((prev) =>
      prev.map((item) =>
        item.id === t.id
          ? {
              ...item,
              title: trimmedTitle,
              description: trimmedDesc,
              priority: editPriority,
              dueAt: optimisticDueAt,
              ...(t.autoSendToClient
                ? { scheduledMessageText: trimmedSched }
                : {}),
            }
          : item
      )
    );
    setEditingTaskId(null);
    setBusyId(t.id);
    try {
      const payload: Record<string, unknown> = {
        id: t.id,
        title: trimmedTitle,
        description: trimmedDesc,
        priority: editPriority,
      };
      if (editDuePreset) {
        payload.dueText = editDuePreset;
      } else if (editCustomDueAt) {
        payload.dueAt = new Date(`${editCustomDueAt}:00+05:30`).toISOString();
      }
      if (t.autoSendToClient) {
        payload.scheduledMessageText = trimmedSched;
      }
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.task) {
        updateTasksCache((prev) =>
          prev.map((item) => (item.id === t.id ? data.task : item))
        );
        notify("Task updated.");
      } else {
        queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
        openEditTask(t);
        notify(data?.error || "Could not update task.");
      }
    } catch {
      queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
      openEditTask(t);
      notify("Network error while updating task.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim() || creating) return;
    setCreating(true);
    try {
      const assignee = staffList.find((s) => s.id === newAssigneeId);
      const customIso = newCustomDueAt
        ? new Date(`${newCustomDueAt}:00+05:30`).toISOString()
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
        updateTasksCache((prev) => [data.task, ...prev]);
        setNewTitle("");
        setNewCustomerName("");
        setNewCustomerPhone("");
        setNewDescription("");
        setNewCustomDueAt("");
        setNewAutoSendMsg("");
        setShowCreateForm(false);
        notify("Task saved.");
      } else {
        notify(data?.error || "Could not create task.");
      }
    } catch {
      notify("Network error while creating task.");
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleStatus(t: StaffTaskRecord) {
    const nextStatus = t.status === "DONE" ? "PENDING" : "DONE";
    const prevTasks =
      queryClient.getQueryData<StaffTaskRecord[]>(dashboardKeys.tasks) ?? tasks;
    updateTasksCache((prev) =>
      prev.map((item) =>
        item.id === t.id
          ? {
              ...item,
              status: nextStatus,
              completedAt:
                nextStatus === "DONE" ? new Date().toISOString() : null,
            }
          : item
      )
    );
    notify(nextStatus === "DONE" ? "Task completed." : "Task reopened.");
    setBusyId(t.id);
    try {
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: t.id, status: nextStatus }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.task) {
        updateTasksCache((prev) =>
          prev.map((item) => (item.id === t.id ? data.task : item))
        );
      } else {
        queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
        notify(data?.error || "Could not update task status.");
      }
    } catch {
      queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
      notify("Network error while updating task status.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleReschedule(
    t: StaffTaskRecord,
    opts: { snoozeMinutes?: number; dueText?: string }
  ) {
    const prevTasks =
      queryClient.getQueryData<StaffTaskRecord[]>(dashboardKeys.tasks) ?? tasks;
    const optimisticDueAt =
      typeof opts.snoozeMinutes === "number" && opts.snoozeMinutes > 0
        ? new Date(Date.now() + opts.snoozeMinutes * 60000).toISOString()
        : t.dueAt;
    updateTasksCache((prev) =>
      prev.map((item) =>
        item.id === t.id
          ? {
              ...item,
              dueAt: optimisticDueAt,
              dueLabel: opts.dueText || item.dueLabel,
            }
          : item
      )
    );
    setBusyId(t.id);
    try {
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: t.id, ...opts }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.task) {
        updateTasksCache((prev) =>
          prev.map((item) => (item.id === t.id ? data.task : item))
        );
        notify(`Moved reminder to ${data.task.dueLabel || "new time"}.`);
      } else {
        queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
        notify(data?.error || "Could not reschedule task.");
      }
    } catch {
      queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
      notify("Network error while rescheduling task.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleReassign(t: StaffTaskRecord, nextStaffId: string) {
    const staff = staffList.find((s) => s.id === nextStaffId);
    const prevTasks =
      queryClient.getQueryData<StaffTaskRecord[]>(dashboardKeys.tasks) ?? tasks;
    updateTasksCache((prev) =>
      prev.map((item) =>
        item.id === t.id
          ? {
              ...item,
              assignedStaffId: nextStaffId,
              assignedStaffName: staff?.name || item.assignedStaffName,
            }
          : item
      )
    );
    notify(`Assigned to ${staff?.name || "staff"}.`);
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
        updateTasksCache((prev) =>
          prev.map((item) => (item.id === t.id ? data.task : item))
        );
      } else {
        queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
        notify(data?.error || "Could not reassign task.");
      }
    } catch {
      queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
      notify("Network error while reassigning task.");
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
        updateTasksCache((prev) =>
          prev.map((item) => (item.id === t.id ? data.task : item))
        );
        notify(
          data?.summary ||
            (t.scheduledAction?.type
              ? "Scheduled action executed."
              : "Scheduled item sent to client.")
        );
      } else {
        notify(data?.error || "Could not execute scheduled task.");
      }
    } catch {
      notify("Network error while running scheduled task.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(t: StaffTaskRecord) {
    const prevTasks =
      queryClient.getQueryData<StaffTaskRecord[]>(dashboardKeys.tasks) ?? tasks;
    updateTasksCache((prev) => prev.filter((item) => item.id !== t.id));
    setConfirmDeleteId(null);
    notify("Task removed.");
    setBusyId(t.id);
    try {
      const res = await fetch(`/api/tasks?id=${encodeURIComponent(t.id)}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
        notify(data?.error || "Could not delete task.");
      }
    } catch {
      queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
      notify("Network error while deleting task.");
    } finally {
      setBusyId(null);
    }
  }

  const toggleBucketFilter = (target: TaskBucket) => {
    setBucketFilter((prev) => {
      const next = prev === target ? "ALL" : target;
      if (next === "DONE") {
        setStatusFilter("DONE");
      } else if (next !== "ALL" && statusFilter === "DONE") {
        setStatusFilter("PENDING");
      }
      return next;
    });
  };

  return (
    <div className="w-full min-h-full bg-neutral-50 p-4 sm:p-6 space-y-5">
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="cc-toast-in fixed bottom-4 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm z-50 px-4 py-2.5 rounded-xl bg-neutral-900 text-white text-xs font-medium shadow-xl text-center sm:text-left [overflow-wrap:anywhere]"
        >
          {toast}
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-900">
            Tasks &amp; Follow-Ups
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Follow-ups created by @ACRIO from internal chat notes or added manually by your team.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void reloadTasks(true)}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </button>
          <button
            type="button"
            aria-expanded={showCreateForm}
            onClick={() => setShowCreateForm((v) => !v)}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{showCreateForm ? "Close Form" : "New Task"}</span>
          </button>
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void reloadTasks(true)}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Clickable scoped KPI summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {(
          [
            {
              key: "OVERDUE" as const,
              label: "Overdue",
              count: stats.overdue,
              valueClass: "text-rose-700",
              activeRing: "border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/40",
            },
            {
              key: "TODAY" as const,
              label: "Due Today",
              count: stats.dueToday,
              valueClass: "text-amber-700",
              activeRing: "border-amber-500 ring-2 ring-amber-500/20 bg-amber-50/40",
            },
            {
              key: "UPCOMING" as const,
              label: "Upcoming",
              count: stats.upcoming,
              valueClass: "text-[#008069]",
              activeRing: "border-[#008069] ring-2 ring-[#008069]/20 bg-[#f4fbf8]",
            },
            {
              key: "DONE" as const,
              label: "Completed",
              count: stats.done,
              valueClass: "text-neutral-900",
              activeRing: "border-neutral-700 ring-2 ring-neutral-700/15 bg-neutral-100/70",
            },
          ] as const
        ).map((card) => {
          const active = bucketFilter === card.key;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => toggleBucketFilter(card.key)}
              className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                active
                  ? card.activeRing
                  : "bg-white border-neutral-200 hover:border-neutral-300"
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-neutral-600">
                <span>{card.label}</span>
                {active && (
                  <span className="text-[11px] font-semibold text-neutral-700 underline">
                    Clear
                  </span>
                )}
              </div>
              <div
                className={`metric-value text-2xl font-bold mt-1 ${card.valueClass}`}
              >
                {card.count}
              </div>
            </button>
          );
        })}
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
              <label htmlFor="task-new-title" className="block text-[11px] font-medium text-neutral-700 mb-1">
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
              <label htmlFor="task-new-custname" className="block text-[11px] font-medium text-neutral-700 mb-1">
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
              <label htmlFor="task-new-custphone" className="block text-[11px] font-medium text-neutral-700 mb-1">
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
              <label htmlFor="task-new-due" className="block text-[11px] font-medium text-neutral-700 mb-1">
                When (IST)
              </label>
              <div className="flex flex-wrap gap-1 mb-1.5">
                {[
                  { label: "In 30m", val: "in 30 minutes" },
                  { label: "Today 4 PM", val: "today 4pm" },
                  { label: "Tomorrow 11 AM", val: "tomorrow 11am" },
                ].map((preset) => (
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
              <label htmlFor="task-new-assignee" className="block text-[11px] font-medium text-neutral-700 mb-1">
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
              <label htmlFor="task-new-priority" className="block text-[11px] font-medium text-neutral-700 mb-1">
                Priority
              </label>
              <select
                id="task-new-priority"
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
              <label htmlFor="task-new-notes" className="block text-[11px] font-medium text-neutral-700 mb-1">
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
              <label htmlFor="task-new-msg" className="block text-[11px] font-medium text-neutral-700 mb-1">
                Optional WhatsApp Follow-Up Message (auto-sends at due time if 24h chat window is open)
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
              onClick={() => setShowCreateForm(false)}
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
      )}

      {/* Filter Bar + Grouped Task List */}
      <div className="rounded-xl bg-white border border-neutral-200 overflow-hidden">
        <div className="p-3.5 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="cc-segmented">
              {(["MINE", "ALL"] as const).map((ow) => (
                <button
                  key={ow}
                  type="button"
                  onClick={() => handleSetOwnerFilter(ow)}
                  className={`cc-segmented-item px-3 py-1 min-h-[44px] sm:min-h-0 text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 ${
                    ownerFilter === ow
                      ? "bg-white text-neutral-900 shadow-2xs"
                      : "text-neutral-600 hover:text-neutral-900"
                  }`}
                >
                  <span>{ow === "MINE" ? "My Tasks" : "All Team"}</span>
                  <span className="px-1.5 py-0.2 rounded-full bg-neutral-100 text-[11px] tabular-nums text-neutral-700">
                    {ow === "MINE" ? ownerCounts.mineOpen : ownerCounts.allOpen}
                  </span>
                </button>
              ))}
            </div>

            <div className="cc-segmented">
              {(["PENDING", "DONE", "ALL"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setStatusFilter(st);
                    if (bucketFilter !== "ALL") setBucketFilter("ALL");
                  }}
                  className={`cc-segmented-item px-3 py-1 min-h-[44px] sm:min-h-0 text-xs font-semibold cursor-pointer ${
                    bucketFilter === "ALL" && statusFilter === st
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

            {bucketFilter !== "ALL" && (
              <button
                type="button"
                onClick={() => setBucketFilter("ALL")}
                className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[44px] sm:min-h-7 rounded-lg bg-[#e8f5f0] text-[#008069] border border-emerald-200 text-xs font-semibold cursor-pointer"
              >
                <span>
                  {bucketFilter === "OVERDUE"
                    ? "Overdue only"
                    : bucketFilter === "TODAY"
                    ? "Due Today only"
                    : bucketFilter === "UPCOMING"
                    ? "Upcoming only"
                    : "Completed only"}
                </span>
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search tasks or customers"
              placeholder="Search tasks or customers..."
              className="w-full rounded-lg border border-neutral-300 pl-8 pr-10 py-2 sm:py-1.5 text-xs bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear search"
                className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] sm:min-w-7 sm:min-h-7 inline-flex items-center justify-center rounded-lg text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {groupedSections.length === 0 ? (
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
          <div>
            {groupedSections.map((section) => (
              <div key={section.key} className="border-b border-neutral-200 last:border-b-0">
                <div
                  className={`px-4 py-2 flex items-center justify-between text-xs font-semibold ${section.headerClass}`}
                >
                  <span>{section.title}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] tabular-nums ${section.badgeClass}`}
                  >
                    {section.rows.length}
                  </span>
                </div>
                <div className="divide-y divide-neutral-200">
                  {section.rows.map((t) => {
                    const dueMs =
                      t.dueAt && !Number.isNaN(Date.parse(t.dueAt))
                        ? Date.parse(t.dueAt)
                        : null;
                    const isOverdue =
                      t.status === "PENDING" && dueMs !== null && dueMs < nowMs;
                    const isDone = t.status === "DONE";
                    const isRowBusy = busyId === t.id;
                    const isEditing = editingTaskId === t.id;
                    const isConfirmingDelete = confirmDeleteId === t.id;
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
                        key={t.id}
                        className={`p-3.5 sm:px-4 space-y-3 transition-colors border-l-4 ${
                          isOverdue
                            ? "border-l-rose-500 bg-white hover:bg-neutral-50/70"
                            : section.key === "TODAY"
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
                              aria-label={isDone ? `Mark "${t.title}" as not done` : `Mark "${t.title}" as done`}
                              disabled={isRowBusy}
                              onClick={() => void handleToggleStatus(t)}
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
                                    isDone
                                      ? "line-through text-neutral-500"
                                      : "text-neutral-900"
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
                                          {isCrmAction
                                            ? "Executed"
                                            : "Sent to client"}
                                        </span>
                                      </span>
                                    ) : !isDone ? (
                                      <LiveCountdownBadge
                                        targetIso={t.dueAt}
                                        prefix={isCrmAction ? "Runs in" : "Sends in"}
                                        dueNowLabel={
                                          isCrmAction
                                            ? "Running now..."
                                            : "Sending now..."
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
                                          onClick={() => {
                                            void navigator.clipboard?.writeText(
                                              t.customerPhone
                                            );
                                            notify("Copied customer phone.");
                                          }}
                                          title="Copy phone number"
                                          aria-label={`Copy phone number for ${t.customerName || t.customerPhone}`}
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
                                      {isOverdue ? `Overdue • ${t.dueLabel}` : t.dueLabel}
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
                                {t.createdByName && (
                                  <span>Requested by {t.createdByName}</span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0 pl-8 lg:pl-0">
                            <select
                              aria-label="Assign task to team member"
                              disabled={isRowBusy}
                              value={t.assignedStaffId || ""}
                              onChange={(e) => void handleReassign(t, e.target.value)}
                              className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1 min-h-[44px] sm:min-h-8 text-xs text-neutral-800"
                            >
                              <option value="">Unassigned</option>
                              {staffList.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                            </select>

                            {!isDone &&
                              isAutoScheduled &&
                              t.conversationId && (
                                <button
                                  type="button"
                                  disabled={isRowBusy}
                                  onClick={() => void handleSendNow(t)}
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
                                  onClick={() =>
                                    void handleReschedule(t, { snoozeMinutes: 30 })
                                  }
                                  className="px-2.5 py-1 min-h-[44px] sm:min-h-6 rounded hover:bg-white cursor-pointer"
                                  title="Snooze 30 minutes"
                                >
                                  +30m
                                </button>
                                <button
                                  type="button"
                                  disabled={isRowBusy}
                                  onClick={() =>
                                    void handleReschedule(t, { snoozeMinutes: 60 })
                                  }
                                  className="px-2.5 py-1 min-h-[44px] sm:min-h-6 rounded hover:bg-white cursor-pointer"
                                  title="Snooze 1 hour"
                                >
                                  +1h
                                </button>
                                <button
                                  type="button"
                                  disabled={isRowBusy}
                                  onClick={() =>
                                    void handleReschedule(t, {
                                      dueText: "tomorrow 11am",
                                    })
                                  }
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
                                onClick={() =>
                                  isEditing ? setEditingTaskId(null) : openEditTask(t)
                                }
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
                                href={`/dashboard/inbox?chat=${encodeURIComponent(
                                  t.conversationId
                                )}`}
                                className="cc-btn cc-btn-sm min-h-[44px] sm:min-h-8 bg-[#e8f5f0] hover:bg-[#d8efe6] text-[#008069] border border-emerald-200"
                              >
                                <span>Open Chat</span>
                                <ExternalLink className="w-3 h-3" />
                              </Link>
                            )}

                            {isConfirmingDelete ? (
                              <div className="inline-flex items-center gap-1 rounded-lg bg-rose-50 border border-rose-200 px-2 py-1 text-[11px]">
                                <span className="font-semibold text-rose-800">
                                  Delete?
                                </span>
                                <button
                                  type="button"
                                  disabled={isRowBusy}
                                  onClick={() => void handleDelete(t)}
                                  className="px-3 py-1 sm:px-1.5 sm:py-0.5 min-h-[44px] sm:min-h-6 rounded bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
                                >
                                  Yes
                                </button>
                                <button
                                  type="button"
                                  disabled={isRowBusy}
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-3 py-1 sm:px-1.5 sm:py-0.5 min-h-[44px] sm:min-h-6 rounded bg-white border border-neutral-300 text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                                >
                                  No
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isRowBusy}
                                onClick={() => setConfirmDeleteId(t.id)}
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
                          <div className="ml-8 rounded-xl bg-neutral-50 border border-neutral-200 p-3 space-y-2.5 cc-page-in">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                              <div className="sm:col-span-2">
                                <label htmlFor={`task-edit-title-${t.id}`} className="block text-[11px] font-medium text-neutral-600 mb-1">
                                  Task title
                                </label>
                                <input
                                  id={`task-edit-title-${t.id}`}
                                  type="text"
                                  value={editTitle}
                                  onChange={(e) => setEditTitle(e.target.value)}
                                  className="w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs"
                                />
                              </div>
                              <div>
                                <label htmlFor={`task-edit-priority-${t.id}`} className="block text-[11px] font-medium text-neutral-600 mb-1">
                                  Priority
                                </label>
                                <select
                                  id={`task-edit-priority-${t.id}`}
                                  value={editPriority}
                                  onChange={(e) =>
                                    setEditPriority(
                                      e.target.value as "NORMAL" | "HIGH" | "URGENT"
                                    )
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
                                <label htmlFor={`task-edit-due-${t.id}`} className="block text-[11px] font-medium text-neutral-600 mb-1">
                                  Due time (IST)
                                </label>
                                <div className="flex flex-wrap gap-1 mb-1">
                                  {[
                                    { label: "In 30m", val: "in 30 minutes" },
                                    { label: "In 2h", val: "in 2 hours" },
                                    { label: "Today 4 PM", val: "today 4pm" },
                                    { label: "Tmrw 11 AM", val: "tomorrow 11am" },
                                  ].map((p) => (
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
                                  id={`task-edit-due-${t.id}`}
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
                                <label htmlFor={`task-edit-notes-${t.id}`} className="block text-[11px] font-medium text-neutral-600 mb-1">
                                  Notes / context
                                </label>
                                <textarea
                                  id={`task-edit-notes-${t.id}`}
                                  rows={2}
                                  value={editDescription}
                                  onChange={(e) => setEditDescription(e.target.value)}
                                  className="w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs"
                                />
                              </div>
                            </div>

                            {t.autoSendToClient && (
                              <div>
                                <label htmlFor={`task-edit-msg-${t.id}`} className="block text-[11px] font-medium text-[#008069] mb-1">
                                  Scheduled WhatsApp message text
                                </label>
                                <textarea
                                  id={`task-edit-msg-${t.id}`}
                                  rows={3}
                                  value={editScheduledMessageText}
                                  onChange={(e) =>
                                    setEditScheduledMessageText(e.target.value)
                                  }
                                  className="w-full rounded-lg border border-[#008069]/35 bg-white px-2.5 py-1.5 text-xs"
                                />
                              </div>
                            )}

                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingTaskId(null)}
                                className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={isRowBusy || !editTitle.trim()}
                                onClick={() => void handleSaveEdit(t)}
                                className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-50"
                              >
                                Save Changes
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
