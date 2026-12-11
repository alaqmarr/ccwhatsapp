"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Headphones, Plus, RefreshCw, Search, X } from "lucide-react";
import { CardListSkeleton } from "@cc/ui";
import {
  DASHBOARD_STALE_TIME_MS,
  dashboardKeys,
  fetchCallQueueData,
  type CallQueueQueryData,
} from "@/lib/dashboard-queries";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
  useUrlParamState,
} from "@/lib/url-state";
import type {
  AssignmentMode,
  CallDispatchItem,
  RankedStaff,
  StaffMember,
} from "./call-queue-types";
import { CallIntakeSection } from "./CallIntakeSection";
import { CallQueueItemCard } from "./CallQueueItemCard";

const CALL_QUEUE_PAGE_SIZE = 40;

export function CallQueueClient({
  initialData,
}: {
  initialData?: {
    currentUserId: string;
    items: CallDispatchItem[];
    rankedStaff: RankedStaff[];
    staffList: StaffMember[];
  };
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const callQueueQuery = useQuery<CallQueueQueryData, Error>({
    queryKey: dashboardKeys.callQueue,
    queryFn: fetchCallQueueData,
    initialData,
    staleTime: DASHBOARD_STALE_TIME_MS,
  });
  const refetchCallQueue = callQueueQuery.refetch;
  const currentUserId = callQueueQuery.data?.currentUserId ?? "";
  const items = useMemo(
    () => callQueueQuery.data?.items ?? [],
    [callQueueQuery.data?.items]
  );
  const rankedStaff = useMemo(
    () => callQueueQuery.data?.rankedStaff ?? [],
    [callQueueQuery.data?.rankedStaff]
  );
  const staffList = useMemo(
    () => callQueueQuery.data?.staffList ?? [],
    [callQueueQuery.data?.staffList]
  );
  const loading = callQueueQuery.isPending && !callQueueQuery.data;
  const refreshing = callQueueQuery.isFetching;
  const loadError = callQueueQuery.error?.message ?? "";
  const [toast, setToast] = useState<string>("");
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [tab, setTab] = useState<
    "ALL" | "MINE" | "POOL" | "ACTIVE" | "RESOLVED"
  >("ACTIVE");
  const [search, setSearch] = useState<string>("");
  const [showIntake, setShowIntake] = useState<boolean>(false);

  const [customerPhone, setCustomerPhone] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [source, setSource] = useState("Direct Call / Online Source");
  const [productTopic, setProductTopic] = useState("");
  const [priority, setPriority] = useState<"NORMAL" | "HIGH" | "URGENT">(
    "NORMAL"
  );
  const [notes, setNotes] = useState("");
  const [assignmentMode, setAssignmentMode] =
    useState<AssignmentMode>("AUTO_PERFORMANCE");
  const [manualStaffId, setManualStaffId] = useState("");
  const [recordingUrl, setRecordingUrl] = useState("");
  const [recordingFileName, setRecordingFileName] = useState("");
  const [recordingMimeType, setRecordingMimeType] = useState("");
  const [attachmentUrl, setAttachmentUrl] = useState("");
  const [attachmentName, setAttachmentName] = useState("");
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(CALL_QUEUE_PAGE_SIZE);
  const cqUrlHydratedRef = useRef(false);
  const cqFromPopstateRef = useRef(false);

  useEffect(() => {
    const sp = getClientSearchParams();
    const t = (sp.get("tab") || "").toUpperCase();
    if (t === "ALL" || t === "MINE" || t === "POOL" || t === "ACTIVE" || t === "RESOLVED") {
      setTab(t);
    }
    const qParam = sp.get("q");
    if (qParam && qParam.trim()) {
      setSearch(qParam);
    }
    cqUrlHydratedRef.current = true;
  }, []);

  usePopstateSync((params) => {
    cqFromPopstateRef.current = true;
    const t = (params.get("tab") || "").toUpperCase();
    setTab(
      t === "ALL" || t === "MINE" || t === "POOL" || t === "ACTIVE" || t === "RESOLVED"
        ? t
        : "ACTIVE"
    );
    setSearch(params.get("q") || "");
    setTimeout(() => {
      cqFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!cqUrlHydratedRef.current || cqFromPopstateRef.current) return;
    syncUrlParams(
      {
        tab: tab !== "ACTIVE" ? tab : null,
        q: search.trim() || null,
      },
      "replace"
    );
  }, [tab, search]);

  useUrlParamState(
    "modal",
    showIntake ? "intake" : null,
    useCallback((next) => setShowIntake(next === "intake"), []),
    { mode: "push", closeMode: "replace", skipInitialSync: true }
  );

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast("");
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const loadQueue = useCallback(
    async (_silent = false) => {
      await refetchCallQueue();
    },
    [refetchCallQueue]
  );

  useEffect(() => {
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeRealtimeEvent("call_queue:updated", () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        void queryClient.invalidateQueries({
          queryKey: dashboardKeys.callQueue,
        });
      }, 600);
    });
    return () => {
      if (debounce) clearTimeout(debounce);
      unsub();
    };
  }, [queryClient]);

  async function uploadMedia(file: File, kind: "audio" | "file") {
    if (kind === "audio") setUploadingAudio(true);
    else setUploadingFile(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/media/upload", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.attachment) {
        notify(data.error || "Upload failed.");
        return;
      }
      if (kind === "audio") {
        setRecordingUrl(String(data.attachment.url || ""));
        setRecordingFileName(String(data.attachment.fileName || file.name));
        setRecordingMimeType(
          String(data.attachment.mimeType || file.type || "audio/mpeg")
        );
        notify("Call recording attached.");
      } else {
        setAttachmentUrl(String(data.attachment.url || ""));
        setAttachmentName(String(data.attachment.fileName || file.name));
        notify("File attached.");
      }
    } catch {
      notify("Network error while uploading file. Please try again.");
    } finally {
      setUploadingAudio(false);
      setUploadingFile(false);
    }
  }

  async function handleCreateDispatch(e: React.FormEvent) {
    e.preventDefault();
    if (!customerPhone.trim() && !notes.trim() && !recordingUrl.trim()) {
      notify("Enter customer phone, call notes, or upload a recording.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/call-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          customerPhone,
          customerName,
          source,
          productTopic,
          priority,
          notes,
          assignmentMode,
          manualStaffId:
            assignmentMode === "MANUAL" ? manualStaffId : undefined,
          recordingUrl,
          recordingFileName,
          recordingMimeType,
          attachmentUrl,
          attachmentName,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        notify(data.error || "Could not add call query.");
        return;
      }
      const assignedTo = data.item?.assignedStaffName
        ? `Assigned to ${data.item.assignedStaffName}`
        : "Placed in Open Pool";
      notify(`Call query logged. ${assignedTo}.`);
      setCustomerPhone("");
      setCustomerName("");
      setProductTopic("");
      setNotes("");
      setRecordingUrl("");
      setRecordingFileName("");
      setRecordingMimeType("");
      setAttachmentUrl("");
      setAttachmentName("");
      await loadQueue(true);
    } catch {
      notify("Network error while saving call query. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function runItemAction(
    id: string,
    action: "pick_up" | "resolve" | "reopen" | "open_in_inbox" | "reassign",
    extra?: Record<string, string>
  ) {
    const previousData =
      action !== "open_in_inbox"
        ? queryClient.getQueryData<CallQueueQueryData>(dashboardKeys.callQueue)
        : undefined;

    if (action !== "open_in_inbox") {
      const meName =
        staffList.find((s) => s.id === currentUserId)?.name || "You";
      const targetStaff = extra?.targetStaffId
        ? staffList.find((s) => s.id === extra.targetStaffId)
        : undefined;
      queryClient.setQueryData<CallQueueQueryData>(
        dashboardKeys.callQueue,
        (prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((item) => {
                  if (item.id !== id) return item;
                  if (action === "pick_up") {
                    return {
                      ...item,
                      status: "IN_PROGRESS",
                      assignedStaffId: currentUserId || item.assignedStaffId,
                      assignedStaffName: currentUserId
                        ? meName
                        : item.assignedStaffName,
                      pickedUpAt: new Date().toISOString(),
                    };
                  }
                  if (action === "resolve") {
                    return {
                      ...item,
                      status: "RESOLVED",
                      resolvedAt: new Date().toISOString(),
                    };
                  }
                  if (action === "reopen") {
                    return {
                      ...item,
                      status: "PENDING",
                      resolvedAt: null,
                    };
                  }
                  if (action === "reassign") {
                    return {
                      ...item,
                      assignedStaffId: extra?.targetStaffId || null,
                      assignedStaffName: targetStaff?.name || item.assignedStaffName,
                      status: item.status === "RESOLVED" ? "PENDING" : "IN_PROGRESS",
                    };
                  }
                  return item;
                }),
              }
            : prev
      );
      notify(
        action === "pick_up"
          ? "Claimed and moved to In Progress."
          : action === "resolve"
          ? "Marked as Resolved."
          : action === "reopen"
          ? "Reopened call query."
          : "Updated teammate assignment."
      );
    }

    setBusyId(id);
    try {
      const res = await fetch("/api/call-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id, ...(extra || {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        if (previousData) {
          queryClient.setQueryData(dashboardKeys.callQueue, previousData);
        }
        notify(data.error || "Action failed.");
        if (res.status === 409) {
          await loadQueue(true);
        }
        return;
      }
      if (action === "open_in_inbox" && data.conversationId) {
        router.push(
          `/dashboard/inbox?chat=${encodeURIComponent(data.conversationId)}`
        );
        return;
      }
      void loadQueue(true);
    } catch {
      if (previousData) {
        queryClient.setQueryData(dashboardKeys.callQueue, previousData);
      }
      notify("Network error while updating call query. Please try again.");
    } finally {
      setBusyId(null);
    }
  }

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (tab === "MINE") {
        if (
          item.assignedStaffId !== currentUserId ||
          item.status === "RESOLVED"
        ) {
          return false;
        }
      } else if (tab === "POOL") {
        if (item.status !== "PENDING" || item.assignedStaffId) return false;
      } else if (tab === "ACTIVE") {
        if (item.status === "RESOLVED") return false;
      } else if (tab === "RESOLVED") {
        if (item.status !== "RESOLVED") return false;
      }

      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay =
          `${item.customerName} ${item.customerPhone} ${item.source} ${item.productTopic} ${item.notes} ${item.assignedStaffName} ${item.submittedByName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, tab, search, currentUserId]);

  const counts = useMemo(() => {
    const mine = items.filter(
      (i) => i.assignedStaffId === currentUserId && i.status !== "RESOLVED"
    ).length;
    const pool = items.filter(
      (i) => i.status === "PENDING" && !i.assignedStaffId
    ).length;
    const active = items.filter((i) => i.status !== "RESOLVED").length;
    const resolved = items.filter((i) => i.status === "RESOLVED").length;
    return { mine, pool, active, resolved, total: items.length };
  }, [items, currentUserId]);

  useEffect(() => {
    setVisibleCount(CALL_QUEUE_PAGE_SIZE);
  }, [tab, search]);

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleCount),
    [filteredItems, visibleCount]
  );
  const remainingItemsCount = Math.max(0, filteredItems.length - visibleItems.length);

  return (
    <div className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-5">
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm z-50 px-4 py-2.5 rounded-xl bg-neutral-900 text-white text-xs font-medium shadow-lg text-center sm:text-left [overflow-wrap:anywhere] cc-toast-in"
        >
          {toast}
        </div>
      )}

      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-900">
            Call &amp; External Lead Queue
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Log incoming calls, attach recordings, and route queries automatically by performance score or randomly instead of forwarding in WhatsApp groups.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadQueue(true)}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </button>
          <button
            type="button"
            aria-expanded={showIntake}
            onClick={() => setShowIntake((v) => !v)}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showIntake ? "Hide Call Form" : "Log New Call Query"}</span>
          </button>
        </div>
      </div>

      {showIntake && (
        <CallIntakeSection
          customerPhone={customerPhone}
          setCustomerPhone={setCustomerPhone}
          customerName={customerName}
          setCustomerName={setCustomerName}
          source={source}
          setSource={setSource}
          productTopic={productTopic}
          setProductTopic={setProductTopic}
          priority={priority}
          setPriority={setPriority}
          notes={notes}
          setNotes={setNotes}
          assignmentMode={assignmentMode}
          setAssignmentMode={setAssignmentMode}
          manualStaffId={manualStaffId}
          setManualStaffId={setManualStaffId}
          staffList={staffList}
          rankedStaff={rankedStaff}
          recordingUrl={recordingUrl}
          recordingFileName={recordingFileName}
          attachmentName={attachmentName}
          uploadingAudio={uploadingAudio}
          uploadingFile={uploadingFile}
          submitting={submitting}
          onUploadMedia={(f, kind) => void uploadMedia(f, kind)}
          onSubmit={handleCreateDispatch}
        />
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-neutral-200 rounded-2xl p-3 relative overflow-hidden">
        {refreshing && (
          <div
            aria-hidden="true"
            className="cc-progress-indeterminate absolute top-0 left-0 right-0"
          />
        )}
        <div className="cc-segmented flex-wrap">
          {(
            [
              { key: "ALL", label: `All (${counts.total})` },
              { key: "MINE", label: `Assigned to Me (${counts.mine})` },
              { key: "POOL", label: `Open Pool (${counts.pool})` },
              { key: "ACTIVE", label: `Active (${counts.active})` },
              { key: "RESOLVED", label: `Resolved (${counts.resolved})` },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`cc-segmented-item px-3 py-1.5 min-h-[44px] sm:min-h-0 text-xs font-semibold tabular-nums cursor-pointer ${
                tab === t.key
                  ? "bg-white text-neutral-900 shadow-2xs"
                  : "text-neutral-600 hover:text-neutral-900"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search call queue"
            placeholder="Search name, number, source, notes..."
            className="w-full pl-8 pr-10 py-2 sm:py-1.5 rounded-lg border border-neutral-300 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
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
            onClick={() => void loadQueue(true)}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Queue Items */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <CardListSkeleton items={3} />
          <CardListSkeleton items={3} />
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-neutral-300 bg-white p-10 text-center space-y-2">
          <Headphones className="w-8 h-8 text-neutral-400 mx-auto" />
          <div className="text-sm font-semibold text-neutral-800">
            No call queries in this view
          </div>
          <p className="text-xs text-neutral-600">
            Use the form above whenever a call comes in so the team can listen,
            claim, open in WhatsApp Inbox, and resolve it cleanly.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {visibleItems.map((item) => (
              <CallQueueItemCard
                key={item.id}
                item={item}
                currentUserId={currentUserId}
                staffList={staffList}
                busy={busyId === item.id}
                onRunAction={(id, action, extra) =>
                  void runItemAction(id, action, extra)
                }
              />
            ))}
          </div>
          {remainingItemsCount > 0 && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-white px-4 py-3 text-xs text-neutral-600">
              <span>
                Showing {visibleItems.length} of {filteredItems.length} call queries
              </span>
              <button
                type="button"
                onClick={() => setVisibleCount((c) => c + CALL_QUEUE_PAGE_SIZE)}
                className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
              >
                Load {Math.min(CALL_QUEUE_PAGE_SIZE, remainingItemsCount)} More ({remainingItemsCount} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
