"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  PhoneIncoming,
  RefreshCw,
  Search,
  Settings2,
  X,
} from "lucide-react";
import type { JustdialLeadRecord, JustdialLeadsStats, JustdialLeadStatus } from "@cc/database";
import { ElementErrorState } from "@cc/ui";
import {
  DASHBOARD_STALE_TIME_MS,
  dashboardKeys,
  fetchJustdialData,
  type JustdialQueryData,
} from "@/lib/dashboard-queries";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import { JustdialLeadListPane } from "./JustdialLeadListPane";
import { JustdialLeadDetailPane } from "./JustdialLeadDetailPane";

const JustdialApiGuidePanel = dynamic(
  () =>
    import("./JustdialApiGuidePanel").then((m) => m.JustdialApiGuidePanel),
  { ssr: false }
);

interface StaffOption {
  id: string;
  name: string;
  role: string;
}

interface IntegrationInfo {
  endpointUrl: string;
  guidePdfUrl: string;
  feedbackEmail: string;
}

const STATUS_OPTIONS: JustdialLeadStatus[] = [
  "New",
  "Contacted",
  "Quoted",
  "Converted",
  "Closed",
];

export function JustdialClient({
  currentUserId,
  currentUserRole,
  initialLeads,
  initialStats,
  staffList,
  canManageApi,
  integration,
}: {
  currentUserId: string;
  currentUserRole: string;
  initialLeads: JustdialLeadRecord[];
  initialStats: JustdialLeadsStats;
  staffList: StaffOption[];
  canManageApi: boolean;
  integration: IntegrationInfo;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const isDev = currentUserRole === "DEV";

  const justdialQuery = useQuery<JustdialQueryData, Error>({
    queryKey: dashboardKeys.justdial,
    queryFn: fetchJustdialData,
    initialData: { leads: initialLeads, stats: initialStats },
    staleTime: DASHBOARD_STALE_TIME_MS,
  });
  const refetchLeads = justdialQuery.refetch;
  const leads = justdialQuery.data.leads;
  const stats = justdialQuery.data.stats;
  const [statusFilter, setStatusFilter] = useState<"ALL" | JustdialLeadStatus>("ALL");
  const [dndOnly, setDndOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(
    initialLeads[0]?.id ?? null
  );
  const [mobileShowDetail, setMobileShowDetail] = useState<boolean>(false);
  const pendingLeadIdRef = useRef<string | null>(null);
  const [showApiGuide, setShowApiGuide] = useState(initialLeads.length === 0 && canManageApi);
  const syncing = justdialQuery.isFetching;
  const loadError = justdialQuery.error?.message ?? null;
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState("");
  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );
  const jdUrlHydratedRef = useRef(false);
  const jdFromPopstateRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const canDeleteLead =
    ["DEV", "SUPERADMIN", "ADMIN"].includes(currentUserRole);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const loadLeads = useCallback(
    async (_withSpinner = false) => {
      await refetchLeads();
    },
    [refetchLeads]
  );

  useEffect(() => {
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeRealtimeEvent("justdial:updated", () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        void queryClient.invalidateQueries({
          queryKey: dashboardKeys.justdial,
        });
      }, 600);
    });
    return () => {
      if (debounce) clearTimeout(debounce);
      unsub();
    };
  }, [queryClient]);

  const filteredLeads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return leads.filter((l) => {
      if (statusFilter !== "ALL" && l.status !== statusFilter) return false;
      if (dndOnly && l.dncmobile !== 1 && l.dncphone !== 1) return false;
      if (q) {
        const hay = [
          l.leadid,
          l.prefix,
          l.name,
          l.mobile,
          l.phone,
          l.email,
          l.company,
          l.category,
          l.city,
          l.area,
          l.brancharea,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [leads, statusFilter, dndOnly, searchQuery]);

  const selectedLead = useMemo(() => {
    return (
      filteredLeads.find((l) => l.id === selectedId) ||
      filteredLeads[0] ||
      null
    );
  }, [filteredLeads, selectedId]);

  useEffect(() => {
    const sp = getClientSearchParams();
    const st = sp.get("status");
    if (
      st === "New" ||
      st === "Contacted" ||
      st === "Quoted" ||
      st === "Converted" ||
      st === "Closed"
    ) {
      setStatusFilter(st);
    }
    const qParam = sp.get("q");
    if (qParam && qParam.trim()) {
      setSearchQuery(qParam);
    }
    if (sp.get("dnd") === "1") {
      setDndOnly(true);
    }
    const leadParam = sp.get("lead")?.trim();
    if (leadParam) {
      pendingLeadIdRef.current = leadParam;
      if (initialLeads.some((l) => l.id === leadParam)) {
        pendingLeadIdRef.current = null;
        setSelectedId(leadParam);
        setMobileShowDetail(true);
      }
    }
    if (sp.get("pane") === "detail") {
      setMobileShowDetail(true);
    }
    jdUrlHydratedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  usePopstateSync((params) => {
    jdFromPopstateRef.current = true;
    const st = params.get("status");
    setStatusFilter(
      st === "New" ||
        st === "Contacted" ||
        st === "Quoted" ||
        st === "Converted" ||
        st === "Closed"
        ? st
        : "ALL"
    );
    setDndOnly(params.get("dnd") === "1");
    setSearchQuery(params.get("q") || "");
    const leadId = params.get("lead")?.trim();
    if (leadId) {
      setSelectedId(leadId);
    } else {
      setSelectedId(null);
    }
    setMobileShowDetail(params.get("pane") === "detail");
    setTimeout(() => {
      jdFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!jdUrlHydratedRef.current || jdFromPopstateRef.current) return;
    syncUrlParams(
      {
        status: statusFilter !== "ALL" ? statusFilter : null,
        dnd: dndOnly ? "1" : null,
      },
      "replace"
    );
  }, [statusFilter, dndOnly]);

  useEffect(() => {
    if (!jdUrlHydratedRef.current || jdFromPopstateRef.current) return;
    const timer = window.setTimeout(() => {
      syncUrlParams({ q: searchQuery.trim() || null }, "replace");
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    const reqLead = pendingLeadIdRef.current;
    if (reqLead && leads.some((l) => l.id === reqLead)) {
      pendingLeadIdRef.current = null;
      setSelectedId(reqLead);
      setMobileShowDetail(true);
    }
  }, [leads]);

  const handleCopy = useCallback((key: string, val: string) => {
    void navigator.clipboard?.writeText(val);
    setCopiedKey(key);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? "" : prev));
      copyTimerRef.current = null;
    }, 2200);
  }, []);

  const postJustdialAction = useCallback(
    async (
      payload: Record<string, unknown>,
      busyKey: string,
      successMsg?: string
    ): Promise<Record<string, unknown>> => {
      setBusyAction(busyKey);
      setBanner(null);
      try {
        const res = await fetch("/api/justdial", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
          setBanner({
            type: "error",
            text: data?.error || "Could not update Justdial lead.",
          });
          return data;
        }
        if (data.lead) {
          const updated: JustdialLeadRecord = data.lead;
          queryClient.setQueryData<JustdialQueryData>(
            dashboardKeys.justdial,
            (prev) => {
              if (!prev) return prev;
              const exists = prev.leads.some((l) => l.id === updated.id);
              return {
                ...prev,
                leads: exists
                  ? prev.leads.map((l) => (l.id === updated.id ? updated : l))
                  : [updated, ...prev.leads],
              };
            }
          );
          setSelectedId(updated.id);
        }
        if (payload.action === "delete") {
          setMobileShowDetail(false);
        }
        if (successMsg) {
          setBanner({ type: "success", text: successMsg });
        }
        void loadLeads(false);
        return data;
      } catch {
        setBanner({
          type: "error",
          text: "Network error while updating Justdial lead. Please try again.",
        });
        return { ok: false };
      } finally {
        setBusyAction(null);
      }
    },
    [loadLeads, queryClient]
  );

  const handleSelectLead = useCallback((leadId: string) => {
    setSelectedId(leadId);
    setMobileShowDetail(true);
    syncUrlParams(
      {
        lead: leadId,
        pane:
          typeof window !== "undefined" && window.innerWidth < 1024
            ? "detail"
            : null,
      },
      "push"
    );
  }, []);

  const handleMobileBack = useCallback(() => {
    setMobileShowDetail(false);
    setSelectedId(null);
    syncUrlParams({ lead: null, pane: null }, "replace");
  }, []);

  const handleNavigateToChat = useCallback(
    (conversationId: string) => {
      router.push(`/dashboard/inbox?chat=${encodeURIComponent(conversationId)}`);
    },
    [router]
  );

  const kpiCards = [
    {
      id: "ALL",
      label: "All Leads",
      value: stats.total,
      active: statusFilter === "ALL" && !dndOnly,
      onClick: () => {
        setStatusFilter("ALL");
        setDndOnly(false);
      },
    },
    {
      id: "New",
      label: "New",
      value: stats.newCount,
      active: statusFilter === "New" && !dndOnly,
      onClick: () => {
        setDndOnly(false);
        setStatusFilter(statusFilter === "New" ? "ALL" : "New");
      },
    },
    {
      id: "Contacted",
      label: "Contacted",
      value: stats.contactedCount,
      active: statusFilter === "Contacted" && !dndOnly,
      onClick: () => {
        setDndOnly(false);
        setStatusFilter(statusFilter === "Contacted" ? "ALL" : "Contacted");
      },
    },
    {
      id: "Converted",
      label: "Converted",
      value: stats.convertedCount,
      active: statusFilter === "Converted" && !dndOnly,
      onClick: () => {
        setDndOnly(false);
        setStatusFilter(statusFilter === "Converted" ? "ALL" : "Converted");
      },
    },
    {
      id: "DND",
      label: "DND Flagged",
      value: stats.dndCount,
      active: dndOnly,
      onClick: () => {
        setStatusFilter("ALL");
        setDndOnly((v) => !v);
      },
    },
  ];

  return (
    <div className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-5 bg-neutral-50 text-neutral-900">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-200 pb-4">
        <div className="flex items-start gap-2.5">
          <span className="w-9 h-9 rounded-xl bg-[#e8f5f0] text-[#008069] flex items-center justify-center shrink-0">
            <PhoneIncoming className="w-5 h-5" />
          </span>
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-neutral-900">
              Justdial Leads Desk
            </h1>
            {isDev ? (
              <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
                Live Justdial caller enquiries arriving via{" "}
                <code className="font-mono text-neutral-800 font-semibold">
                  api.ccapl.cc/v1/justdial/leads
                </code>
                . Claim, assign, call, or start a WhatsApp follow-up in one click.
              </p>
            ) : (
              <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
                Live Justdial caller enquiries. Claim, assign, call, or start a WhatsApp follow-up in one click.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManageApi && (
            <>
              <a
                href={integration.guidePdfUrl}
                target="_blank"
                rel="noreferrer"
                download="Classic-Concepts-Justdial-Leads-API-Guide.pdf"
                className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#008069]" />
                <span>{isDev ? "Justdial API Guide PDF" : "Setup Guide (PDF)"}</span>
              </a>
              <button
                type="button"
                onClick={() => setShowApiGuide((v) => !v)}
                className={`cc-btn cc-btn-sm min-h-[44px] sm:min-h-0 cursor-pointer ${
                  showApiGuide ? "cc-btn-primary" : "cc-btn-secondary"
                }`}
              >
                <Settings2 className="w-3.5 h-3.5" />
                <span>
                  {isDev
                    ? showApiGuide
                      ? "Hide API Setup"
                      : "API Setup"
                    : showApiGuide
                    ? "Hide Setup"
                    : "Justdial Setup"}
                </span>
              </button>
            </>
          )}
          <button
            type="button"
            disabled={syncing}
            onClick={() => void loadLeads(true)}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#008069] ${syncing ? "animate-spin" : ""}`} />
            <span>{syncing ? "Refreshing..." : "Refresh"}</span>
          </button>
        </div>
      </div>

      {loadError && (
        <ElementErrorState
          title="Could not load Justdial leads"
          message={loadError}
          onRetry={() => void loadLeads(true)}
          retrying={syncing}
        />
      )}

      {canManageApi && showApiGuide && (
        <JustdialApiGuidePanel
          integration={integration}
          copiedKey={copiedKey}
          testingLead={busyAction === "send_test_lead"}
          isDev={isDev}
          onCopy={handleCopy}
          onSendTestLead={() =>
            void postJustdialAction(
              { action: "send_test_lead" },
              "send_test_lead",
              "Sample Justdial lead added to this list."
            )
          }
        />
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {kpiCards.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={c.active}
            onClick={c.onClick}
            className={`cc-card-surface cc-press text-left p-3.5 rounded-xl cursor-pointer transition-colors ${
              c.active
                ? "bg-[#e8f5f0] text-[#008069] ring-1 ring-[#008069]"
                : "bg-white text-neutral-800 hover:bg-neutral-50/70"
            }`}
          >
            <div className="text-xs font-medium text-neutral-600 truncate">
              {c.label}
            </div>
            <div className="metric-value text-2xl font-bold mt-1 tabular-nums">
              {c.value}
            </div>
          </button>
        ))}
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white rounded-xl border border-neutral-200 px-3.5 py-2.5 shadow-2xs flex flex-wrap items-center justify-between gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            aria-label="Search Justdial leads"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by caller name, phone, category, company, city, or Lead ID..."
            className="w-full min-h-[44px] sm:min-h-0 pl-9 pr-11 sm:pr-9 py-1.5 rounded-full bg-[#f0f2f5] text-xs sm:text-[13px] text-neutral-900 placeholder:text-neutral-500 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069] transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-0.5 sm:right-2 top-1/2 -translate-y-1/2 w-11 h-11 sm:w-7 sm:h-7 flex items-center justify-center rounded-full text-neutral-500 hover:text-neutral-800 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(["ALL", ...STATUS_OPTIONS] as const).map((st) => (
            <button
              key={st}
              type="button"
              aria-pressed={statusFilter === st}
              onClick={() => setStatusFilter(st)}
              className={`cc-btn cc-btn-sm min-h-[44px] sm:min-h-0 cursor-pointer ${
                statusFilter === st ? "cc-btn-primary" : "cc-btn-secondary"
              }`}
            >
              {st === "ALL" ? "All Statuses" : st}
            </button>
          ))}
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-xl px-3.5 py-2.5 text-xs font-medium flex items-center justify-between gap-2 ${
            banner.type === "success"
              ? "bg-emerald-50 border border-emerald-200 text-emerald-900"
              : "bg-rose-50 border border-rose-200 text-rose-900"
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={() => setBanner(null)}
            className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1 hover:opacity-70 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Split Master-Detail View */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <JustdialLeadListPane
          leads={filteredLeads}
          selectedLeadId={selectedLead?.id ?? null}
          todayCount={stats.todayCount}
          mobileShowDetail={mobileShowDetail}
          isDev={isDev}
          onSelectLead={handleSelectLead}
        />

        <JustdialLeadDetailPane
          selectedLead={selectedLead}
          mobileShowDetail={mobileShowDetail}
          currentUserId={currentUserId}
          isDev={isDev}
          canDeleteLead={canDeleteLead}
          busyAction={busyAction}
          staffList={staffList}
          onMobileBack={handleMobileBack}
          onPostAction={postJustdialAction}
          onNavigateToChat={handleNavigateToChat}
        />
      </div>
    </div>
  );
}
