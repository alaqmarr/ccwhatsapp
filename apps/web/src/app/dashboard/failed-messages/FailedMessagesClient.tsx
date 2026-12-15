"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  X,
} from "lucide-react";
import {
  DASHBOARD_STALE_TIME_MS,
  dashboardKeys,
  fetchFailedMessagesData,
} from "@/lib/dashboard-queries";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import { dispatchBulkRetryJobStart } from "@/components/BulkRetryJobTray";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";
import type {
  BulkRetryJob,
  BulkRetryResponse,
  FailedMessageItem,
  FailedMessagesResponse,
  FailedRangeFilter,
  FailedReasonFilter,
  FailedTypeFilter,
} from "./types";

const VALID_REASONS: ReadonlySet<FailedReasonFilter> = new Set([
  "ALL",
  "READY",
  "WINDOW_CLOSED",
  "MEDIA_ERROR",
  "TEMPLATE_ERROR",
  "MARKETING_LIMIT",
  "OTHER",
]);

const VALID_TYPES: ReadonlySet<FailedTypeFilter> = new Set([
  "ALL",
  "TEXT",
  "TEMPLATE",
  "MEDIA",
]);

const VALID_RANGES: ReadonlySet<FailedRangeFilter> = new Set([
  "24h",
  "7d",
  "30d",
  "all",
]);

function normalizeReason(raw: string | null): FailedReasonFilter {
  const up = String(raw || "").trim().toUpperCase() as FailedReasonFilter;
  return VALID_REASONS.has(up) ? up : "ALL";
}

function normalizeType(raw: string | null): FailedTypeFilter {
  const up = String(raw || "").trim().toUpperCase() as FailedTypeFilter;
  return VALID_TYPES.has(up) ? up : "ALL";
}

function normalizeRange(raw: string | null): FailedRangeFilter {
  const low = String(raw || "").trim().toLowerCase() as FailedRangeFilter;
  return VALID_RANGES.has(low) ? low : "30d";
}

function formatReasonLabel(cat: string): string {
  switch (cat) {
    case "WINDOW_CLOSED":
      return "24h Window Closed";
    case "MEDIA_ERROR":
      return "Media Format";
    case "TEMPLATE_ERROR":
      return "Template Issue";
    case "MARKETING_LIMIT":
      return "Delivery Limit";
    default:
      return "Other Error";
  }
}

function reasonBadgeClass(cat: string): string {
  switch (cat) {
    case "WINDOW_CLOSED":
      return "bg-amber-50 text-amber-800 border-amber-200";
    case "MEDIA_ERROR":
      return "bg-rose-50 text-rose-800 border-rose-200";
    case "TEMPLATE_ERROR":
      return "bg-orange-50 text-orange-800 border-orange-200";
    case "MARKETING_LIMIT":
      return "bg-neutral-100 text-neutral-700 border-neutral-300";
    default:
      return "bg-red-50 text-red-700 border-red-200";
  }
}

function messagePreviewText(item: FailedMessageItem): string {
  const body = String(item.body || "").trim();
  if (body) return body;
  if (item.templateName) return `Template: ${item.templateName}`;
  if (item.fileName) return `${item.mediaType || "File"}: ${item.fileName}`;
  if (item.mediaType) return `${item.mediaType} attachment`;
  return "Message content unavailable";
}

