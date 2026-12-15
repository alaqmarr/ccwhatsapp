"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseLocalIstToUtcIso, formatShortLinkUrl } from "@cc/ui";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";
import {
  DEFAULT_QUEUE_SAFETY_SETTINGS,
  type BroadcastItem,
  type BroadcastLaunchInput,
  type MarketingInitialPayload,
  type QueueSafetySettings,
  type RecipientQueueRow,
} from "@/app/dashboard/marketing/types";

async function fetchMarketingOverview(): Promise<MarketingInitialPayload> {
  const res = await fetch("/api/marketing", { cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(
      data.error ||
        "Could not load broadcast queue, customer lists, and short links."
    );
  }
  return {
    canManageTemplates: Boolean(data.canManageTemplates),
    canSendBroadcasts: Boolean(data.canSendBroadcasts),
    templates: data.templates || [],
    lists: data.lists || [],
    broadcasts: data.broadcasts || [],
    customLinks: data.customLinks || [],
    queueSettings: data.queueSettings,
  };
}

async function fetchBroadcastRecipients(
  broadcastId: string
): Promise<RecipientQueueRow[]> {
  const res = await fetch(
    `/api/marketing?broadcastId=${encodeURIComponent(broadcastId)}`,
    { cache: "no-store" }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || "Could not load recipient queue details.");
  }
  return data.recipients || [];
}

