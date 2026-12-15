"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  StaffTaskScheduledAction,
  StaffTaskScheduledAttachment,
} from "@cc/database";
import type {
  ChatMessage,
  ConversationDetailBundle,
  ConversationSummary,
  InitialInboxPayload,
  TeamOption,
} from "@/lib/inbox-server-data";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import {
  matchesInboxQuickFilter,
  sortConversationsByPinnedAndDate,
} from "@/lib/inbox-filter-helpers";
import { MY_LEADS_THREAD_ID, useInboxStore } from "@/lib/inbox-store";
import type { MyLeadItem } from "@/lib/leads-types";
import {
  appendOptimisticMessageToCache,
  attachInboxRealtimeQuerySync,
  fetchConversationDetail,
  fetchConversationDrawer,
  fetchInboxThreads,
  inboxKeys,
  loadOlderMessagesIntoCache,
  mergeServerDetailWithCached,
  patchOptimisticMessageInCache,
  prefetchConversationDetail,
} from "@/lib/inbox-queries";

export function useInboxRealtimeAndData({
  initialData,
  selectedId,
  setSelectedId,
  setMobilePane,
  setTeams,
  setComposerMode,
  setTemplateDialogOpen,
  setReplyText,
  composerInputRef,
  syncProfileFields,
  showToast,
}: {
  initialData: InitialInboxPayload;
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  setMobilePane: (pane: "LIST" | "CHAT") => void;
  setTeams: React.Dispatch<React.SetStateAction<TeamOption[]>>;
  setComposerMode: (m: "REPLY" | "TEMPLATE" | "NOTE") => void;
  setTemplateDialogOpen: (open: boolean) => void;
  setReplyText: (next: string | ((prev: string) => string)) => void;
  composerInputRef: React.RefObject<HTMLTextAreaElement | null>;
  syncProfileFields: (bundle: ConversationDetailBundle) => void;
  showToast: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const audienceTab = useInboxStore((s) => s.audienceTab);
  const quickFilter = useInboxStore((s) => s.quickFilter);
  const teamFilter = useInboxStore((s) => s.teamFilter);
  const staffFilter = useInboxStore((s) => s.staffFilter);
  const searchQuery = useInboxStore((s) => s.searchQuery);
  const showRightDrawer = useInboxStore((s) => s.showRightDrawer);
  const mobilePane = useInboxStore((s) => s.mobilePane);
  const shouldIncludeDrawer = showRightDrawer || mobilePane === "INFO";

  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const serverOffsetMsRef = useRef<number>(
    initialData.serverNowMs ? initialData.serverNowMs - Date.now() : 0
  );
  const [nowMs, setNowMs] = useState<number>(initialData.serverNowMs);
  const [callbackReqs, setCallbackReqs] = useState<Record<string, unknown>[]>(
    []
  );
  const [pendingTasksList, setPendingTasksList] = useState<
    Array<{
      id: string;
      conversationId: string | null;
      customerName: string;
      customerPhone: string;
      title: string;
      description: string;
      priority: string;
      status: string;
      dueAt: string | null;
      dueLabel: string;
      assignedStaffId: string | null;
      assignedStaffName: string;
      source: string;
      scheduledMessageText: string;
      scheduledAttachment?: StaffTaskScheduledAttachment | null;
      scheduledAction?: StaffTaskScheduledAction | null;
      autoSendToClient: boolean;
      sentAt: string | null;
      sendError: string;
    }>
  >([]);
  const [unreadMentionConvIds, setUnreadMentionConvIds] = useState<string[]>(
    []
  );

  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const optimisticSeqRef = useRef<number>(0);
  const recentLocalMsgIdsRef = useRef<Map<string, number>>(new Map());
  const threadRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const lastSyncedProfileConvIdRef = useRef<string | null>(
    initialData.initialDetail?.conversation.id || null
  );

  const threadsQuery = useQuery<ConversationSummary[]>({
    queryKey: inboxKeys.threads,
    queryFn: fetchInboxThreads,
    initialData: initialData.threads,
    initialDataUpdatedAt: initialData.serverNowMs || Date.now(),
    staleTime: 10_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const threads = threadsQuery.data ?? initialData.threads;
  const refreshingThreads = threadsQuery.isFetching;
  const threadsError = threadsQuery.isError
    ? threadsQuery.error instanceof Error
      ? threadsQuery.error.message
      : "Could not refresh chats list right now."
    : "";

  const [myLeadsScopeAll, setMyLeadsScopeAll] = useState(false);

  const myLeadsQuery = useQuery<{
    leads: MyLeadItem[];
    summary: { total: number; pendingCount: number };
  }>({
    queryKey: ["inbox", "my-leads", myLeadsScopeAll ? "all" : "mine"],
    queryFn: async () => {
      const url = myLeadsScopeAll
        ? "/api/leads/mine?scope=all"
        : "/api/leads/mine";
      const res = await fetch(url, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "Could not load your assigned leads.");
      }
      return {
        leads: (data.leads || []) as MyLeadItem[],
        summary: {
          total: Number(data.summary?.total || 0),
          pendingCount: Number(data.summary?.pendingCount || 0),
        },
      };
    },
    staleTime: 10_000,
    refetchInterval: 45_000,
    refetchIntervalInBackground: false,
  });

  const myLeads = myLeadsQuery.data?.leads ?? [];
  const myLeadsLoading = myLeadsQuery.isFetching;
  const myLeadsError = myLeadsQuery.isError
    ? myLeadsQuery.error instanceof Error
      ? myLeadsQuery.error.message
      : "Could not load leads right now."
    : "";

  const detailQuery = useQuery<ConversationDetailBundle>({
    queryKey: inboxKeys.detail(selectedId || "__none__"),
    enabled: Boolean(selectedId) && selectedId !== MY_LEADS_THREAD_ID,
    staleTime: 8_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    initialData:
      selectedId &&
      selectedId === initialData.initialSelectedId &&
      initialData.initialDetail
        ? initialData.initialDetail
        : undefined,
    queryFn: async () => {
      const targetId = selectedId!;
      const data = await fetchConversationDetail(targetId, {
        includeDrawer: shouldIncludeDrawer,
      });
      if (Array.isArray(data.teams) && data.teams.length > 0) {
        setTeams((prev) =>
          prev.length > 0 ? prev : (data.teams as TeamOption[])
        );
      }
      const merged = mergeServerDetailWithCached(queryClient, targetId, data);
      if (selectedIdRef.current === targetId) {
        queryClient.setQueryData<ConversationSummary[]>(
          inboxKeys.threads,
          (prev) =>
            prev
              ? prev.map((t) =>
                  t.id === targetId ? { ...t, unreadCount: 0 } : t
                )
              : prev
        );
      }
      return merged;
    },
  });
  const detail = detailQuery.data ?? null;
  const syncingThread = Boolean(selectedId) && detailQuery.isFetching;
  const detailError =
    selectedId && !detail && detailQuery.isError
      ? detailQuery.error instanceof Error
        ? detailQuery.error.message
        : "Could not load this conversation right now."
      : "";

  const callbackConvIds = useMemo(
    () => callbackReqs.map((r) => String(r.conversation_id)),
    [callbackReqs]
  );

  const taskConvIds = useMemo(
    () =>
      Array.from(
        new Set(
          pendingTasksList
            .map((t) => t.conversationId)
            .filter((cid): cid is string => Boolean(cid))
        )
      ),
    [pendingTasksList]
  );

  const activeConvTasks = useMemo(
    () =>
      selectedId
        ? pendingTasksList.filter((t) => t.conversationId === selectedId)
        : [],
    [pendingTasksList, selectedId]
  );

  const pendingCallback = useMemo(() => {
    const row = selectedId
      ? callbackReqs.find((r) => String(r.conversation_id) === selectedId)
      : undefined;
    return row
      ? {
          id: String(row.id),
          slot: String(row.preferred_slot || ""),
          topic: String(row.topic || ""),
          phone: String(row.customer_phone || ""),
          assignedStaffId: row.assigned_staff_id ? String(row.assigned_staff_id) : "",
          assignedStaffName: row.assigned_staff_name ? String(row.assigned_staff_name) : "",
          createdAt: String(row.created_at || ""),
        }
      : null;
  }, [callbackReqs, selectedId]);

  useEffect(() => {
    let cancelled = false;
    let lastSignalsAt = 0;
    let debounceTimer: number | null = null;
    let inflightAbort: AbortController | null = null;
    const runLoadSignals = async () => {
      inflightAbort?.abort();
      const ctrl = new AbortController();
      inflightAbort = ctrl;
      try {
        lastSignalsAt = Date.now();
        const [cbRes, ntfRes, taskRes] = await Promise.all([
          fetch("/api/callback-requests?status=PENDING", {
            cache: "no-store",
            signal: ctrl.signal,
          }),
          fetch("/api/notifications", { cache: "no-store", signal: ctrl.signal }),
          fetch("/api/tasks?status=PENDING", { cache: "no-store", signal: ctrl.signal }),
        ]);
        if (cbRes.status === 401 || ntfRes.status === 401 || taskRes.status === 401) {
          return;
        }
        const [cbData, ntfData, taskData] = await Promise.all([
          cbRes.json().catch(() => ({})),
          ntfRes.json().catch(() => ({})),
          taskRes.json().catch(() => ({})),
        ]);
        if (cancelled) return;
        if (cbData?.ok) {
          setCallbackReqs(
            (cbData.requests || []) as Record<string, unknown>[]
          );
        }
        if (taskData?.ok && Array.isArray(taskData.tasks)) {
          setPendingTasksList(taskData.tasks);
        }
        if (ntfData?.ok) {
          const unreadIds = (
            (ntfData.notifications || []) as Record<string, unknown>[]
          )
            .filter((n) => !n.isRead && n.type !== "CALLBACK")
            .map((n) => String(n.conversationId));
          setUnreadMentionConvIds(Array.from(new Set(unreadIds)));
        }
      } catch {
        // ignore transient signal fetch errors and aborts
      }
    };
    const loadSignals = () => {
      if (cancelled) return;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void runLoadSignals();
      }, 200);
    };
    void runLoadSignals();
    const unsubCb = subscribeRealtimeEvent("callback:new", loadSignals);
    const unsubMention = subscribeRealtimeEvent("staff:mention", loadSignals);
    const unsubTask = subscribeRealtimeEvent("task:updated", loadSignals);
    const reloadMyLeads = () => {
      void queryClient.invalidateQueries({ queryKey: ["inbox", "my-leads"] });
    };
    const unsubAssign = subscribeRealtimeEvent(
      "conversation:assigned",
      reloadMyLeads
    );
    const unsubCq = subscribeRealtimeEvent("call_queue:updated", reloadMyLeads);
    const onFocusOrVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastSignalsAt < 3_000) return;
      setNowMs(Date.now() + serverOffsetMsRef.current);
      loadSignals();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      cancelled = true;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      inflightAbort?.abort();
      unsubCb();
      unsubMention();
      unsubTask();
      unsubAssign();
      unsubCq();
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [queryClient]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const k = e.key.toLowerCase();
      if (k === "r") {
        e.preventDefault();
        setComposerMode("REPLY");
        setTimeout(() => composerInputRef.current?.focus(), 20);
      } else if (k === "n") {
        e.preventDefault();
        setComposerMode("NOTE");
        setTimeout(() => composerInputRef.current?.focus(), 20);
      } else if (k === "t") {
        e.preventDefault();
        setComposerMode("TEMPLATE");
        setTemplateDialogOpen(true);
      } else if (k === "a") {
        e.preventDefault();
        setComposerMode("NOTE");
        setTimeout(() => {
          setReplyText((prev) =>
            prev.includes("@ACRIO") ? prev : `@ACRIO ${prev}`
          );
          requestAnimationFrame(() => {
            const el = composerInputRef.current;
            if (!el) return;
            el.focus();
            const pos = el.value.length;
            el.setSelectionRange(pos, pos);
          });
        }, 20);
      } else if (k === "d") {
        e.preventDefault();
        useInboxStore.getState().setShowRightDrawer((p) => !p);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [composerInputRef, setComposerMode, setReplyText, setTemplateDialogOpen]);

  async function markPendingCallbackDone() {
    if (!pendingCallback) return;
    const targetId = pendingCallback.id;
    const prevSnapshot = callbackReqs;
    setCallbackReqs((prev) => prev.filter((r) => String(r.id) !== targetId));
    try {
      const res = await fetch("/api/callback-requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: targetId, status: "DONE" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setCallbackReqs(prevSnapshot);
        showToast(data?.error || "Could not update callback status.");
        return;
      }
      showToast("Marked as called.");
    } catch {
      setCallbackReqs(prevSnapshot);
      showToast("Network error updating callback status.");
    }
  }

  async function markTaskDone(taskId: string) {
    const prevSnapshot = pendingTasksList;
    setPendingTasksList((prev) => prev.filter((t) => t.id !== taskId));
    try {
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: taskId, status: "DONE" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPendingTasksList(prevSnapshot);
        showToast(data?.error || "Could not update task status.");
        return;
      }
      showToast("Task marked done.");
    } catch {
      setPendingTasksList(prevSnapshot);
      showToast("Network error updating task status.");
    }
  }

  async function snoozeTask(taskId: string, snoozeMinutes: number) {
    const res = await fetch("/api/tasks", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: taskId, snoozeMinutes }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok && data.task) {
      setPendingTasksList((prev) =>
        prev.map((t) => (t.id === taskId ? data.task : t))
      );
      showToast(
        data.task.dueLabel
          ? `Task moved to ${data.task.dueLabel}`
          : "Task reminder snoozed."
      );
    }
  }

  async function sendScheduledTaskNow(taskId: string) {
    const res = await fetch("/api/tasks", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: taskId, action: "send_now" }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) {
      setPendingTasksList((prev) => prev.filter((t) => t.id !== taskId));
      showToast(data?.summary || "Scheduled task executed.");
      if (selectedIdRef.current) {
        void queryClient.invalidateQueries({
          queryKey: inboxKeys.detail(selectedIdRef.current),
        });
      }
      return;
    }
    showToast(data?.error || "Could not execute scheduled task right now.");
  }

  async function cancelScheduledTask(taskId: string) {
    const prevSnapshot = pendingTasksList;
    setPendingTasksList((prev) => prev.filter((t) => t.id !== taskId));
    try {
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: taskId, status: "CANCELLED" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPendingTasksList(prevSnapshot);
        showToast(data?.error || "Could not cancel scheduled message.");
        return;
      }
      showToast("Scheduled message cancelled.");
    } catch {
      setPendingTasksList(prevSnapshot);
      showToast("Network error cancelling scheduled message.");
    }
  }

  async function scheduleReplyMessage(params: {
    messageText?: string;
    scheduledAttachment?: StaffTaskScheduledAttachment | null;
    dueAt?: string | null;
    dueText?: string | null;
  }): Promise<boolean> {
    if (!selectedId || !detail?.conversation) return false;
    const conv = detail.conversation;
    const attachmentName =
      params.scheduledAttachment?.title ||
      params.scheduledAttachment?.fileName ||
      "";
    const taskTitle = attachmentName
      ? `Share ${attachmentName} with ${conv.customerName || "customer"}`
      : `Follow up with ${conv.customerName || "customer"}`;
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversationId: conv.id,
        customerName: conv.customerName,
        customerPhone: conv.customerPhone,
        title: taskTitle,
        description: attachmentName
          ? "Scheduled file share from inbox composer."
          : "Scheduled message from inbox composer.",
        taskType: "FOLLOW_UP",
        priority: "NORMAL",
        dueAt: params.dueAt || null,
        dueText: params.dueText || null,
        assignedStaffId:
          conv.assignedStaffId && conv.assignedStaffId !== "ACRIO"
            ? conv.assignedStaffId
            : initialData.currentUserId,
        assignedStaffName:
          conv.assignedStaffId && conv.assignedStaffId !== "ACRIO"
            ? conv.assignedStaffName || initialData.currentUserName
            : initialData.currentUserName,
        scheduledMessageText: params.messageText || "",
        scheduledAttachment: params.scheduledAttachment || null,
        autoSendToClient: true,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok && data.task) {
      setPendingTasksList((prev) => [data.task, ...prev]);
      showToast(
        data.task.dueLabel
          ? `Scheduled for ${data.task.dueLabel}`
          : "Scheduled successfully."
      );
      return true;
    }
    showToast(data?.error || "Could not schedule.");
    return false;
  }

  const appendOptimisticMessage = useCallback(
    (convId: string, msg: ChatMessage, threadPreviewText?: string) => {
      appendOptimisticMessageToCache(queryClient, {
        convId,
        msg,
        currentUserId: initialData.currentUserId,
        currentUserName: initialData.currentUserName,
        threadPreviewText,
      });
    },
    [initialData.currentUserId, initialData.currentUserName, queryClient]
  );

  const patchOptimisticMessage = useCallback(
    (
      convId: string,
      tempId: string,
      patch: {
        id?: string;
        deliveryStatus?: string;
        waMessageId?: string | null;
        metadata?: Record<string, unknown> | null;
        body?: string;
      }
    ) => {
      patchOptimisticMessageInCache(
        queryClient,
        convId,
        tempId,
        patch,
        recentLocalMsgIdsRef.current
      );
    },
    [queryClient]
  );

  const removeOptimisticMessage = useCallback(
    (convId: string, tempId: string) => {
      queryClient.setQueryData<ConversationDetailBundle>(
        inboxKeys.detail(convId),
        (cur) => {
          if (!cur) return cur;
          return {
            ...cur,
            messages: cur.messages.filter((m) => m.id !== tempId),
          };
        }
      );
    },
    [queryClient]
  );

  useEffect(() => {
    if (threadsQuery.dataUpdatedAt) {
      setNowMs(Date.now() + serverOffsetMsRef.current);
    }
  }, [threadsQuery.dataUpdatedAt]);

  useEffect(() => {
    if (!detail) return;
    if (lastSyncedProfileConvIdRef.current !== detail.conversation.id) {
      lastSyncedProfileConvIdRef.current = detail.conversation.id;
      syncProfileFields(detail);
    }
  }, [detail, syncProfileFields]);

  const hydratingDrawerForRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      !selectedId ||
      selectedId === MY_LEADS_THREAD_ID ||
      !shouldIncludeDrawer ||
      !detail ||
      detail.drawerHydrated !== false
    ) {
      return;
    }
    if (
      hydratingDrawerForRef.current === selectedId ||
      queryClient.isFetching({ queryKey: inboxKeys.detail(selectedId) }) > 0
    ) {
      return;
    }
    hydratingDrawerForRef.current = selectedId;
    let cancelled = false;
    void fetchConversationDrawer(selectedId)
      .then((drawer) => {
        if (cancelled) return;
        queryClient.setQueryData<ConversationDetailBundle>(
          inboxKeys.detail(selectedId),
          (prev) => (prev ? { ...prev, ...drawer, drawerHydrated: true } : prev)
        );
      })
      .catch(() => {})
      .finally(() => {
        if (hydratingDrawerForRef.current === selectedId) {
          hydratingDrawerForRef.current = null;
        }
      });
    return () => {
      cancelled = true;
    };
  }, [detail, queryClient, selectedId, shouldIncludeDrawer]);

  const refreshThreadsSilently = useCallback(
    async (_manual = false) => {
      await queryClient.refetchQueries({ queryKey: inboxKeys.threads });
    },
    [queryClient]
  );

  const scheduleThreadsRefresh = useCallback(
    (delayMs = 220) => {
      if (threadRefreshTimerRef.current) {
        clearTimeout(threadRefreshTimerRef.current);
      }
      threadRefreshTimerRef.current = setTimeout(() => {
        threadRefreshTimerRef.current = null;
        void queryClient.invalidateQueries({ queryKey: inboxKeys.threads });
      }, delayMs);
    },
    [queryClient]
  );

  const fetchAndCacheDetail = useCallback(
    async (convId: string, updateProfileInputs = false) => {
      if (!convId || convId === MY_LEADS_THREAD_ID) return;
      try {
        const bundle = await queryClient.fetchQuery<ConversationDetailBundle>({
          queryKey: inboxKeys.detail(convId),
          staleTime: 0,
          queryFn: async () => {
            const data = await fetchConversationDetail(convId);
            if (Array.isArray(data.teams) && data.teams.length > 0) {
              setTeams((prev) =>
                prev.length > 0 ? prev : (data.teams as TeamOption[])
              );
            }
            const merged = mergeServerDetailWithCached(
              queryClient,
              convId,
              data
            );
            if (selectedIdRef.current === convId) {
              queryClient.setQueryData<ConversationSummary[]>(
                inboxKeys.threads,
                (prev) =>
                  prev
                    ? prev.map((t) =>
                        t.id === convId ? { ...t, unreadCount: 0 } : t
                      )
                    : prev
              );
            }
            return merged;
          },
        });
        if (
          selectedIdRef.current === convId &&
          (updateProfileInputs ||
            lastSyncedProfileConvIdRef.current !== convId)
        ) {
          lastSyncedProfileConvIdRef.current = convId;
          syncProfileFields(bundle);
        }
      } catch {
        // Error state surfaced cleanly via detailQuery
      }
    },
    [queryClient, setTeams, syncProfileFields]
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const chatParam = new URLSearchParams(window.location.search).get("chat");
    const wasBypassedByServer =
      Boolean(initialData.requestedChatId) && !initialData.initialSelectedId;
    if (chatParam && !wasBypassedByServer) {
      if (chatParam !== selectedIdRef.current) {
        useInboxStore.getState().selectConversation(chatParam);
        selectedIdRef.current = chatParam;
        lastSyncedProfileConvIdRef.current = null;
        if (chatParam !== MY_LEADS_THREAD_ID) {
          void fetchAndCacheDetail(chatParam, true);
        }
      }
      setMobilePane("CHAT");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const prefetchDetail = useCallback(
    (convId: string) => {
      if (
        !convId ||
        convId === MY_LEADS_THREAD_ID ||
        convId === selectedIdRef.current
      ) {
        return;
      }
      void prefetchConversationDetail(queryClient, convId);
    },
    [queryClient]
  );

  const prefetchedTopIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (threads.length === 0) return;
    const candidates = threads
      .filter(
        (t) =>
          !t.isInternalTeamChat &&
          t.id !== selectedIdRef.current &&
          !prefetchedTopIdsRef.current.has(t.id) &&
          !queryClient.getQueryData(inboxKeys.detail(t.id))
      )
      .slice(0, 6);
    if (candidates.length === 0) return;

    let cancelled = false;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    candidates.forEach((t, idx) => {
      const timer = setTimeout(() => {
        if (cancelled || t.id === selectedIdRef.current) return;
        prefetchedTopIdsRef.current.add(t.id);
        prefetchDetail(t.id);
      }, 350 * (idx + 1));
      timers.push(timer);
    });
    return () => {
      cancelled = true;
      for (const t of timers) clearTimeout(t);
    };
  }, [prefetchDetail, queryClient, threads]);

  const handleLoadOlderMessages = useCallback(async () => {
    const convId = selectedIdRef.current;
    const cursor = detail?.oldestMessageCursor;
    if (!convId || convId === MY_LEADS_THREAD_ID || !cursor || loadingOlderMessages) return;
    setLoadingOlderMessages(true);
    try {
      await loadOlderMessagesIntoCache(queryClient, convId, cursor);
    } catch {
      showToast("Could not load older messages right now.");
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [
    detail?.oldestMessageCursor,
    loadingOlderMessages,
    queryClient,
    showToast,
  ]);

  useEffect(() => {
    const detach = attachInboxRealtimeQuerySync({
      queryClient,
      currentUserId: initialData.currentUserId,
      getSelectedId: () => selectedIdRef.current,
      recentLocalMsgIds: recentLocalMsgIdsRef.current,
    });
    return () => {
      detach();
      if (threadRefreshTimerRef.current) {
        clearTimeout(threadRefreshTimerRef.current);
      }
    };
  }, [initialData.currentUserId, queryClient]);

  const customerThreads = useMemo(
    () => threads.filter((t) => !t.isInternalTeamChat),
    [threads]
  );

  const staffAdminThreads = useMemo(
    () => threads.filter((t) => Boolean(t.isInternalTeamChat)),
    [threads]
  );

  const customerUnreadCount = useMemo(
    () => customerThreads.filter((t) => t.unreadCount > 0).length,
    [customerThreads]
  );

  const staffAdminUnreadCount = useMemo(
    () => staffAdminThreads.filter((t) => t.unreadCount > 0).length,
    [staffAdminThreads]
  );

  const activeAudienceThreads = useMemo(
    () => (audienceTab === "STAFF_ADMIN" ? staffAdminThreads : customerThreads),
    [audienceTab, customerThreads, staffAdminThreads]
  );

  const waitingThreadsCount = useMemo(
    () =>
      activeAudienceThreads.filter(
        (t) => t.status !== "RESOLVED" && Boolean(t.waitingSince)
      ).length,
    [activeAudienceThreads]
  );

  const acrioThreadsCount = useMemo(
    () =>
      activeAudienceThreads.filter(
        (t) => t.status !== "RESOLVED" && t.assignedStaffId === "ACRIO"
      ).length,
    [activeAudienceThreads]
  );

  const leadAssignedThreadsCount = useMemo(
    () =>
      activeAudienceThreads.filter(
        (t) =>
          t.status !== "RESOLVED" &&
          Boolean(t.assignedStaffId) &&
          t.assignedStaffId !== "ACRIO"
      ).length,
    [activeAudienceThreads]
  );

  const filteredThreads = useMemo(() => {
    const matched = activeAudienceThreads.filter((t) => {
      if (!matchesInboxQuickFilter(t, quickFilter, initialData.currentUserId)) {
        return false;
      }

      if (teamFilter !== "ALL" && t.assignedTeamId !== teamFilter) {
        return false;
      }

      if (staffFilter !== "ALL") {
        const matchesStaff =
          t.assignedStaffId === staffFilter ||
          Boolean(t.collaborators?.some((c) => c.staffId === staffFilter));
        if (!matchesStaff) return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay =
          `${t.customerName} ${t.customerPhone} ${t.lastMessagePreview} ${t.smartCategory} ${t.internalTeamRole || ""} ${t.assignedTeamName || ""} ${t.assignedStaffName || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return sortConversationsByPinnedAndDate(matched);
  }, [
    activeAudienceThreads,
    quickFilter,
    teamFilter,
    staffFilter,
    searchQuery,
    initialData.currentUserId,
  ]);

  return {
    queryClient,
    threads,
    audienceTab,
    customerThreadsCount: customerThreads.length,
    customerUnreadCount,
    staffAdminCount: staffAdminThreads.length,
    staffAdminUnreadCount,
    refreshingThreads,
    threadsError,
    detail,
    syncingThread,
    detailError,
    loadingOlderMessages,
    nowMs,
    callbackConvIds,
    taskConvIds,
    activeConvTasks,
    unreadMentionConvIds,
    pendingCallback,
    markPendingCallbackDone,
    markTaskDone,
    snoozeTask,
    sendScheduledTaskNow,
    cancelScheduledTask,
    scheduleReplyMessage,
    waitingThreadsCount,
    acrioThreadsCount,
    leadAssignedThreadsCount,
    myLeads,
    myLeadsLoading,
    myLeadsError,
    myLeadsCount: myLeadsQuery.data?.summary.total ?? myLeads.length,
    myLeadsPendingCount: myLeadsQuery.data?.summary.pendingCount ?? 0,
    myLeadsScopeAll,
    setMyLeadsScopeAll,
    refreshMyLeads: () =>
      void queryClient.refetchQueries({ queryKey: ["inbox", "my-leads"] }),
    filteredThreads,
    selectedIdRef,
    optimisticSeqRef,
    lastSyncedProfileConvIdRef,
    appendOptimisticMessage,
    patchOptimisticMessage,
    removeOptimisticMessage,
    refreshThreadsSilently,
    scheduleThreadsRefresh,
    fetchAndCacheDetail,
    prefetchDetail,
    handleLoadOlderMessages,
  };
}