export function FailedMessagesClient({
  initialData,
  canReply,
}: {
  initialData: FailedMessagesResponse | null;
  canReply: boolean;
}) {
  const queryClient = useQueryClient();

  const [range, setRange] = useState<FailedRangeFilter>("30d");
  const [reason, setReason] = useState<FailedReasonFilter>("ALL");
  const [msgType, setMsgType] = useState<FailedTypeFilter>("ALL");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [asDocForMediaErrors, setAsDocForMediaErrors] = useState(true);
  const [retryingIds, setRetryingIds] = useState<Set<string>>(() => new Set());
  const [bulkRetrying, setBulkRetrying] = useState(false);
  const [rowFeedback, setRowFeedback] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  const [bulkReport, setBulkReport] = useState<BulkRetryResponse | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const debounceSearchRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const params = getClientSearchParams();
    setRange(normalizeRange(params.get("range")));
    setReason(normalizeReason(params.get("reason")));
    setMsgType(normalizeType(params.get("type")));
    const q = String(params.get("q") || "").trim();
    setSearchInput(q);
    setAppliedSearch(q);
  }, []);

  usePopstateSync((params) => {
    setRange(normalizeRange(params.get("range")));
    setReason(normalizeReason(params.get("reason")));
    setMsgType(normalizeType(params.get("type")));
    const q = String(params.get("q") || "").trim();
    setSearchInput(q);
    setAppliedSearch(q);
  });

  useEffect(() => {
    if (debounceSearchRef.current) clearTimeout(debounceSearchRef.current);
    debounceSearchRef.current = setTimeout(() => {
      const clean = searchInput.trim();
      setAppliedSearch(clean);
      syncUrlParams({ q: clean || null }, "replace");
    }, 260);
    return () => {
      if (debounceSearchRef.current) clearTimeout(debounceSearchRef.current);
    };
  }, [searchInput]);

  const isDefaultView =
    range === "30d" &&
    reason === "ALL" &&
    msgType === "ALL" &&
    appliedSearch === "";

  const query = useQuery({
    queryKey: dashboardKeys.failedMessages(range, reason, msgType, appliedSearch),
    queryFn: () =>
      fetchFailedMessagesData(range, reason, msgType, appliedSearch),
    initialData: isDefaultView && initialData ? initialData : undefined,
    staleTime: DASHBOARD_STALE_TIME_MS,
  });

  const payload = query.data;
  const items = payload?.items ?? [];
  const summary = payload?.summary ?? {
    totalFailed: 0,
    retryableNow: 0,
    windowClosedCount: 0,
    mediaErrorCount: 0,
    marketingLimitCount: 0,
    templateErrorCount: 0,
    otherErrorCount: 0,
  };
  const canBulkRetry = canReply && (payload?.canBulkRetry ?? true);

  const retryableItems = useMemo(
    () => items.filter((it) => it.canRetry),
    [items]
  );

  // Drop selected IDs that are no longer in the visible retryable set
  useEffect(() => {
    const allowed = new Set(retryableItems.map((it) => it.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (allowed.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [retryableItems]);

  const invalidateAll = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: dashboardKeys.failedMessagesRoot,
    });
  }, [queryClient]);

  const retryableIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    retryableIdsRef.current = new Set(retryableItems.map((item) => item.id));
  }, [retryableItems]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(invalidateAll, 600);
    };
    const u1 = subscribeRealtimeEvent("message:status", (ev) => {
      try {
        const p = JSON.parse(ev.data || "{}") as {
          status?: unknown;
          messageId?: unknown;
        };
        const st = String(p?.status || "").toUpperCase();
        const mid = p?.messageId ? String(p.messageId) : "";
        if (st === "FAILED" || (mid && retryableIdsRef.current.has(mid))) {
          schedule();
        }
      } catch {
        schedule();
      }
    });
    const u2 = subscribeRealtimeEvent("message:new", (ev) => {
      try {
        const p = JSON.parse(ev.data || "{}") as { status?: unknown; deliveryStatus?: unknown };
        const st = String(p?.deliveryStatus || p?.status || "").toUpperCase();
        if (st === "FAILED") {
          schedule();
        }
      } catch {
        // non-failed new messages do not affect failed queue
      }
    });
    return () => {
      if (timer) clearTimeout(timer);
      u1();
      u2();
    };
  }, [invalidateAll]);

  const handleReasonChange = useCallback((nextReason: FailedReasonFilter) => {
    setReason(nextReason);
    syncUrlParams(
      { reason: nextReason === "ALL" ? null : nextReason },
      "replace"
    );
  }, []);

  const handleTypeChange = useCallback((nextType: FailedTypeFilter) => {
    setMsgType(nextType);
    syncUrlParams({ type: nextType === "ALL" ? null : nextType }, "replace");
  }, []);

  const handleRangeChange = useCallback((nextRange: FailedRangeFilter) => {
    setRange(nextRange);
    syncUrlParams({ range: nextRange === "30d" ? null : nextRange }, "replace");
  }, []);

  const toggleSelectAll = useCallback(() => {
    if (retryableItems.length === 0) return;
    setSelectedIds((prev) => {
      if (prev.size === retryableItems.length) {
        return new Set();
      }
      return new Set(retryableItems.map((it) => it.id));
    });
  }, [retryableItems]);

  const toggleSelectOne = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleRetryOne = useCallback(
    async (item: FailedMessageItem, asDocument = false) => {
      setActionError(null);
      setRetryingIds((prev) => {
        const next = new Set(prev);
        next.add(item.id);
        return next;
      });
      try {
        const res = await fetch("/api/failed-messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "retry_one",
            messageId: item.id,
            asDocument,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
          const errText = String(
            data?.error || "Could not resend message right now."
          );
          setRowFeedback((prev) => ({
            ...prev,
            [item.id]: { ok: false, text: errText },
          }));
        } else {
          setRowFeedback((prev) => ({
            ...prev,
            [item.id]: { ok: true, text: "Sent again to WhatsApp." },
          }));
          setSelectedIds((prev) => {
            const next = new Set(prev);
            next.delete(item.id);
            return next;
          });
        }
        invalidateAll();
      } catch {
        setRowFeedback((prev) => ({
          ...prev,
          [item.id]: {
            ok: false,
            text: "Network error while resending message.",
          },
        }));
      } finally {
        setRetryingIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
      }
    },
    [invalidateAll]
  );

  const handleBulkRetry = useCallback(
    async (targetIds: string[], asDocumentForMediaErrors: boolean) => {
      const cleanIds = targetIds.slice(0, 100);
      if (cleanIds.length === 0) return;
      setActionError(null);
      setBulkReport(null);
      setBulkRetrying(true);
      try {
        const res = await fetch("/api/failed-messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "start_bulk_retry_job",
            messageIds: cleanIds,
            asDocumentForMediaErrors,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          job?: BulkRetryJob;
        };
        if (!res.ok || !data?.ok || !data?.job) {
          setActionError(data?.error || "Could not start background retry job.");
          return;
        }
        dispatchBulkRetryJobStart(data.job);
        setSelectedIds(new Set());
        invalidateAll();
      } catch {
        setActionError("Network error while starting bulk retry.");
      } finally {
        setBulkRetrying(false);
      }
    },
    [invalidateAll]
  );

  const allRetryableSelected =
    retryableItems.length > 0 && selectedIds.size === retryableItems.length;

  const reasonTabs: Array<{
    key: FailedReasonFilter;
    label: string;
    count: number;
  }> = [
    { key: "ALL", label: "All", count: summary.totalFailed },
    { key: "READY", label: "Ready to Retry", count: summary.retryableNow },
    {
      key: "WINDOW_CLOSED",
      label: "Window Closed",
      count: summary.windowClosedCount,
    },
    { key: "MEDIA_ERROR", label: "Media Error", count: summary.mediaErrorCount },
    {
      key: "TEMPLATE_ERROR",
      label: "Template Issue",
      count: summary.templateErrorCount,
    },
    {
      key: "MARKETING_LIMIT",
      label: "Delivery Limit",
      count: summary.marketingLimitCount,
    },
    { key: "OTHER", label: "Other", count: summary.otherErrorCount },
  ];

  const otherAndTemplateCount =
    summary.templateErrorCount +
    summary.marketingLimitCount +
    summary.otherErrorCount;

  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-5 bg-neutral-50 min-h-[calc(100dvh-4rem)]">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-semibold text-neutral-900">
            Failed Messages
          </h1>
          <p className="text-sm text-neutral-600">
            See outbound WhatsApp messages that failed to deliver, check the exact reason, and retry one by one or in bulk.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canBulkRetry && retryableItems.length > 0 && (
            <button
              type="button"
              disabled={bulkRetrying}
              onClick={() =>
                handleBulkRetry(
                  retryableItems.slice(0, 100).map((it) => it.id),
                  asDocForMediaErrors
                )
              }
              className="inline-flex items-center gap-2 rounded-full bg-emerald-600 px-4 py-2 min-h-11 sm:min-h-9 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <Send className="h-4 w-4" />
              {bulkRetrying
                ? "Starting queue..."
                : `Retry All Ready (${Math.min(retryableItems.length, 100)})`}
            </button>
          )}
          <button
            type="button"
            disabled={query.isFetching}
            onClick={() => query.refetch()}
            className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3.5 py-2 min-h-11 sm:min-h-9 text-sm font-medium text-neutral-700 hover:bg-neutral-100 disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`}
            />
            Refresh
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-2xl border border-neutral-200 bg-white p-4">
          <p className="text-xs font-medium text-neutral-500">Total Failed</p>
          <p className="mt-1 text-2xl font-semibold text-neutral-900 tabular-nums">
            {summary.totalFailed}
          </p>
        </div>
        <div className="rounded-2xl border border-emerald-200 bg-white p-4">
          <p className="text-xs font-medium text-emerald-700">Ready to Retry</p>
          <p className="mt-1 text-2xl font-semibold text-emerald-700 tabular-nums">
            {summary.retryableNow}
          </p>
        </div>
        <div className="rounded-2xl border border-amber-200 bg-white p-4">
          <p className="text-xs font-medium text-amber-700">24h Window Closed</p>
          <p className="mt-1 text-2xl font-semibold text-amber-800 tabular-nums">
            {summary.windowClosedCount}
          </p>
        </div>
        <div className="rounded-2xl border border-neutral-200 bg-white p-4">
          <p className="text-xs font-medium text-neutral-500">Media Format Errors</p>
          <p className="mt-1 text-2xl font-semibold text-neutral-900 tabular-nums">
            {summary.mediaErrorCount}
          </p>
        </div>
        <div className="rounded-2xl border border-neutral-200 bg-white p-4 col-span-2 lg:col-span-1">
          <p className="text-xs font-medium text-neutral-500">Template &amp; Other</p>
          <p className="mt-1 text-2xl font-semibold text-neutral-900 tabular-nums">
            {otherAndTemplateCount}
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl border border-neutral-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-400" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search customer name, phone, message text, or error code"
              className="min-h-11 sm:min-h-9 w-full rounded-xl border border-neutral-200 bg-neutral-50 pl-9 pr-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-emerald-500 focus:bg-white focus:outline-none"
            />
          </div>

          <select
            aria-label="Message type filter"
            value={msgType}
            onChange={(e) => handleTypeChange(e.target.value as FailedTypeFilter)}
            className="min-h-11 sm:min-h-9 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-800 focus:border-emerald-500 focus:outline-none"
          >
            <option value="ALL">All Types</option>
            <option value="TEXT">Text Messages</option>
            <option value="TEMPLATE">Templates</option>
            <option value="MEDIA">Media &amp; Voice</option>
          </select>

          <select
            aria-label="Date range filter"
            value={range}
            onChange={(e) => handleRangeChange(e.target.value as FailedRangeFilter)}
            className="min-h-11 sm:min-h-9 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-800 focus:border-emerald-500 focus:outline-none"
          >
            <option value="24h">Last 24 hours</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
            <option value="all">All time</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {reasonTabs.map((tab) => {
            const active = reason === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleReasonChange(tab.key)}
                className={`min-h-11 sm:min-h-8 inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? "border-neutral-900 bg-neutral-900 text-white"
                    : "border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                    active
                      ? "bg-white/20 text-white"
                      : "bg-white text-neutral-600 border border-neutral-200"
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bulk Outcome Banner */}
      {bulkReport && (
        <div className="rounded-2xl border border-emerald-200 bg-white p-4 flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-neutral-900">
                Bulk retry finished for {bulkReport.totalRequested} message{bulkReport.totalRequested === 1 ? "" : "s"}: {bulkReport.succeededCount} sent, {bulkReport.failedCount} failed again, {bulkReport.skippedCount} skipped.
              </p>
              {bulkReport.results.some((r) => r.status !== "SUCCEEDED" && r.error) && (
                <ul className="text-xs text-neutral-600 space-y-0.5">
                  {bulkReport.results
                    .filter((r) => r.status !== "SUCCEEDED" && r.error)
                    .slice(0, 5)
                    .map((r) => (
                      <li key={r.messageId}>
                        {r.customerName || r.messageId}: {r.error}
                      </li>
                    ))}
                </ul>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setBulkReport(null)}
            className="min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center rounded-lg p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
            aria-label="Dismiss bulk result"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Action / Query Error */}
      {(actionError || query.isError) && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-red-800">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>
              {actionError ||
                (query.error instanceof Error
                  ? query.error.message
                  : "Could not load failed messages.")}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {query.isError && (
              <button
                type="button"
                onClick={() => void query.refetch()}
                className="min-h-11 sm:min-h-8 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 cursor-pointer"
              >
                Retry
              </button>
            )}
            {actionError && (
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="text-xs font-medium text-red-700 hover:underline cursor-pointer"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {/* Selection Bar */}
      {canBulkRetry && items.length > 0 && (
        <div className="rounded-2xl border border-neutral-200 bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-sm font-medium text-neutral-800 cursor-pointer">
              <input
                type="checkbox"
                checked={allRetryableSelected}
                disabled={retryableItems.length === 0}
                onChange={toggleSelectAll}
                className="h-4 w-4 rounded border-neutral-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>
                Select all ready to retry ({retryableItems.length})
              </span>
            </label>

            <label className="inline-flex items-center gap-2 text-xs text-neutral-600 cursor-pointer">
              <input
                type="checkbox"
                checked={asDocForMediaErrors}
                onChange={(e) => setAsDocForMediaErrors(e.target.checked)}
                className="h-4 w-4 rounded border-neutral-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>Send format errors (131053) as Document</span>
            </label>
          </div>

          {selectedIds.size > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-neutral-700">
                {selectedIds.size} selected{selectedIds.size > 100 ? " (first 100 will run)" : ""}
              </span>
              <button
                type="button"
                disabled={bulkRetrying}
                onClick={() =>
                  handleBulkRetry(Array.from(selectedIds), asDocForMediaErrors)
                }
                className="min-h-11 sm:min-h-8 inline-flex items-center gap-1.5 rounded-full bg-neutral-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {bulkRetrying ? "Retrying..." : "Retry Selected"}
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="min-h-11 sm:min-h-8 rounded-full border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100"
              >
                Clear
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main List */}
      {query.isLoading && !payload ? (
        <div className="rounded-2xl border border-neutral-200 bg-white p-8 text-center text-sm text-neutral-500">
          Loading failed messages...
        </div>
      ) : query.isError && !payload ? (
        <div className="rounded-2xl border border-red-200 bg-white p-10 text-center space-y-3">
          <AlertCircle className="h-8 w-8 text-red-600 mx-auto" />
          <p className="text-base font-medium text-neutral-900">
            Could not load failed messages
          </p>
          <p className="text-sm text-neutral-500">
            {query.error instanceof Error
              ? query.error.message
              : "Something went wrong while fetching failed WhatsApp messages."}
          </p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="min-h-11 sm:min-h-9 inline-flex items-center gap-1.5 rounded-full bg-neutral-900 px-4 py-2 text-xs font-medium text-white hover:bg-neutral-800 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Try again
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-neutral-200 bg-white p-10 text-center space-y-2">
          <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto" />
          <p className="text-base font-medium text-neutral-900">
            No failed messages match these filters
          </p>
          <p className="text-sm text-neutral-500">
            Outbound messages that fail on WhatsApp appear here automatically so your team can fix and resend them.
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden lg:block rounded-2xl border border-neutral-200 bg-white overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-medium text-neutral-600">
                  <th className="py-3 px-4 w-10">
                    <span className="sr-only">Select</span>
                  </th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Message</th>
                  <th className="py-3 px-4">Why it failed</th>
                  <th className="py-3 px-4">Window</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 text-sm">
                {items.map((item) => {
                  const isSelected = selectedIds.has(item.id);
                  const isBusy = retryingIds.has(item.id) || bulkRetrying;
                  const fb = rowFeedback[item.id];
                  return (
                    <tr
                      key={item.id}
                      className={isSelected ? "bg-emerald-50/40" : "hover:bg-neutral-50/80"}
                    >
                      <td className="py-3.5 px-4 align-top">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={!item.canRetry || !canBulkRetry}
                          title={
                            item.canRetry
                              ? "Select for bulk retry"
                              : item.retryBlockedReason || "Cannot bulk retry"
                          }
                          onChange={() => toggleSelectOne(item.id)}
                          className="mt-1 h-4 w-4 rounded border-neutral-300 text-emerald-600 focus:ring-emerald-500 disabled:opacity-40"
                        />
                      </td>
                      <td className="py-3.5 px-4 align-top whitespace-nowrap">
                        <div className="font-medium text-neutral-900">
                          {item.customerName}
                        </div>
                        <div className="text-xs text-neutral-500 tabular-nums">
                          {item.customerPhone}
                        </div>
                        {item.assignedStaffName && (
                          <div className="mt-1 text-xs text-neutral-500">
                            Staff: {item.assignedStaffName}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 align-top max-w-md">
                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
                          <span className="inline-flex items-center gap-1 rounded-md border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[11px] font-medium text-neutral-700">
                            {item.mediaType ? (
                              <ImageIcon className="h-3 w-3" />
                            ) : (
                              <MessageSquare className="h-3 w-3" />
                            )}
                            {item.isTemplate
                              ? "Template"
                              : item.mediaType || "Text"}
                          </span>
                          <span className="text-xs text-neutral-500">
                            By {item.senderName} at {item.createdAtIst}
                          </span>
                        </div>
                        <p className="text-sm text-neutral-800 line-clamp-2 break-words">
                          {messagePreviewText(item)}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 align-top max-w-sm">
                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${reasonBadgeClass(
                              item.reasonCategory
                            )}`}
                          >
                            {formatReasonLabel(item.reasonCategory)}
                          </span>
                          {item.errorCode && (
                            <span className="rounded-md bg-neutral-100 px-1.5 py-0.5 text-[11px] font-mono text-neutral-700">
                              Code {item.errorCode}
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-medium text-neutral-900 break-words">
                          {item.errorMessage}
                        </p>
                        {item.errorDetails && (
                          <p className="mt-0.5 text-xs text-neutral-600 line-clamp-2 break-words">
                            {item.errorDetails}
                          </p>
                        )}
                        {item.retryBlockedReason && (
                          <p className="mt-1 text-xs text-amber-700">
                            {item.retryBlockedReason}
                          </p>
                        )}
                        {fb && (
                          <p
                            className={`mt-1 text-xs font-medium ${
                              fb.ok ? "text-emerald-700" : "text-red-700"
                            }`}
                          >
                            {fb.text}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 align-top whitespace-nowrap">
                        {item.windowOpen ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                            <Clock className="h-3 w-3" />
                            Open
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                            <Clock className="h-3 w-3" />
                            Closed
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {canBulkRetry && item.canRetry && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleRetryOne(item, false)}
                              className="min-h-11 sm:min-h-8 inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              {retryingIds.has(item.id) ? "Retrying" : "Retry"}
                            </button>
                          )}
                          {canBulkRetry &&
                            item.canRetry &&
                            item.recommendAsDocument && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleRetryOne(item, true)}
                                className="min-h-11 sm:min-h-8 inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-100 disabled:opacity-50"
                              >
                                <FileText className="h-3.5 w-3.5" />
                                Retry as Document
                              </button>
                            )}
                          <Link
                            href={`/dashboard/inbox?chat=${encodeURIComponent(
                              item.conversationId
                            )}`}
                            className="min-h-11 sm:min-h-8 inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Open Chat
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Card List */}
          <div className="lg:hidden space-y-3">
            {items.map((item) => {
              const isSelected = selectedIds.has(item.id);
              const isBusy = retryingIds.has(item.id) || bulkRetrying;
              const fb = rowFeedback[item.id];
              return (
                <div
                  key={item.id}
                  className={`rounded-2xl border p-4 space-y-3 bg-white ${
                    isSelected ? "border-emerald-400" : "border-neutral-200"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={!item.canRetry || !canBulkRetry}
                        onChange={() => toggleSelectOne(item.id)}
                        className="mt-1 h-4 w-4 rounded border-neutral-300 text-emerald-600 focus:ring-emerald-500 disabled:opacity-40"
                      />
                      <div>
                        <div className="font-medium text-neutral-900">
                          {item.customerName}
                        </div>
                        <div className="text-xs text-neutral-500 tabular-nums">
                          {item.customerPhone}
                        </div>
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${reasonBadgeClass(
                        item.reasonCategory
                      )}`}
                    >
                      {formatReasonLabel(item.reasonCategory)}
                    </span>
                  </div>

                  <div className="rounded-xl bg-neutral-50 p-3 space-y-1">
                    <div className="text-xs text-neutral-500">
                      {item.isTemplate
                        ? "Template"
                        : item.mediaType || "Text"}{" "}
                      by {item.senderName} at {item.createdAtIst}
                    </div>
                    <p className="text-sm text-neutral-800 break-words">
                      {messagePreviewText(item)}
                    </p>
                  </div>

                  <div className="space-y-1">
                    <p className="text-xs font-medium text-neutral-900">
                      {item.errorCode ? `Code ${item.errorCode}: ` : ""}
                      {item.errorMessage}
                    </p>
                    {item.errorDetails && (
                      <p className="text-xs text-neutral-600">
                        {item.errorDetails}
                      </p>
                    )}
                    {item.retryBlockedReason && (
                      <p className="text-xs text-amber-700">
                        {item.retryBlockedReason}
                      </p>
                    )}
                    {fb && (
                      <p
                        className={`text-xs font-medium ${
                          fb.ok ? "text-emerald-700" : "text-red-700"
                        }`}
                      >
                        {fb.text}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {canBulkRetry && item.canRetry && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRetryOne(item, false)}
                        className="min-h-11 sm:min-h-8 inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {retryingIds.has(item.id) ? "Retrying" : "Retry"}
                      </button>
                    )}
                    {canBulkRetry &&
                      item.canRetry &&
                      item.recommendAsDocument && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleRetryOne(item, true)}
                          className="min-h-11 sm:min-h-8 inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-100 disabled:opacity-50"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          Retry as Document
                        </button>
                      )}
                    <Link
                      href={`/dashboard/inbox?chat=${encodeURIComponent(
                        item.conversationId
                      )}`}
                      className="min-h-11 sm:min-h-8 inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open Chat
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
