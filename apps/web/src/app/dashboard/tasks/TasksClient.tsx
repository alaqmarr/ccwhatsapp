"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertCircle,
  CheckSquare,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { StaffTaskRecord } from "@cc/database";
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
import type { TaskStaffOption } from "./TaskCreateForm";
import type { TaskEditValues } from "./TaskInlineEditForm";
import { TaskRowCard, type TaskBucket } from "./TaskRowCard";

const TaskCreateForm = dynamic(
  () => import("./TaskCreateForm").then((m) => m.TaskCreateForm),
  { ssr: false }
);

type BucketFilter = "ALL" | TaskBucket;

type VirtualTaskListItem =
  | {
      type: "header";
      key: TaskBucket;
      title: string;
      headerClass: string;
      badgeClass: string;
      count: number;
    }
  | {
      type: "task";
      key: string;
      task: StaffTaskRecord;
      bucket: TaskBucket;
      isOverdue: boolean;
    };

const OWNER_STORAGE_KEY = "cc_tasks_owner_filter";

function computeTaskBucketFast(
  t: StaffTaskRecord,
  nowMs: number,
  todayPrefix: string
): { bucket: TaskBucket; dueMs: number | null; isOverdue: boolean } {
  if (t.status === "DONE" || t.status === "CANCELLED") {
    return { bucket: "DONE", dueMs: null, isOverdue: false };
  }
  if (!t.dueAt) {
    return { bucket: "UPCOMING", dueMs: null, isOverdue: false };
  }
  const dueMs = Date.parse(t.dueAt);
  if (Number.isNaN(dueMs)) {
    return { bucket: "UPCOMING", dueMs: null, isOverdue: false };
  }
  if (dueMs < nowMs) {
    return { bucket: "OVERDUE", dueMs, isOverdue: t.status === "PENDING" };
  }
  const dueIstDay = new Date(dueMs + 19800000).toISOString().slice(0, 10);
  return {
    bucket: dueIstDay === todayPrefix ? "TODAY" : "UPCOMING",
    dueMs,
    isOverdue: false,
  };
}