export function useMarketingWorkspace(initialData?: MarketingInitialPayload) {
  const queryClient = useQueryClient();

  const [feedback, setFeedback] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [savingSafety, setSavingSafety] = useState<boolean>(false);
  const [launching, setLaunching] = useState<boolean>(false);
  const [busyCampaignId, setBusyCampaignId] = useState<string>("");

  const [inspectBroadcast, setInspectBroadcast] =
    useState<BroadcastItem | null>(null);
  const [pendingCancelBroadcast, setPendingCancelBroadcast] =
    useState<BroadcastItem | null>(null);
  const [pendingDeleteList, setPendingDeleteList] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [deletingList, setDeletingList] = useState<boolean>(false);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [previewError, setPreviewError] = useState<string>("");
  const [savingList, setSavingList] = useState<boolean>(false);

  const [syncingCatalogLinks, setSyncingCatalogLinks] =
    useState<boolean>(false);

  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  const flashMessage = useCallback((msg: string, isError = false) => {
    if (isError) {
      setErrorMsg(msg);
      setFeedback("");
    } else {
      setFeedback(msg);
      setErrorMsg("");
    }
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => {
      setFeedback("");
      setErrorMsg("");
    }, 4500);
  }, []);

  const overviewQuery = useQuery({
    queryKey: ["marketing", "overview"],
    queryFn: fetchMarketingOverview,
    initialData,
    staleTime: 10_000,
    refetchInterval: (query) => {
      const list = query.state.data?.broadcasts ?? [];
      const active = list.some(
        (b) =>
          b.status === "SENDING" ||
          b.status === "QUEUED" ||
          b.status === "SCHEDULED"
      );
      return active ? 8000 : false;
    },
  });

  const payload = overviewQuery.data;
  const templates = payload?.templates ?? [];
  const lists = payload?.lists ?? [];
  const broadcasts = payload?.broadcasts ?? [];
  const customLinks = payload?.customLinks ?? [];
  const canManageTemplates = Boolean(payload?.canManageTemplates);
  const canSendBroadcasts = Boolean(payload?.canSendBroadcasts);
  const queueSettings =
    payload?.queueSettings ?? DEFAULT_QUEUE_SAFETY_SETTINGS;

  const invalidateOverview = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["marketing", "overview"] });
  }, [queryClient]);

  const recipientsQuery = useQuery({
    queryKey: ["marketing", "recipients", inspectBroadcast?.id ?? ""],
    queryFn: () => fetchBroadcastRecipients(inspectBroadcast!.id),
    enabled: Boolean(inspectBroadcast?.id),
    staleTime: 5_000,
  });

  const hasActiveQueue = useMemo(
    () =>
      broadcasts.some(
        (b) =>
          b.status === "SENDING" ||
          b.status === "QUEUED" ||
          b.status === "SCHEDULED"
      ),
    [broadcasts]
  );

  const inspectBroadcastIdRef = useRef<string | null>(null);
  inspectBroadcastIdRef.current = inspectBroadcast?.id ?? null;
  const [mktUrlHydrated, setMktUrlHydrated] = useState(false);
  const mktFromPopstateRef = useRef(false);
  const pendingQueueIdRef = useRef<string | null>(null);

  useEffect(() => {
    const qId = getClientSearchParams().get("queue")?.trim();
    if (qId) pendingQueueIdRef.current = qId;
    setMktUrlHydrated(true);
  }, []);

  useEffect(() => {
    const qId = pendingQueueIdRef.current;
    if (!qId || overviewQuery.isLoading) return;
    pendingQueueIdRef.current = null;
    const found = broadcasts.find((b) => b.id === qId);
    if (found) {
      setInspectBroadcast(found);
    }
  }, [broadcasts, overviewQuery.isLoading]);

  usePopstateSync((params) => {
    mktFromPopstateRef.current = true;
    const qId = params.get("queue")?.trim() || null;
    if (qId) {
      const found = broadcasts.find((b) => b.id === qId) || null;
      setInspectBroadcast(found);
    } else {
      pendingQueueIdRef.current = null;
      setInspectBroadcast(null);
    }
    setTimeout(() => {
      mktFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!mktUrlHydrated || mktFromPopstateRef.current) return;
    if (pendingQueueIdRef.current) return;
    syncUrlParams(
      { queue: inspectBroadcast?.id || null },
      inspectBroadcast ? "push" : "replace"
    );
  }, [mktUrlHydrated, inspectBroadcast]);

  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const onProgress = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void queryClient.invalidateQueries({
          queryKey: ["marketing", "overview"],
        });
        if (inspectBroadcastIdRef.current) {
          void queryClient.invalidateQueries({
            queryKey: [
              "marketing",
              "recipients",
              inspectBroadcastIdRef.current,
            ],
          });
        }
      }, 250);
    };

    const unsubProgress = subscribeRealtimeEvent(
      "broadcast:progress",
      onProgress
    );
    const unsubTpl = subscribeRealtimeEvent("template:updated", onProgress);

    return () => {
      unsubProgress();
      unsubTpl();
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [queryClient]);

  const refreshAll = useCallback(async () => {
    await overviewQuery.refetch();
  }, [overviewQuery]);

  const approvedTemplates = useMemo(
    () => templates.filter((t) => t.approvalStatus === "APPROVED"),
    [templates]
  );

  const handleLaunchBroadcast = useCallback(
    async (input: BroadcastLaunchInput): Promise<boolean> => {
      if (!input.listId || !input.templateId || launching) return false;
      setLaunching(true);
      try {
        const scheduledIso = parseLocalIstToUtcIso(input.scheduledFor);
        const res = await fetch("/api/marketing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "launch_broadcast",
            name: input.name,
            listId: input.listId,
            templateId: input.templateId,
            pacingMode: input.pacingMode,
            skipRecentHours: input.skipRecentHours,
            scheduledFor: scheduledIso,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          const skippedNote =
            Number(data.skippedCount) > 0
              ? ` (${data.skippedCount} skipped due to opt-out or recent message cooldown)`
              : "";
          flashMessage(
            `Queued ${data.queuedCount} recipients safely with anti-spam spacing${skippedNote}.`
          );
          await queryClient.invalidateQueries({
            queryKey: ["marketing", "overview"],
          });
          return true;
        }
        flashMessage(data.error || "Could not queue broadcast.", true);
        return false;
      } catch {
        flashMessage("Network error while queueing broadcast.", true);
        return false;
      } finally {
        setLaunching(false);
      }
    },
    [launching, flashMessage, queryClient]
  );

  const handleCampaignControl = useCallback(
    async (
      broadcastId: string,
      action:
        | "pause_broadcast"
        | "resume_broadcast"
        | "retry_failed_broadcast"
        | "cancel_broadcast"
    ): Promise<boolean> => {
      setBusyCampaignId(broadcastId);
      try {
        const res = await fetch("/api/marketing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, broadcastId }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          const msgMap: Record<typeof action, string> = {
            pause_broadcast: "Broadcast queue paused.",
            resume_broadcast: "Broadcast queue resumed safely.",
            retry_failed_broadcast: `Re-queued ${data.retried ?? 0} failed recipients.`,
            cancel_broadcast: "Remaining queued messages cancelled.",
          };
          flashMessage(msgMap[action]);
          await queryClient.invalidateQueries({
            queryKey: ["marketing", "overview"],
          });
          if (inspectBroadcastIdRef.current === broadcastId) {
            await queryClient.invalidateQueries({
              queryKey: ["marketing", "recipients", broadcastId],
            });
          }
          return true;
        }
        flashMessage(data.error || "Could not update broadcast queue.", true);
        return false;
      } catch {
        flashMessage("Network error while updating broadcast queue.", true);
        return false;
      } finally {
        setBusyCampaignId("");
      }
    },
    [flashMessage, queryClient]
  );

  const confirmCancelBroadcast = useCallback(async () => {
    if (!pendingCancelBroadcast) return;
    const ok = await handleCampaignControl(
      pendingCancelBroadcast.id,
      "cancel_broadcast"
    );
    if (ok) {
      setPendingCancelBroadcast(null);
    }
  }, [pendingCancelBroadcast, handleCampaignControl]);

  const handleSaveSafetySettings = useCallback(
    async (
      draft: QueueSafetySettings,
      e: React.FormEvent
    ): Promise<boolean> => {
      e.preventDefault();
      setSavingSafety(true);
      try {
        const res = await fetch("/api/marketing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "update_queue_settings",
            ...draft,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          flashMessage("Saved anti-spam broadcast protection settings.");
          await queryClient.invalidateQueries({
            queryKey: ["marketing", "overview"],
          });
          return true;
        }
        flashMessage(data.error || "Could not save safety settings.", true);
        return false;
      } catch {
        flashMessage("Network error while saving safety settings.", true);
        return false;
      } finally {
        setSavingSafety(false);
      }
    },
    [flashMessage, queryClient]
  );

  const handleDeleteList = useCallback(
    async (listId: string, name: string) => {
      setPendingDeleteList({ id: listId, name });
    },
    []
  );

  const confirmDeleteList = useCallback(async () => {
    if (!pendingDeleteList || deletingList) return;
    setDeletingList(true);
    try {
      const res = await fetch("/api/marketing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_list",
          listId: pendingDeleteList.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setPendingDeleteList(null);
        flashMessage("Customer list removed.");
        await queryClient.invalidateQueries({
          queryKey: ["marketing", "overview"],
        });
      } else {
        flashMessage(data.error || "Could not delete list.", true);
      }
    } catch {
      flashMessage("Network error while removing customer list.", true);
    } finally {
      setDeletingList(false);
    }
  }, [pendingDeleteList, deletingList, flashMessage, queryClient]);

  const handleCreateLink = useCallback(
    async (input: {
      title: string;
      code: string;
      targetUrl: string;
      linkType: string;
    }): Promise<boolean> => {
      try {
        const res = await fetch("/api/marketing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "create_custom_link",
            title: input.title,
            code: input.code || undefined,
            targetUrl: input.targetUrl,
            linkType: input.linkType,
            utmCampaign: "whatsapp_share",
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          flashMessage(`Created ${formatShortLinkUrl(data.link.code)}`);
          await queryClient.invalidateQueries({
            queryKey: ["marketing", "overview"],
          });
          return true;
        }
        flashMessage(data.error || "Could not create short link.", true);
        return false;
      } catch {
        flashMessage("Network error while creating short link.", true);
        return false;
      }
    },
    [flashMessage, queryClient]
  );

  const handleSyncProductLinks = useCallback(async () => {
    setSyncingCatalogLinks(true);
    try {
      const res = await fetch("/api/cache/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        await queryClient.invalidateQueries({
          queryKey: ["marketing", "overview"],
        });
        const totalAuto = Number(data.autoShortLinksCount ?? 0);
        flashMessage(
          `Synced ${totalAuto} product short links from Classic Concepts and Classic Edge 53.`
        );
      } else {
        flashMessage(data.error || "Could not sync product short links.", true);
      }
    } catch {
      flashMessage("Network error while syncing product short links.", true);
    } finally {
      setSyncingCatalogLinks(false);
    }
  }, [flashMessage, queryClient]);

  return {
    initialLoading: overviewQuery.isLoading && !payload,
    refreshing: overviewQuery.isFetching,
    loadError:
      overviewQuery.error instanceof Error
        ? overviewQuery.error.message
        : "",
    canManageTemplates,
    canSendBroadcasts,
    templates,
    approvedTemplates,
    lists,
    broadcasts,
    customLinks,
    queueSettings,
    hasActiveQueue,
    feedback,
    errorMsg,
    flashMessage,
    invalidateOverview,
    savingSafety,
    launching,
    busyCampaignId,
    inspectBroadcast,
    setInspectBroadcast,
    recipientRows: recipientsQuery.data ?? [],
    recipientsLoading: recipientsQuery.isFetching,
    recipientsError:
      recipientsQuery.error instanceof Error
        ? recipientsQuery.error.message
        : "",
    refetchRecipients: () => recipientsQuery.refetch(),
    syncingCatalogLinks,
    refreshAll,
    handleLaunchBroadcast,
    handleCampaignControl,
    pendingCancelBroadcast,
    setPendingCancelBroadcast,
    confirmCancelBroadcast,
    handleSaveSafetySettings,
    handleDeleteList,
    pendingDeleteList,
    setPendingDeleteList,
    deletingList,
    confirmDeleteList,
    handleCreateLink,
    handleSyncProductLinks,
  };
}
