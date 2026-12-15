"use client";

import type { QueryClient } from "@tanstack/react-query";
import type {
  ChatMessage,
  ConversationDetailBundle,
  ConversationSummary,
} from "@/lib/inbox-server-data";
import { parseRealtimeEventPayload, subscribeRealtimeEvent } from "@/lib/realtime-client";

export const inboxKeys = {
  all: ["inbox"] as const,
  threads: ["inbox", "threads"] as const,
  detail: (conversationId: string | null | undefined) =>
    ["inbox", "detail", conversationId || ""] as const,
  callbacks: ["inbox", "signals", "callbacks"] as const,
  notifications: ["inbox", "signals", "notifications"] as const,
};

export async function fetchInboxThreads(): Promise<ConversationSummary[]> {
  const res = await fetch("/api/conversations", { cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok || !Array.isArray(data.conversations)) {
    throw new Error(data?.error || "Could not refresh chats list.");
  }
  return data.conversations as ConversationSummary[];
}

export async function fetchConversationDetail(
  conversationId: string,
  opts?: { prefetch?: boolean; includeDrawer?: boolean; preserveUnread?: boolean }
): Promise<ConversationDetailBundle & { teams?: unknown[] }> {
  if (!conversationId || conversationId === "__MY_LEADS__") {
    throw new Error("Virtual thread does not have a server conversation record.");
  }
  const params = new URLSearchParams();
  if (opts?.prefetch) params.set("prefetch", "1");
  if (opts?.includeDrawer === false) params.set("includeDrawer", "0");
  if (opts?.preserveUnread) params.set("preserveUnread", "1");
  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await fetch(`/api/conversations/${conversationId}${qs}`, {
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok || !data?.conversation) {
    throw new Error(data?.error || "Could not load conversation.");
  }
  return {
    conversation: data.conversation,
    messages: (data.messages || []) as ChatMessage[],
    hasOlderMessages: Boolean(data.hasOlderMessages),
    oldestMessageCursor: data.oldestMessageCursor
      ? String(data.oldestMessageCursor)
      : (data.messages?.[0]?.createdAt ? String(data.messages[0].createdAt) : null),
    assignments: data.assignments || [],
    customer: data.customer || null,
    orders: data.orders || [],
    orderTrackings: data.orderTrackings || [],
    relations: data.relations || [],
    websiteEnquiries: data.websiteEnquiries || [],
    acrio: data.acrio || null,
    customLinks: data.customLinks || [],
    sharedMediaVault: data.sharedMediaVault || [],
    verifiedLocation: data.verifiedLocation,
    drawerHydrated: data.drawerHydrated !== false,
    teams: Array.isArray(data.teams) ? data.teams : undefined,
  };
}

export async function fetchConversationDrawer(conversationId: string): Promise<
  Pick<
    ConversationDetailBundle,
    | "customer"
    | "orders"
    | "orderTrackings"
    | "relations"
    | "websiteEnquiries"
    | "customLinks"
    | "sharedMediaVault"
    | "verifiedLocation"
    | "drawerHydrated"
  >
> {
  if (!conversationId || conversationId === "__MY_LEADS__") {
    throw new Error("Virtual thread does not have a drawer record.");
  }
  const res = await fetch(`/api/conversations/${conversationId}?mode=drawer`, {
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || "Could not load customer details.");
  }
  return {
    customer: data.customer || null,
    orders: data.orders || [],
    orderTrackings: data.orderTrackings || [],
    relations: data.relations || [],
    websiteEnquiries: data.websiteEnquiries || [],
    customLinks: data.customLinks || [],
    sharedMediaVault: data.sharedMediaVault || [],
    verifiedLocation: data.verifiedLocation,
    drawerHydrated: true,
  };
}

/**
 * Merges server-fetched conversation detail with any locally loaded older pages
 * or still-in-flight optimistic bubbles stored inside TanStack Query cache.
 */
export function mergeServerDetailWithCached(
  queryClient: QueryClient,
  convId: string,
  serverBundle: ConversationDetailBundle
): ConversationDetailBundle {
  const prev = queryClient.getQueryData<ConversationDetailBundle>(inboxKeys.detail(convId));
  if (!prev) return serverBundle;

  const serverIds = new Set(serverBundle.messages.map((m) => m.id));
  const serverWaIds = new Set(
    serverBundle.messages.map((m) => m.waMessageId).filter(Boolean)
  );
  const serverOldest = serverBundle.messages[0]?.createdAt || "";

  // Retain older paginated messages loaded earlier above the latest 250-message server window
  const olderPreloaded = serverOldest
    ? prev.messages.filter(
        (m) =>
          !m.id.startsWith("optimistic_") &&
          !serverIds.has(m.id) &&
          m.createdAt < serverOldest
      )
    : [];

  // Retain optimistic messages currently in flight unless already materialized by server
  const pendingOptimistic = prev.messages.filter((m) => {
    if (!m.id.startsWith("optimistic_")) return false;
    if (serverIds.has(m.id)) return false;
    if (m.waMessageId && serverWaIds.has(m.waMessageId)) return false;
    const optBody = (m.body || "").trim();
    const optTs = new Date(m.createdAt).getTime();
    if (m.direction === "OUTBOUND" && optBody && !Number.isNaN(optTs)) {
      const matchedInServer = serverBundle.messages.some((sm) => {
        if (sm.direction !== "OUTBOUND") return false;
        if ((sm.body || "").trim() !== optBody) return false;
        const smTs = new Date(sm.createdAt).getTime();
        return !Number.isNaN(smTs) && Math.abs(smTs - optTs) <= 20_000;
      });
      if (matchedInServer) return false;
    }
    return true;
  });

  const mergedMessages = [
    ...olderPreloaded,
    ...serverBundle.messages,
    ...pendingOptimistic,
  ];

  const hasOlder =
    olderPreloaded.length > 0 ? prev.hasOlderMessages : serverBundle.hasOlderMessages;
  const cursor = mergedMessages[0]?.createdAt || serverBundle.oldestMessageCursor || null;

  const keepExistingDrawer =
    serverBundle.drawerHydrated === false && prev.drawerHydrated !== false;

  return {
    ...serverBundle,
    ...(keepExistingDrawer
      ? {
          customer: prev.customer,
          orders: prev.orders,
          orderTrackings: prev.orderTrackings,
          relations: prev.relations,
          websiteEnquiries: prev.websiteEnquiries,
          customLinks: prev.customLinks,
          sharedMediaVault: prev.sharedMediaVault,
          verifiedLocation: prev.verifiedLocation,
          drawerHydrated: true,
        }
      : {}),
    messages: mergedMessages,
    hasOlderMessages: hasOlder,
    oldestMessageCursor: cursor,
  };
}

export async function prefetchConversationDetail(
  queryClient: QueryClient,
  convId: string
): Promise<void> {
  if (!convId || convId === "__MY_LEADS__") return;
  await queryClient.prefetchQuery({
    queryKey: inboxKeys.detail(convId),
    queryFn: async () => {
      const bundle = await fetchConversationDetail(convId, {
        prefetch: true,
        includeDrawer: false,
      });
      return mergeServerDetailWithCached(queryClient, convId, bundle);
    },
    staleTime: 20_000,
  });
}

export async function loadOlderMessagesIntoCache(
  queryClient: QueryClient,
  convId: string,
  beforeCursor: string
): Promise<{ added: number; hasOlderMessages: boolean }> {
  const res = await fetch(
    `/api/conversations/${convId}?mode=older&before=${encodeURIComponent(beforeCursor)}`,
    { cache: "no-store" }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok || !Array.isArray(data.messages)) {
    throw new Error(data?.error || "Could not load older messages.");
  }
  const olderMsgs = data.messages as ChatMessage[];
  let added = 0;

  queryClient.setQueryData<ConversationDetailBundle>(
    inboxKeys.detail(convId),
    (prev) => {
      if (!prev) return prev;
      const existingIds = new Set(prev.messages.map((m) => m.id));
      const uniqueOlder = olderMsgs.filter((m) => !existingIds.has(m.id));
      added = uniqueOlder.length;
      const combined = [...uniqueOlder, ...prev.messages];
      return {
        ...prev,
        messages: combined,
        hasOlderMessages: Boolean(data.hasOlderMessages),
        oldestMessageCursor:
          data.oldestMessageCursor || combined[0]?.createdAt || null,
      };
    }
  );

  return { added, hasOlderMessages: Boolean(data.hasOlderMessages) };
}

export function appendOptimisticMessageToCache(
  queryClient: QueryClient,
  params: {
    convId: string;
    msg: ChatMessage;
    currentUserId: string;
    currentUserName: string;
    threadPreviewText?: string;
  }
) {
  const { convId, msg, currentUserId, currentUserName, threadPreviewText } = params;
  const isNote = msg.messageType === "INTERNAL_NOTE";

  queryClient.setQueryData<ConversationDetailBundle>(
    inboxKeys.detail(convId),
    (base) => {
      if (!base) return base;
      return {
        ...base,
        conversation: isNote
          ? base.conversation
          : {
              ...base.conversation,
              status: "ASSIGNED",
              assignedStaffId:
                base.conversation.assignedStaffId === "ACRIO" ||
                !base.conversation.assignedStaffId
                  ? currentUserId
                  : base.conversation.assignedStaffId,
              assignedStaffName:
                base.conversation.assignedStaffId === "ACRIO" ||
                !base.conversation.assignedStaffId
                  ? currentUserName
                  : base.conversation.assignedStaffName,
              assignedTeamId: base.conversation.assignedTeamId || "team_sales",
              assignedTeamName:
                base.conversation.assignedTeamName &&
                base.conversation.assignedTeamName !== "ACRIO Assistant" &&
                base.conversation.assignedTeamName !== "System (ACRIO)"
                  ? base.conversation.assignedTeamName
                  : "Sales Team",
              waitingSince: null,
            },
        messages: [...base.messages, msg],
      };
    }
  );

  if (msg.direction === "OUTBOUND") {
    const preview = (threadPreviewText ?? msg.body)
      .replace(/\s*\n+\s*/g, " ")
      .slice(0, 140);
    queryClient.setQueryData<ConversationSummary[]>(
      inboxKeys.threads,
      (prev) =>
        prev
          ? prev.map((t) =>
              t.id === convId
                ? {
                    ...t,
                    lastMessagePreview: preview,
                    lastMessageAt: msg.createdAt,
                    lastMessageDirection: "OUTBOUND",
                    lastMessageStatus: msg.deliveryStatus,
                    waitingSince: null,
                    unreadCount: 0,
                  }
                : t
            )
          : prev
    );
  }
}

export function patchOptimisticMessageInCache(
  queryClient: QueryClient,
  convId: string,
  tempId: string,
  patch: {
    id?: string;
    deliveryStatus?: string;
    waMessageId?: string | null;
    metadata?: Record<string, unknown> | null;
    body?: string;
  },
  recentLocalMsgIds?: Map<string, number>
) {
  if (patch.id && !patch.id.startsWith("optimistic_") && recentLocalMsgIds) {
    recentLocalMsgIds.set(patch.id, Date.now());
  }

  queryClient.setQueryData<ConversationDetailBundle>(
    inboxKeys.detail(convId),
    (cur) => {
      if (!cur) return cur;
      const alreadyHasReal = Boolean(
        patch.id &&
          patch.id !== tempId &&
          cur.messages.some((m) => m.id === patch.id)
      );
      const updated = alreadyHasReal
        ? cur.messages
            .filter((m) => m.id !== tempId)
            .map((m) =>
              m.id === patch.id
                ? {
                    ...m,
                    ...(patch.deliveryStatus
                      ? { deliveryStatus: patch.deliveryStatus }
                      : {}),
                    ...(patch.waMessageId !== undefined
                      ? { waMessageId: patch.waMessageId }
                      : {}),
                    ...(patch.metadata !== undefined
                      ? { metadata: patch.metadata }
                      : {}),
                    ...(patch.body !== undefined ? { body: patch.body } : {}),
                  }
                : m
            )
        : cur.messages.map((m) =>
            m.id === tempId
              ? {
                  ...m,
                  ...(patch.id ? { id: patch.id } : {}),
                  ...(patch.deliveryStatus
                    ? { deliveryStatus: patch.deliveryStatus }
                    : {}),
                  ...(patch.waMessageId !== undefined
                    ? { waMessageId: patch.waMessageId }
                    : {}),
                  ...(patch.metadata !== undefined
                    ? { metadata: patch.metadata }
                    : {}),
                  ...(patch.body !== undefined ? { body: patch.body } : {}),
                }
              : m
          );
      const seenIds = new Set<string>();
      const nextMessages = updated.filter((m) => {
        if (seenIds.has(m.id)) return false;
        seenIds.add(m.id);
        return true;
      });
      return {
        ...cur,
        messages: nextMessages,
      };
    }
  );

  if (patch.deliveryStatus) {
    queryClient.setQueryData<ConversationSummary[]>(
      inboxKeys.threads,
      (prev) =>
        prev
          ? prev.map((t) =>
              t.id === convId
                ? {
                    ...t,
                    lastMessageDirection: "OUTBOUND",
                    lastMessageStatus: patch.deliveryStatus!,
                  }
                : t
            )
          : prev
    );
  }
}

export function attachInboxRealtimeQuerySync(params: {
  queryClient: QueryClient;
  currentUserId: string;
  getSelectedId: () => string | null;
  recentLocalMsgIds: Map<string, number>;
}): () => void {
  const { queryClient, currentUserId, getSelectedId, recentLocalMsgIds } = params;
  let threadsTimer: ReturnType<typeof setTimeout> | null = null;
  const detailTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let hasConnectedOnce = false;

  const scheduleThreadsInvalidate = () => {
    if (threadsTimer) clearTimeout(threadsTimer);
    threadsTimer = setTimeout(() => {
      threadsTimer = null;
      void queryClient.invalidateQueries({ queryKey: inboxKeys.threads });
    }, 220);
  };

  const scheduleDetailRefetch = (convId: string, isActive: boolean) => {
    if (!convId || convId === "__MY_LEADS__") return;
    const existing = detailTimers.get(convId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      detailTimers.delete(convId);
      if (isActive || getSelectedId() === convId) {
        void queryClient.refetchQueries(
          { queryKey: inboxKeys.detail(convId), exact: true },
          { cancelRefetch: true }
        );
      } else {
        void queryClient.invalidateQueries({
          queryKey: inboxKeys.detail(convId),
          exact: true,
        });
      }
    }, 120);
    detailTimers.set(convId, timer);
  };

  const patchUpdatedNotesInCache = (
    targetConvId: string,
    rawUpdatedNotes: unknown
  ) => {
    if (!Array.isArray(rawUpdatedNotes) || rawUpdatedNotes.length === 0) return;
    const patchMap = new Map<
      string,
      { metadata: Record<string, unknown>; body?: string }
    >();
    for (const item of rawUpdatedNotes) {
      if (!item || typeof item !== "object") continue;
      const obj = item as {
        id?: unknown;
        metadata?: unknown;
        body?: unknown;
      };
      const noteId = obj.id ? String(obj.id) : "";
      if (!noteId || !obj.metadata || typeof obj.metadata !== "object") continue;
      patchMap.set(noteId, {
        metadata: obj.metadata as Record<string, unknown>,
        ...(typeof obj.body === "string" ? { body: obj.body } : {}),
      });
    }
    if (patchMap.size === 0) return;

    queryClient.setQueryData<ConversationDetailBundle>(
      inboxKeys.detail(targetConvId),
      (cached) => {
        if (!cached) return cached;
        let changed = false;
        const patchedMsgs = cached.messages.map((m) => {
          const patch = patchMap.get(m.id);
          if (!patch) return m;
          changed = true;
          return {
            ...m,
            metadata: patch.metadata,
            ...(patch.body !== undefined ? { body: patch.body } : {}),
          };
        });
        return changed ? { ...cached, messages: patchedMsgs } : cached;
      }
    );
  };

  const handleRealtimeRefresh = (ev: MessageEvent) => {
    const payload = parseRealtimeEventPayload(ev);
    const targetConvId = payload.conversationId ? String(payload.conversationId) : null;
    const incomingMsgId = payload.messageId ? String(payload.messageId) : null;
    const hasUpdatedNotes =
      Array.isArray(payload.updatedNotes) && payload.updatedNotes.length > 0;

    if (
      targetConvId &&
      typeof payload.unreadCount === "number" &&
      !incomingMsgId &&
      !hasUpdatedNotes
    ) {
      const actorId = payload.actorUserId ? String(payload.actorUserId) : "";
      if (actorId && currentUserId && actorId !== currentUserId) {
        return;
      }
      const nextUnread = Math.max(0, Number(payload.unreadCount));
      queryClient.setQueryData<ConversationSummary[]>(
        inboxKeys.threads,
        (prev) =>
          prev
            ? prev.map((t) =>
                t.id === targetConvId ? { ...t, unreadCount: nextUnread } : t
              )
            : prev
      );
      return;
    }

    if (
      targetConvId &&
      "pinnedAt" in payload &&
      !incomingMsgId &&
      !hasUpdatedNotes
    ) {
      const actorId = payload.actorUserId ? String(payload.actorUserId) : "";
      if (actorId && currentUserId && actorId !== currentUserId) {
        return;
      }
      const nextPinnedAt = payload.pinnedAt ? String(payload.pinnedAt) : null;
      queryClient.setQueryData<ConversationSummary[]>(
        inboxKeys.threads,
        (prev) =>
          prev
            ? prev.map((t) =>
                t.id === targetConvId ? { ...t, pinnedAt: nextPinnedAt } : t
              )
            : prev
      );
      queryClient.setQueryData<ConversationDetailBundle>(
        inboxKeys.detail(targetConvId),
        (prev) =>
          prev
            ? {
                ...prev,
                conversation: { ...prev.conversation, pinnedAt: nextPinnedAt },
              }
            : prev
      );
      return;
    }

    if (targetConvId && hasUpdatedNotes) {
      patchUpdatedNotesInCache(targetConvId, payload.updatedNotes);
    }

    scheduleThreadsInvalidate();

    const activeId = getSelectedId();
    if (activeId && (!targetConvId || targetConvId === activeId)) {
      if (incomingMsgId && !hasUpdatedNotes) {
        const seenAt = recentLocalMsgIds.get(incomingMsgId);
        if (seenAt && Date.now() - seenAt < 4000) {
          return;
        }
      }
      scheduleDetailRefetch(activeId, true);
    } else if (
      targetConvId &&
      queryClient.getQueryData(inboxKeys.detail(targetConvId))
    ) {
      scheduleDetailRefetch(targetConvId, false);
    }
  };

  let lastReconnectResyncAt = 0;
  const handleReconnectResync = () => {
    const now = Date.now();
    if (now - lastReconnectResyncAt < 2_000) return;
    lastReconnectResyncAt = now;
    scheduleThreadsInvalidate();
    const activeId = getSelectedId();
    if (activeId && activeId !== "__MY_LEADS__") {
      scheduleDetailRefetch(activeId, true);
    }
  };

  const handleSseConnected = () => {
    if (!hasConnectedOnce) {
      hasConnectedOnce = true;
      return;
    }
    handleReconnectResync();
  };

  const handleStatusEvent = (ev: MessageEvent) => {
    const payload = parseRealtimeEventPayload(ev);
    const targetConvId = payload.conversationId ? String(payload.conversationId) : null;
    const nextStatus = payload.status ? String(payload.status) : null;
    const targetMsgId = payload.messageId ? String(payload.messageId) : null;
    const targetWaMsgId = payload.waMessageId ? String(payload.waMessageId) : null;
    const markAllRead = Boolean(payload.markAllOutboundRead);
    const errCode = payload.errorCode ? String(payload.errorCode) : null;
    const errMessage = payload.errorMessage ? String(payload.errorMessage) : null;
    const errDetails = payload.errorDetails ? String(payload.errorDetails) : null;
    const voiceTranscript =
      payload.voiceTranscript && typeof payload.voiceTranscript === "object"
        ? payload.voiceTranscript
        : null;

    if (!targetConvId || (!nextStatus && !voiceTranscript)) return;

    let cachedHit = false;
    queryClient.setQueryData<ConversationDetailBundle>(
      inboxKeys.detail(targetConvId),
      (cached) => {
        if (!cached) return cached;
        cachedHit = true;
        let changed = false;
        const patched = cached.messages.map((m) => {
          if (
            voiceTranscript &&
            ((targetMsgId && m.id === targetMsgId) ||
              (targetWaMsgId && m.waMessageId === targetWaMsgId))
          ) {
            changed = true;
            return {
              ...m,
              metadata: {
                ...(m.metadata || {}),
                voiceTranscript,
              },
            };
          }
          if (!nextStatus || m.direction !== "OUTBOUND") return m;
          if (
            markAllRead &&
            (m.deliveryStatus === "SENDING" ||
              m.deliveryStatus === "SENT" ||
              m.deliveryStatus === "DELIVERED")
          ) {
            changed = true;
            return { ...m, deliveryStatus: "READ" };
          }
          if (
            (targetMsgId && m.id === targetMsgId) ||
            (targetWaMsgId && m.waMessageId === targetWaMsgId)
          ) {
            changed = true;
            const nextMeta =
              nextStatus === "FAILED" && (errCode || errMessage || errDetails)
                ? {
                    ...(m.metadata || {}),
                    ...(errCode ? { errorCode: errCode } : {}),
                    ...(errMessage ? { errorMessage: errMessage } : {}),
                    ...(errDetails ? { errorDetails: errDetails } : {}),
                  }
                : m.metadata;
            return { ...m, deliveryStatus: nextStatus, metadata: nextMeta };
          }
          return m;
        });
        return changed ? { ...cached, messages: patched } : cached;
      }
    );

    if (nextStatus) {
      queryClient.setQueryData<ConversationSummary[]>(
        inboxKeys.threads,
        (prev) =>
          prev
            ? prev.map((t) =>
                t.id === targetConvId && t.lastMessageDirection === "OUTBOUND"
                  ? { ...t, lastMessageStatus: nextStatus }
                  : t
              )
            : prev
      );
    }

    if (!cachedHit && getSelectedId() === targetConvId) {
      void queryClient.invalidateQueries({ queryKey: inboxKeys.detail(targetConvId) });
    }
  };

  const unsubs = [
    subscribeRealtimeEvent("connected", handleSseConnected),
    subscribeRealtimeEvent("realtime:resync", handleReconnectResync),
    subscribeRealtimeEvent("message:new", handleRealtimeRefresh),
    subscribeRealtimeEvent("note:new", handleRealtimeRefresh),
    subscribeRealtimeEvent("message:status", handleStatusEvent),
    subscribeRealtimeEvent("conversation:resolved", handleRealtimeRefresh),
    subscribeRealtimeEvent("conversation:assigned", handleRealtimeRefresh),
    subscribeRealtimeEvent("conversation:escalated", handleRealtimeRefresh),
    subscribeRealtimeEvent("conversation:updated", handleRealtimeRefresh),
    subscribeRealtimeEvent("task:updated", handleRealtimeRefresh),
  ];

  return () => {
    unsubs.forEach((fn) => fn());
    if (threadsTimer) clearTimeout(threadsTimer);
    for (const t of detailTimers.values()) {
      clearTimeout(t);
    }
    detailTimers.clear();
  };
}