const SECTION_META: Array<{
  key: TaskBucket;
  title: string;
  headerClass: string;
  badgeClass: string;
}> = [
  {
    key: "OVERDUE",
    title: "Overdue",
    headerClass: "bg-rose-50/75 text-rose-900 border-b border-rose-200/80",
    badgeClass: "bg-rose-100 text-rose-800",
  },
  {
    key: "TODAY",
    title: "Due Today",
    headerClass: "bg-amber-50/70 text-amber-950 border-b border-amber-200/80",
    badgeClass: "bg-amber-100 text-amber-900",
  },
  {
    key: "UPCOMING",
    title: "Upcoming",
    headerClass: "bg-[#f4fbf8] text-[#008069] border-b border-emerald-200/70",
    badgeClass: "bg-emerald-100 text-[#008069]",
  },
  {
    key: "DONE",
    title: "Completed",
    headerClass: "bg-neutral-100/80 text-neutral-700 border-b border-neutral-200",
    badgeClass: "bg-neutral-200 text-neutral-700",
  },
];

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

  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const refreshing = tasksQuery.isFetching;
  const loadError = tasksQuery.error?.message ?? "";
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [tasksUrlHydrated, setTasksUrlHydrated] = useState(false);
  const tasksFromPopstateRef = useRef(false);
  const pendingEditTaskRef = useRef<string | null>(null);
  const scrollParentRef = useRef<HTMLDivElement | null>(null);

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
    setTasksUrlHydrated(true);
  }, []);

  useEffect(() => {
    const editId = pendingEditTaskRef.current;
    if (!editId || tasksQuery.isLoading) return;
    pendingEditTaskRef.current = null;
    const match = tasks.find((t) => t.id === editId);
    if (match) {
      setConfirmDeleteId(null);
      setEditingTaskId(match.id);
    }
  }, [tasks, tasksQuery.isLoading]);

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
      if (match) {
        setConfirmDeleteId(null);
        setEditingTaskId(match.id);
      }
    } else {
      pendingEditTaskRef.current = null;
      setEditingTaskId(null);
    }
    setTimeout(() => {
      tasksFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!tasksUrlHydrated || tasksFromPopstateRef.current) return;
    syncUrlParams(
      {
        owner: ownerFilter !== "MINE" ? ownerFilter : null,
        status: statusFilter !== "PENDING" ? statusFilter : null,
        bucket: bucketFilter !== "ALL" ? bucketFilter : null,
      },
      "replace"
    );
  }, [tasksUrlHydrated, ownerFilter, statusFilter, bucketFilter]);

  useEffect(() => {
    if (!tasksUrlHydrated || tasksFromPopstateRef.current) return;
    const timer = window.setTimeout(() => {
      syncUrlParams({ q: search.trim() || null }, "replace");
    }, 250);
    return () => window.clearTimeout(timer);
  }, [tasksUrlHydrated, search]);

  useEffect(() => {
    if (!tasksUrlHydrated || tasksFromPopstateRef.current) return;
    if (pendingEditTaskRef.current) return;
    syncUrlParams(
      { edit: editingTaskId || null },
      editingTaskId ? "push" : "replace"
    );
  }, [tasksUrlHydrated, editingTaskId]);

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
    const id = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        setNowMs(Date.now());
      }
    }, 60000);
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

  // Single-pass derivation of ownerCounts, KPI stats, and flattened virtualized items
  const { ownerCounts, stats, virtualItems } = useMemo(() => {
    let mineOpen = 0;
    let allOpen = 0;
    let overdue = 0;
    let dueToday = 0;
    let upcoming = 0;
    let done = 0;

    const todayPrefix = new Date(nowMs + 19800000).toISOString().slice(0, 10);
    const q = search.trim().toLowerCase();
    const buckets: Record<
      TaskBucket,
      Array<{ task: StaffTaskRecord; isOverdue: boolean }>
    > = {
      OVERDUE: [],
      TODAY: [],
      UPCOMING: [],
      DONE: [],
    };

    for (const t of tasks) {
      if (t.status === "PENDING") {
        allOpen++;
        if (t.assignedStaffId === currentUserId) mineOpen++;
      }
      if (ownerFilter === "MINE" && t.assignedStaffId !== currentUserId) continue;
      if (t.status === "CANCELLED") continue;

      const { bucket, isOverdue } = computeTaskBucketFast(t, nowMs, todayPrefix);
      if (bucket === "DONE") done++;
      else if (bucket === "OVERDUE") overdue++;
      else if (bucket === "TODAY") dueToday++;
      else upcoming++;

      if (bucketFilter !== "ALL") {
        if (bucket !== bucketFilter) continue;
      } else if (statusFilter !== "ALL" && t.status !== statusFilter) {
        continue;
      }

      if (q) {
        const hay =
          `${t.title} ${t.description} ${t.customerName} ${t.customerPhone} ${t.assignedStaffName}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }

      buckets[bucket].push({ task: t, isOverdue });
    }

    const items: VirtualTaskListItem[] = [];
    for (const sec of SECTION_META) {
      const rows = buckets[sec.key];
      if (rows.length === 0) continue;
      items.push({
        type: "header",
        key: sec.key,
        title: sec.title,
        headerClass: sec.headerClass,
        badgeClass: sec.badgeClass,
        count: rows.length,
      });
      for (const r of rows) {
        items.push({
          type: "task",
          key: r.task.id,
          task: r.task,
          bucket: sec.key,
          isOverdue: r.isOverdue,
        });
      }
    }

    return {
      ownerCounts: { mineOpen, allOpen },
      stats: { overdue, dueToday, upcoming, done },
      virtualItems: items,
    };
  }, [bucketFilter, currentUserId, nowMs, ownerFilter, search, statusFilter, tasks]);

  const rowVirtualizer = useVirtualizer({
    count: virtualItems.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: (index) => (virtualItems[index]?.type === "header" ? 36 : 132),
    overscan: 6,
    getItemKey: (idx) => virtualItems[idx]?.key ?? idx,
  });

  const handleSaveEdit = useCallback(
    async (t: StaffTaskRecord, values: TaskEditValues) => {
      if (!values.title.trim() || busyId) return;
      const prevTasks =
        queryClient.getQueryData<StaffTaskRecord[]>(dashboardKeys.tasks) ?? tasks;
      const trimmedTitle = values.title.trim();
      const trimmedDesc = values.description.trim();
      const trimmedSched = values.scheduledMessageText.trim();
      const parseLocalIstIso = (raw: string): string | null => {
        const clean = raw.trim();
        if (!clean) return null;
        const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(clean)
          ? clean
          : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(clean)
          ? `${clean}:00`
          : clean;
        const d = new Date(
          /[zZ]|[+-]\d{2}:\d{2}$/.test(normalized)
            ? normalized
            : `${normalized}+05:30`
        );
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
      };
      const optimisticDueAt = values.duePreset
        ? t.dueAt
        : values.customDueAt
        ? parseLocalIstIso(values.customDueAt) ?? t.dueAt
        : t.dueAt;
      updateTasksCache((prev) =>
        prev.map((item) =>
          item.id === t.id
            ? {
                ...item,
                title: trimmedTitle,
                description: trimmedDesc,
                priority: values.priority,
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
          priority: values.priority,
        };
        if (values.duePreset) {
          payload.dueText = values.duePreset;
        } else if (values.customDueAt) {
          const parsedIso = parseLocalIstIso(values.customDueAt);
          if (parsedIso) payload.dueAt = parsedIso;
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
          setEditingTaskId(t.id);
          notify(data?.error || "Could not update task.");
        }
      } catch {
        queryClient.setQueryData(dashboardKeys.tasks, prevTasks);
        setEditingTaskId(t.id);
        notify("Network error while updating task.");
      } finally {
        setBusyId(null);
      }
    },
    [busyId, notify, queryClient, tasks, updateTasksCache]
  );

  const handleToggleStatus = useCallback(
    async (t: StaffTaskRecord) => {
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
    },
    [notify, queryClient, tasks, updateTasksCache]
  );

  const handleReschedule = useCallback(
    async (
      t: StaffTaskRecord,
      opts: { snoozeMinutes?: number; dueText?: string }
    ) => {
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
    },
    [notify, queryClient, tasks, updateTasksCache]
  );

  const handleReassign = useCallback(
    async (t: StaffTaskRecord, nextStaffId: string) => {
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
    },
    [notify, queryClient, staffList, tasks, updateTasksCache]
  );

  const handleSendNow = useCallback(
    async (t: StaffTaskRecord) => {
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
    },
    [notify, updateTasksCache]
  );

  const handleDelete = useCallback(
    async (t: StaffTaskRecord) => {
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
    },
    [notify, queryClient, tasks, updateTasksCache]
  );

  const handleToggleEdit = useCallback(
    (t: StaffTaskRecord, currentlyEditing: boolean) => {
      if (currentlyEditing) {
        setEditingTaskId(null);
      } else {
        setConfirmDeleteId(null);
        setEditingTaskId(t.id);
      }
    },
    []
  );

  const handleCancelEdit = useCallback(() => setEditingTaskId(null), []);
  const handleRequestDelete = useCallback(
    (id: string) => setConfirmDeleteId(id),
    []
  );
  const handleCancelDelete = useCallback(() => setConfirmDeleteId(null), []);
  const handleCopyPhone = useCallback(
    (phone: string) => {
      void navigator.clipboard?.writeText(phone);
      notify("Copied customer phone.");
    },
    [notify]
  );
  const handleCreatedTask = useCallback(
    (newTask: StaffTaskRecord) => {
      updateTasksCache((prev) => [newTask, ...prev]);
    },
    [updateTasksCache]
  );
  const handleCloseCreateForm = useCallback(() => setShowCreateForm(false), []);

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
            Follow-ups created by @ACRIO from internal chat notes or added
            manually by your team.
          </p>
        </div>
        <div className="w-full sm:w-auto min-w-0 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void reloadTasks(true)}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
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
              activeRing:
                "border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/40",
            },
            {
              key: "TODAY" as const,
              label: "Due Today",
              count: stats.dueToday,
              valueClass: "text-amber-700",
              activeRing:
                "border-amber-500 ring-2 ring-amber-500/20 bg-amber-50/40",
            },
            {
              key: "UPCOMING" as const,
              label: "Upcoming",
              count: stats.upcoming,
              valueClass: "text-[#008069]",
              activeRing:
                "border-[#008069] ring-2 ring-[#008069]/20 bg-[#f4fbf8]",
            },
            {
              key: "DONE" as const,
              label: "Completed",
              count: stats.done,
              valueClass: "text-neutral-900",
              activeRing:
                "border-neutral-700 ring-2 ring-neutral-700/15 bg-neutral-100/70",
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

      {showCreateForm && (
        <TaskCreateForm
          currentUserId={currentUserId}
          currentUserName={currentUserName}
          staffList={staffList}
          onCreated={handleCreatedTask}
          onClose={handleCloseCreateForm}
          onNotify={notify}
        />
      )}

      {/* Filter Bar + Virtualized Grouped Task List */}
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

        {virtualItems.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <div className="mx-auto w-10 h-10 rounded-full bg-[#e8f5f0] text-[#008069] flex items-center justify-center">
              <CheckSquare className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-neutral-900">
              No tasks match this filter
            </p>
            <p className="text-xs text-neutral-600 max-w-md mx-auto">
              Mention @ACRIO in any internal chat note (for example: &quot;@ACRIO
              please follow-up with the customer by 4pm today&quot;) to create a
              task automatically.
            </p>
          </div>
        ) : (
          <div
            ref={scrollParentRef}
            className="max-h-[72vh] overflow-y-auto scroll-contain"
          >
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const item = virtualItems[vRow.index];
                if (!item) return null;
                return (
                  <div
                    key={vRow.key}
                    data-index={vRow.index}
                    ref={rowVirtualizer.measureElement}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${vRow.start}px)`,
                    }}
                  >
                    {item.type === "header" ? (
                      <div
                        className={`px-4 py-2 flex items-center justify-between text-xs font-semibold ${item.headerClass}`}
                      >
                        <span>{item.title}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] tabular-nums ${item.badgeClass}`}
                        >
                          {item.count}
                        </span>
                      </div>
                    ) : (
                      <TaskRowCard
                        task={item.task}
                        sectionKey={item.bucket}
                        isOverdue={item.isOverdue}
                        isRowBusy={busyId === item.task.id}
                        isEditing={editingTaskId === item.task.id}
                        isConfirmingDelete={confirmDeleteId === item.task.id}
                        staffList={staffList}
                        onToggleStatus={handleToggleStatus}
                        onReassign={handleReassign}
                        onSendNow={handleSendNow}
                        onReschedule={handleReschedule}
                        onToggleEdit={handleToggleEdit}
                        onSaveEdit={handleSaveEdit}
                        onCancelEdit={handleCancelEdit}
                        onRequestDelete={handleRequestDelete}
                        onCancelDelete={handleCancelDelete}
                        onConfirmDelete={handleDelete}
                        onCopyPhone={handleCopyPhone}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
