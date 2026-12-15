"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertTriangle,
  Copy,
  Download,
  FileCode,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { AiThinkingOrb, ConfirmDialog, TableRowsSkeleton } from "@cc/ui";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import {
  formatBytes,
  type AiLogsResponse,
  type AiTraceLogEntry,
} from "./ai-logs-types";
import { AiLogsKpiStrip } from "./AiLogsKpiStrip";
import { AiLogsFiltersBar } from "./AiLogsFiltersBar";
import { AiLogEntryCard } from "./AiLogEntryCard";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";

const AiLogDetailModal = dynamic(() => import("./AiLogDetailModal"), {
  ssr: false,
});

const EMPTY_ENTRIES: AiTraceLogEntry[] = [];

export function AiLogsClient({
  initialData,
}: {
  initialData?: AiLogsResponse;
}) {
  const queryClient = useQueryClient();
  const [viewMode, setViewMode] = useState<"structured" | "raw">("structured");
  const [websiteFilter, setWebsiteFilter] = useState<string>("ALL");
  const [outcomeFilter, setOutcomeFilter] = useState<string>("ALL");
  const [cacheFilter, setCacheFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [clearing, setClearing] = useState<boolean>(false);
  const [clearError, setClearError] = useState<string>("");
  const [confirmClearOpen, setConfirmClearOpen] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string>("");
  const [inspectedEntry, setInspectedEntry] = useState<AiTraceLogEntry | null>(
    null
  );
  const invalidateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [logsUrlHydrated, setLogsUrlHydrated] = useState(false);
  const logsFromPopstateRef = useRef(false);
  const pendingInspectLogIdRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchQuery]);

  const isDefaultFilters =
    websiteFilter === "ALL" &&
    outcomeFilter === "ALL" &&
    cacheFilter === "ALL" &&
    debouncedSearch.trim() === "";

  const logsQuery = useQuery<AiLogsResponse>({
    queryKey: [
      "ai-logs",
      websiteFilter,
      outcomeFilter,
      cacheFilter,
      debouncedSearch,
    ],
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams({
        website: websiteFilter,
        outcome: outcomeFilter,
        cache: cacheFilter,
        search: debouncedSearch,
        limit: "200",
      });
      const res = await fetch(`/api/dev/ai-logs?${qs.toString()}`, {
        cache: "no-store",
        signal,
      });
      const json: AiLogsResponse = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Could not load ai.logs.");
      }
      return json;
    },
    initialData: isDefaultFilters ? initialData : undefined,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    refetchOnWindowFocus: autoRefresh,
  });

  const rawQuery = useQuery<string>({
    queryKey: ["ai-logs-raw"],
    queryFn: async () => {
      const rawRes = await fetch("/api/dev/ai-logs?format=raw", {
        cache: "no-store",
      });
      if (!rawRes.ok) {
        throw new Error("Could not load raw ai.logs file.");
      }
      return rawRes.text();
    },
    enabled: viewMode === "raw",
    staleTime: 10_000,
  });

  useEffect(() => {
    if (!autoRefresh) return;
    const unsub = subscribeRealtimeEvent("ai:log", () => {
      if (invalidateTimerRef.current) {
        clearTimeout(invalidateTimerRef.current);
      }
      invalidateTimerRef.current = setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: ["ai-logs"] });
        if (viewMode === "raw") {
          void queryClient.invalidateQueries({ queryKey: ["ai-logs-raw"] });
        }
      }, 350);
    });
    return () => {
      unsub();
      if (invalidateTimerRef.current) {
        clearTimeout(invalidateTimerRef.current);
        invalidateTimerRef.current = null;
      }
    };
  }, [autoRefresh, queryClient, viewMode]);

  const data = logsQuery.data ?? null;
  const entries = Array.isArray(data?.entries) ? data.entries : EMPTY_ENTRIES;

  useEffect(() => {
    const sp = getClientSearchParams();
    if (sp.get("view") === "raw") setViewMode("raw");
    const wsParam = sp.get("website")?.trim();
    if (wsParam) setWebsiteFilter(wsParam);
    const outParam = sp.get("outcome")?.trim();
    if (outParam) setOutcomeFilter(outParam);
    const cacheParam = sp.get("cache")?.trim();
    if (cacheParam) setCacheFilter(cacheParam);
    const qParam = sp.get("q");
    if (qParam && qParam.trim()) {
      setSearchQuery(qParam);
      setDebouncedSearch(qParam);
    }
    const logId = sp.get("log")?.trim();
    if (logId) pendingInspectLogIdRef.current = logId;
    setLogsUrlHydrated(true);
  }, []);

  useEffect(() => {
    const logId = pendingInspectLogIdRef.current;
    if (!logId || logsQuery.isLoading) return;
    pendingInspectLogIdRef.current = null;
    const match = entries.find((e) => e.id === logId);
    if (match) {
      setInspectedEntry(match);
    }
  }, [entries, logsQuery.isLoading]);

  usePopstateSync((params) => {
    logsFromPopstateRef.current = true;
    setViewMode(params.get("view") === "raw" ? "raw" : "structured");
    setWebsiteFilter(params.get("website")?.trim() || "ALL");
    setOutcomeFilter(params.get("outcome")?.trim() || "ALL");
    setCacheFilter(params.get("cache")?.trim() || "ALL");
    const qVal = params.get("q") || "";
    setSearchQuery(qVal);
    setDebouncedSearch(qVal);
    const logId = params.get("log")?.trim() || null;
    if (logId) {
      const match = entries.find((e) => e.id === logId) || null;
      setInspectedEntry(match);
    } else {
      pendingInspectLogIdRef.current = null;
      setInspectedEntry(null);
    }
    setTimeout(() => {
      logsFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!logsUrlHydrated || logsFromPopstateRef.current) return;
    syncUrlParams(
      {
        view: viewMode === "raw" ? "raw" : null,
        website: websiteFilter !== "ALL" ? websiteFilter : null,
        outcome: outcomeFilter !== "ALL" ? outcomeFilter : null,
        cache: cacheFilter !== "ALL" ? cacheFilter : null,
        q: debouncedSearch.trim() || null,
      },
      "replace"
    );
  }, [logsUrlHydrated, viewMode, websiteFilter, outcomeFilter, cacheFilter, debouncedSearch]);

  useEffect(() => {
    if (!logsUrlHydrated || logsFromPopstateRef.current) return;
    if (pendingInspectLogIdRef.current) return;
    syncUrlParams(
      { log: inspectedEntry?.id || null },
      inspectedEntry ? "push" : "replace"
    );
  }, [logsUrlHydrated, inspectedEntry]);
  const fullRawFile = rawQuery.data ?? "";
  const loading = logsQuery.isLoading && !data;
  const refreshing = logsQuery.isFetching || rawQuery.isFetching;
  const errorMsg =
    logsQuery.error instanceof Error ? logsQuery.error.message : "";

  async function handleRefresh() {
    await logsQuery.refetch();
    if (viewMode === "raw") {
      await rawQuery.refetch();
    }
  }

  async function handleClearLogs() {
    setClearing(true);
    setClearError("");
    try {
      const res = await fetch("/api/dev/ai-logs", { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setClearError(json?.error || "Could not clear ai.logs.");
        return;
      }
      queryClient.setQueryData(["ai-logs-raw"], "");
      await queryClient.invalidateQueries({ queryKey: ["ai-logs"] });
      setConfirmClearOpen(false);
    } catch {
      setClearError("Network error while clearing ai.logs.");
    } finally {
      setClearing(false);
    }
  }

  const handleCopyText = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(""), 1800);
    } catch {
      // Ignore clipboard errors
    }
  }, []);

  const handleCloseInspect = useCallback(() => {
    setInspectedEntry(null);
  }, []);

  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-5">
      {/* Top Header */}
      <div className="border-b border-neutral-200 pb-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="cc-pill cc-pill-sm text-[11px] font-bold bg-neutral-900 text-white">
              <FileCode className="w-3.5 h-3.5" />
              <span>DEV EXCLUSIVE • ai.logs</span>
            </span>
            {data && (
              <span className="font-mono text-[11.5px] text-neutral-600 bg-neutral-100 px-2 py-0.5 rounded border border-neutral-200">
                {data.filePath} ({formatBytes(data.fileSizeBytes)} •{" "}
                {(data.totalLines ?? 0).toLocaleString()} lines)
              </span>
            )}
          </div>
          <h1 className="text-xl font-bold tracking-tight text-neutral-900">
            Unified Ecosystem AI & Product Lookup Flight Logs
          </h1>
          <p className="text-xs text-neutral-600">
            Live telemetry across WhatsApp Hub (ACRIO), classicconcepts.in, and
            classicedge53.com: questions asked, cache hits/misses, exact products
            looked up, step-by-step execution, and responses returned.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label
            htmlFor="ai-logs-live-tail"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-11 sm:min-h-8 rounded-lg border border-neutral-200 bg-neutral-50 text-xs font-medium text-neutral-700 cursor-pointer"
          >
            <input
              id="ai-logs-live-tail"
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="rounded border-neutral-300 accent-[#008069]"
            />
            Live Tail (Realtime)
          </label>

          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-60"
          >
            {refreshing || logsQuery.isFetching ? (
              <AiThinkingOrb
                state="searching"
                size={20}
                theme="light"
                label="Refreshing AI trace logs"
              />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>{refreshing ? "Scanning..." : "Refresh"}</span>
          </button>

          <a
            href="/api/dev/ai-logs?download=1"
            className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download ai.logs</span>
          </a>

          <button
            type="button"
            onClick={() => setConfirmClearOpen(true)}
            disabled={clearing}
            className="cc-btn cc-btn-sm min-h-11 sm:min-h-8 border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear File</span>
          </button>
        </div>
      </div>

      {(errorMsg || clearError) && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg || clearError}</span>
        </div>
      )}

      {data && (
        <AiLogsKpiStrip data={data} hasActiveFilters={!isDefaultFilters} />
      )}

      <AiLogsFiltersBar
        viewMode={viewMode}
        setViewMode={setViewMode}
        entriesCount={entries.length}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        websiteFilter={websiteFilter}
        setWebsiteFilter={setWebsiteFilter}
        outcomeFilter={outcomeFilter}
        setOutcomeFilter={setOutcomeFilter}
        cacheFilter={cacheFilter}
        setCacheFilter={setCacheFilter}
      />

      {loading ? (
        <div className="bg-white rounded-2xl border border-neutral-200/80 p-5 cc-bubble-surface space-y-4">
          <div className="flex items-center justify-center gap-3 py-2 text-xs font-semibold text-neutral-700">
            <AiThinkingOrb
              state="searching"
              size={64}
              theme="light"
              label="Loading AI trace logs"
            />
            <span>Scanning workspace AI trace logs...</span>
          </div>
          <TableRowsSkeleton rows={7} cols={6} />
        </div>
      ) : viewMode === "raw" ? (
        <div className="bg-neutral-950 text-neutral-100 rounded-xl border border-neutral-800 overflow-hidden">
          <div className="px-3.5 sm:px-4 py-2.5 bg-neutral-900 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs text-emerald-400 break-all min-w-0">
              {data?.filePath || "ai.logs"}
            </span>
            <button
              type="button"
              onClick={() =>
                handleCopyText("raw_file", fullRawFile || data?.rawTail || "")
              }
              className="inline-flex items-center gap-1 px-2.5 py-1 min-h-11 sm:min-h-8 rounded bg-neutral-800 hover:bg-neutral-700 text-[11px] font-medium text-neutral-200 shrink-0 cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              {copiedId === "raw_file" ? "Copied!" : "Copy Raw Log"}
            </button>
          </div>
          <pre className="p-3 sm:p-4 font-mono text-[11.5px] leading-relaxed overflow-x-auto max-h-[72dvh] overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
            {fullRawFile || data?.rawTail || "# No AI logs recorded yet."}
          </pre>
        </div>
      ) : !data || entries.length === 0 ? (
        <div className="bg-white rounded-xl border border-neutral-200 p-10 text-center space-y-2">
          <div className="text-sm font-semibold text-neutral-800">
            No matching AI trace entries yet
          </div>
          <p className="text-xs text-neutral-600 max-w-md mx-auto">
            Trigger any AI concierge chat, smart search, template draft, or
            website enquiry on WhatsApp Hub, classicconcepts.in, or
            classicedge53.com and the complete execution trace will appear here
            instantly.
          </p>
        </div>
      ) : entries.length > 30 ? (
        <VirtualizedAiLogEntries
          entries={entries}
          copiedId={copiedId}
          onCopyText={handleCopyText}
          onInspect={setInspectedEntry}
        />
      ) : (
        <div className="space-y-4">
          {entries.map((entry) => (
            <AiLogEntryCard
              key={entry.id}
              entry={entry}
              isCopied={copiedId === entry.id}
              onCopyText={handleCopyText}
              onInspect={setInspectedEntry}
            />
          ))}
        </div>
      )}

      {inspectedEntry && (
        <AiLogDetailModal
          entry={inspectedEntry}
          copiedId={copiedId}
          onCopy={handleCopyText}
          onClose={handleCloseInspect}
        />
      )}

      <ConfirmDialog
        open={confirmClearOpen}
        title="Clear all workspace AI logs?"
        description="This permanently erases all entries in ai.logs across the workspace and cannot be undone."
        confirmLabel="Clear ai.logs"
        destructive
        holdToConfirm
        busy={clearing}
        onConfirm={() => void handleClearLogs()}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
}

function VirtualizedAiLogEntries({
  entries,
  copiedId,
  onCopyText,
  onInspect,
}: {
  entries: AiTraceLogEntry[];
  copiedId: string;
  onCopyText: (id: string, text: string) => void;
  onInspect: (entry: AiTraceLogEntry) => void;
}) {
  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  const rowVirtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 380,
    overscan: 4,
    getItemKey: (idx) => entries[idx]?.id ?? idx,
  });

  return (
    <div ref={scrollParentRef} className="max-h-[75dvh] overflow-y-auto pr-1">
      <div
        style={{
          height: `${rowVirtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {rowVirtualizer.getVirtualItems().map((virtualRow) => {
          const entry = entries[virtualRow.index];
          if (!entry) return null;
          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={rowVirtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${virtualRow.start}px)`,
              }}
              className="pb-4"
            >
              <AiLogEntryCard
                entry={entry}
                isCopied={copiedId === entry.id}
                onCopyText={onCopyText}
                onInspect={onInspect}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
