"use client";

import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";
import dynamic from "next/dynamic";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, Download, RefreshCw } from "lucide-react";
import {
  CardListSkeleton,
  ElementErrorState,
  StatCardsSkeleton,
  TableRowsSkeleton,
} from "@cc/ui";
import {
  DASHBOARD_STALE_TIME_MS,
  dashboardKeys,
  fetchAnalyticsData,
} from "@/lib/dashboard-queries";
import {
  exportAssignmentLogsCsv,
  type AnalyticsRange,
  type AnalyticsResponse,
} from "./analytics-types";
import { AnalyticsKpiGrid } from "./AnalyticsKpiGrid";

const AnalyticsVolumeCharts = dynamic(() => import("./AnalyticsVolumeCharts"), {
  loading: () => <CardListSkeleton rows={4} />,
});

const AnalyticsPerformanceTables = dynamic(
  () => import("./AnalyticsPerformanceTables"),
  {
    loading: () => <TableRowsSkeleton rows={6} cols={6} />,
  }
);

const AnalyticsBusinessInsights = dynamic(
  () => import("./AnalyticsBusinessInsights"),
  {
    loading: () => <CardListSkeleton rows={4} />,
  }
);

const AnalyticsCategoriesAndAuditLog = dynamic(
  () => import("./AnalyticsCategoriesAndAuditLog"),
  {
    loading: () => <TableRowsSkeleton rows={6} cols={7} />,
  }
);

export function AnalyticsClient({
  initialData,
  isDev = false,
  isClient = false,
}: {
  initialData?: AnalyticsResponse;
  isDev?: boolean;
  isClient?: boolean;
}) {
  const queryClient = useQueryClient();
  const [range, setRange] = useState<AnalyticsRange>("30d");
  const [teamFilter, setTeamFilter] = useState<string>("ALL");
  const [manualRefreshing, setManualRefreshing] = useState<boolean>(false);
  const [manualError, setManualError] = useState<string>("");

  const [logSearch, setLogSearch] = useState<string>("");
  const deferredLogSearch = useDeferredValue(logSearch);
  const [debouncedLogSearch, setDebouncedLogSearch] = useState<string>("");
  const [outcomeFilter, setOutcomeFilter] = useState<string>("ALL");
  const analyticsUrlHydratedRef = useRef(false);
  const analyticsFromPopstateRef = useRef(false);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedLogSearch(logSearch);
    }, 250);
    return () => window.clearTimeout(t);
  }, [logSearch]);

  useEffect(() => {
    const sp = getClientSearchParams();
    const r = (sp.get("range") || "").toLowerCase();
    if (r === "today" || r === "7d" || r === "30d" || r === "90d" || r === "all") {
      setRange(r as AnalyticsRange);
    }
    const tm = sp.get("team");
    if (tm && tm.trim()) setTeamFilter(tm.trim());
    const oc = sp.get("outcome");
    if (oc && oc.trim()) setOutcomeFilter(oc.trim());
    const qParam = sp.get("q");
    if (qParam && qParam.trim()) {
      setLogSearch(qParam);
      setDebouncedLogSearch(qParam);
    }
    analyticsUrlHydratedRef.current = true;
  }, []);

  usePopstateSync((params) => {
    analyticsFromPopstateRef.current = true;
    const r = (params.get("range") || "").toLowerCase();
    setRange(
      r === "today" || r === "7d" || r === "30d" || r === "90d" || r === "all"
        ? (r as AnalyticsRange)
        : "30d"
    );
    setTeamFilter(params.get("team")?.trim() || "ALL");
    setOutcomeFilter(params.get("outcome")?.trim() || "ALL");
    const qVal = params.get("q") || "";
    setLogSearch(qVal);
    setDebouncedLogSearch(qVal);
    setTimeout(() => {
      analyticsFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!analyticsUrlHydratedRef.current || analyticsFromPopstateRef.current) return;
    syncUrlParams(
      {
        range: range !== "30d" ? range : null,
        team: teamFilter !== "ALL" ? teamFilter : null,
        outcome: outcomeFilter !== "ALL" ? outcomeFilter : null,
        q: debouncedLogSearch.trim() || null,
      },
      "replace"
    );
  }, [range, teamFilter, outcomeFilter, debouncedLogSearch]);

  const analyticsQuery = useQuery<AnalyticsResponse, Error>({
    queryKey: dashboardKeys.analytics(range, teamFilter),
    queryFn: () => fetchAnalyticsData(range, teamFilter, false),
    initialData:
      range === "30d" && teamFilter === "ALL" ? initialData : undefined,
    placeholderData: keepPreviousData,
    staleTime: DASHBOARD_STALE_TIME_MS,
  });

  const data = analyticsQuery.data ?? null;
  const loading = analyticsQuery.isPending && !analyticsQuery.data;
  const refreshing = analyticsQuery.isFetching || manualRefreshing;
  const error = manualError || analyticsQuery.error?.message || "";

  const loadAnalytics = useCallback(
    async (manual = false) => {
      setManualError("");
      if (!manual) {
        await analyticsQuery.refetch();
        return;
      }
      setManualRefreshing(true);
      try {
        const fresh = await fetchAnalyticsData(range, teamFilter, true);
        queryClient.setQueryData(
          dashboardKeys.analytics(range, teamFilter),
          fresh
        );
      } catch (err) {
        setManualError(
          err instanceof Error
            ? err.message
            : "Network error while loading analytics. Will retry automatically."
        );
      } finally {
        setManualRefreshing(false);
      }
    },
    [analyticsQuery, queryClient, range, teamFilter]
  );

  const filteredLogs = useMemo(() => {
    const list = data?.assignmentLogs || [];
    const q = deferredLogSearch.trim().toLowerCase();
    return list.filter((item) => {
      if (outcomeFilter !== "ALL") {
        if (outcomeFilter === "SYSTEM" && item.toStaffId !== "ACRIO") return false;
        if (outcomeFilter === "HUMAN" && item.toStaffId === "ACRIO") return false;
        if (
          outcomeFilter !== "SYSTEM" &&
          outcomeFilter !== "HUMAN" &&
          item.outcome !== outcomeFilter
        ) {
          return false;
        }
      }
      if (q) {
        const hay = `${item.customerName} ${item.customerPhone} ${item.toStaffName} ${item.toTeamName} ${item.assignedByName} ${item.reason} ${item.escalationLevel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, deferredLogSearch, outcomeFilter]);

  return (
    <div className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-5 sm:space-y-6 bg-neutral-50 text-neutral-900">
      <div className="border-b border-neutral-200 pb-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-[#e8f5f0] text-[#008069] flex items-center justify-center shrink-0">
            <BarChart3 className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-[#111b21] flex items-center gap-2">
              <span>Reports &amp; Team Performance</span>
            </h1>
            <p className="text-[13px] leading-relaxed text-[#54656f] mt-0.5">
              Review reply speeds, team assignments, ACRIO auto-replies, message delivery, and order revenue.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap max-w-full rounded-md bg-neutral-100 p-0.5 border border-neutral-200">
            {(
              [
                { id: "today", label: "Today" },
                { id: "7d", label: "7 Days" },
                { id: "30d", label: "30 Days" },
                { id: "90d", label: "90 Days" },
                { id: "all", label: "All Time" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                className={`min-h-11 sm:min-h-8 px-2.5 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors ${
                  range === opt.id
                    ? "bg-white text-neutral-900 shadow-2xs"
                    : "text-neutral-600 hover:text-neutral-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {data && data.teams.length > 0 && (
            <select
              aria-label="Filter by team"
              value={teamFilter}
              onChange={(e) => setTeamFilter(e.target.value)}
              className="min-h-11 sm:min-h-8 px-3 py-1.5 rounded-md border border-neutral-300 bg-white text-xs font-medium text-neutral-800"
            >
              <option value="ALL">All Teams &amp; ACRIO</option>
              {data.teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => void loadAnalytics(true)}
            disabled={loading || refreshing}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>

          {!isClient && (
            <button
              type="button"
              onClick={() => data && exportAssignmentLogsCsv(filteredLogs, range)}
              disabled={!data}
              className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <ElementErrorState
          title="Could not load analytics data"
          message={error}
          onRetry={() => void loadAnalytics(true)}
          retrying={loading || refreshing}
        />
      )}

      {loading && !data ? (
        <div className="space-y-6">
          <StatCardsSkeleton count={4} />
          <StatCardsSkeleton count={4} />
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-7">
              <CardListSkeleton rows={4} />
            </div>
            <div className="xl:col-span-5">
              <CardListSkeleton rows={4} />
            </div>
          </div>
          <TableRowsSkeleton rows={6} cols={6} />
        </div>
      ) : data ? (
        <>
          <AnalyticsKpiGrid data={data} isDev={isDev} />
          <AnalyticsVolumeCharts data={data} />
          <AnalyticsBusinessInsights data={data} isClient={isClient} />
          <AnalyticsPerformanceTables data={data} />
          <AnalyticsCategoriesAndAuditLog
            data={data}
            isClient={isClient}
            filteredLogs={filteredLogs}
            logSearch={logSearch}
            onLogSearchChange={setLogSearch}
            outcomeFilter={outcomeFilter}
            onOutcomeFilterChange={setOutcomeFilter}
          />
        </>
      ) : null}
    </div>
  );
}
