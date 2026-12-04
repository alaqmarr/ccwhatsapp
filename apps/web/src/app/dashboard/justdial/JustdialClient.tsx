"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Mail,
  MapPin,
  Phone,
  PhoneIncoming,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import type { JustdialLeadRecord, JustdialLeadsStats, JustdialLeadStatus } from "@cc/database";
import { WhatsAppLogoIcon, formatDateTimeIst } from "@cc/ui";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import { JustdialApiGuidePanel } from "./JustdialApiGuidePanel";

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

function getStatusBadgeClass(status: JustdialLeadStatus): string {
  switch (status) {
    case "New":
      return "bg-amber-100 text-amber-900 border border-amber-200";
    case "Contacted":
      return "bg-sky-100 text-sky-900 border border-sky-200";
    case "Quoted":
      return "bg-teal-100 text-teal-900 border border-teal-200";
    case "Converted":
      return "bg-emerald-100 text-emerald-900 border border-emerald-200";
    case "Closed":
      return "bg-neutral-200 text-neutral-700 border border-neutral-300";
  }
}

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
  const searchParams = useSearchParams();
  const requestedLeadId = searchParams.get("lead");

  const [leads, setLeads] = useState<JustdialLeadRecord[]>(initialLeads);
  const [stats, setStats] = useState<JustdialLeadsStats>(initialStats);
  const [statusFilter, setStatusFilter] = useState<"ALL" | JustdialLeadStatus>("ALL");
  const [dndOnly, setDndOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(
    requestedLeadId && initialLeads.some((l) => l.id === requestedLeadId)
      ? requestedLeadId
      : initialLeads[0]?.id ?? null
  );
  const [showApiGuide, setShowApiGuide] = useState(initialLeads.length === 0 && canManageApi);
  const [syncing, setSyncing] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState("");
  const [copiedKey, setCopiedKey] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const canDeleteLead =
    ["DEV", "SUPERADMIN", "ADMIN"].includes(currentUserRole);

  const loadLeads = useCallback(async (withSpinner = false) => {
    if (withSpinner) setSyncing(true);
    try {
      const res = await fetch("/api/justdial?limit=300", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) {
        const list: JustdialLeadRecord[] = Array.isArray(data.leads)
          ? data.leads
          : [];
        setLeads(list);
        if (data.stats) setStats(data.stats);
        setSelectedId((prev) => {
          if (prev && list.some((l) => l.id === prev)) return prev;
          return list[0]?.id || null;
        });
      }
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    const unsub = subscribeRealtimeEvent("justdial:updated", () => {
      void loadLeads(false);
    });
    return () => unsub();
  }, [loadLeads]);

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
    setNotesDraft(selectedLead?.notes || "");
    setConfirmDeleteId(null);
  }, [selectedLead?.id, selectedLead?.notes]);

  useEffect(() => {
    if (requestedLeadId && leads.some((l) => l.id === requestedLeadId)) {
      setSelectedId(requestedLeadId);
    }
  }, [requestedLeadId, leads]);

  const handleCopy = (key: string, val: string) => {
    void navigator.clipboard?.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? "" : prev)), 2200);
  };

  async function postJustdialAction(
    payload: Record<string, unknown>,
    busyKey: string,
    successMsg?: string
  ) {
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
        setLeads((prev) => {
          const exists = prev.some((l) => l.id === updated.id);
          return exists
            ? prev.map((l) => (l.id === updated.id ? updated : l))
            : [updated, ...prev];
        });
        setSelectedId(updated.id);
      }
      if (successMsg) {
        setBanner({ type: "success", text: successMsg });
      }
      void loadLeads(false);
      return data;
    } finally {
      setBusyAction(null);
    }
  }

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
    <div className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-5">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-neutral-200 p-4 sm:p-5 shadow-2xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="w-9 h-9 rounded-xl bg-[#008069] text-white flex items-center justify-center shrink-0">
            <PhoneIncoming className="w-5 h-5" />
          </span>
          <div>
            <h1 className="font-display text-lg sm:text-xl font-bold text-slate-900">
              Justdial Leads Desk
            </h1>
            <p className="text-xs text-slate-500">
              Live Justdial caller enquiries arriving via{" "}
              <code className="font-mono text-slate-700 font-semibold">
                api.ccapl.cc/v1/justdial/leads
              </code>
              . Claim, assign, call, or start a WhatsApp follow-up in one click.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={integration.guidePdfUrl}
            target="_blank"
            rel="noreferrer"
            download="Classic-Concepts-Justdial-Leads-API-Guide.pdf"
            className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#008069]" />
            <span>Justdial API Guide PDF</span>
          </a>
          {canManageApi && (
            <button
              type="button"
              onClick={() => setShowApiGuide((v) => !v)}
              className={`cc-btn cc-btn-sm cursor-pointer ${
                showApiGuide ? "cc-btn-primary" : "cc-btn-secondary"
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>{showApiGuide ? "Hide API Setup" : "API Setup"}</span>
            </button>
          )}
          <button
            type="button"
            disabled={syncing}
            onClick={() => void loadLeads(true)}
            className="cc-btn cc-btn-sm bg-slate-900 hover:bg-slate-800 text-white cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            <span>{syncing ? "Refreshing..." : "Refresh"}</span>
          </button>
        </div>
      </div>

      {canManageApi && showApiGuide && (
        <JustdialApiGuidePanel
          integration={integration}
          copiedKey={copiedKey}
          testingLead={busyAction === "send_test_lead"}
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
            onClick={c.onClick}
            className={`cc-card-surface cc-press text-left p-3.5 rounded-xl cursor-pointer transition-colors ${
              c.active
                ? "bg-[#e8f5f0] text-[#008069] ring-1 ring-[#008069]"
                : "bg-white text-slate-800 hover:bg-neutral-50/70"
            }`}
          >
            <div className="text-xs font-medium text-slate-500 truncate">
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
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by caller name, phone, category, company, city, or Lead ID..."
            className="w-full pl-9 pr-8 py-1.5 rounded-full bg-[#f0f2f5] text-xs sm:text-[13px] text-slate-900 placeholder:text-slate-500 focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#00a884]/40 transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full text-slate-400 hover:text-slate-700 cursor-pointer"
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
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 rounded-full text-xs font-semibold cursor-pointer transition-colors ${
                statusFilter === st
                  ? "bg-[#008069] text-white"
                  : "bg-neutral-100 text-slate-700 hover:bg-neutral-200"
              }`}
            >
              {st === "ALL" ? "All Statuses" : st}
            </button>
          ))}
        </div>
      </div>

      {/* Split Master-Detail View */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left List */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-neutral-200 cc-bubble-surface overflow-hidden">
          <div className="px-4 py-3 border-b border-neutral-200 bg-neutral-50/80 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-700">
              Showing {filteredLeads.length} Justdial Lead
              {filteredLeads.length === 1 ? "" : "s"}
            </span>
            <span className="text-[11px] font-medium text-slate-500">
              Today: {stats.todayCount}
            </span>
          </div>

          {filteredLeads.length === 0 ? (
            <div className="p-10 text-center text-slate-500 space-y-2">
              <PhoneIncoming className="w-8 h-8 mx-auto text-slate-300" />
              <div className="text-sm font-semibold text-slate-700">
                No matching Justdial leads
              </div>
              <p className="text-xs text-slate-500">
                New caller enquiries sent by Justdial to{" "}
                <code className="font-mono">api.ccapl.cc/v1/justdial/leads</code>{" "}
                will appear here immediately.
              </p>
            </div>
          ) : (
            <div className="max-h-[72vh] overflow-y-auto divide-y divide-neutral-100">
              {filteredLeads.map((lead) => {
                const isSelected = selectedLead?.id === lead.id;
                const displayName =
                  [lead.prefix, lead.name].filter(Boolean).join(" ").trim() ||
                  lead.company ||
                  lead.mobile ||
                  lead.leadid;
                const isDnd = lead.dncmobile === 1 || lead.dncphone === 1;
                return (
                  <button
                    key={lead.id}
                    type="button"
                    onClick={() => setSelectedId(lead.id)}
                    className={`w-full text-left p-4 transition-colors block cursor-pointer ${
                      isSelected
                        ? "bg-emerald-50/70 border-l-4 border-l-[#008069]"
                        : "hover:bg-neutral-50"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                      <span className="text-sm font-bold text-slate-900 truncate">
                        {displayName}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isDnd && (
                          <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200 text-[10px] font-bold">
                            DND
                          </span>
                        )}
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${getStatusBadgeClass(
                            lead.status
                          )}`}
                        >
                          {lead.status}
                        </span>
                      </div>
                    </div>

                    {lead.category && (
                      <div className="text-xs font-semibold text-[#008069] truncate">
                        {lead.category}
                      </div>
                    )}

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-slate-600">
                      {(lead.mobile || lead.phone) && (
                        <span className="font-mono">{lead.mobile || lead.phone}</span>
                      )}
                      {lead.company && (
                        <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
                          <Building2 className="w-3 h-3 shrink-0 text-slate-400" />
                          <span className="truncate">{lead.company}</span>
                        </span>
                      )}
                      {(lead.area || lead.city) && (
                        <span className="inline-flex items-center gap-1 truncate">
                          <MapPin className="w-3 h-3 shrink-0 text-slate-400" />
                          <span>
                            {[lead.area, lead.city].filter(Boolean).join(", ")}
                          </span>
                        </span>
                      )}
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="font-mono">{lead.leadid}</span>
                      <div className="flex items-center gap-2">
                        {(lead.assignedStaffName || lead.claimedByName) && (
                          <span className="px-2 py-0.5 rounded-full bg-neutral-100 text-slate-700 font-medium">
                            {lead.assignedStaffName || lead.claimedByName}
                          </span>
                        )}
                        <span>{formatDateTimeIst(lead.receivedAt)}</span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Detail Panel */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-neutral-200 cc-bubble-surface overflow-hidden">
          {!selectedLead ? (
            <div className="p-12 text-center text-slate-400 space-y-2">
              <PhoneIncoming className="w-10 h-10 mx-auto opacity-40" />
              <div className="text-sm font-semibold text-slate-600">
                Select a Justdial lead from the left to view full caller details
              </div>
            </div>
          ) : (
            <div className="p-5 sm:p-6 space-y-5">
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
                    onClick={() => setBanner(null)}
                    className="p-0.5 hover:opacity-70 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Top Summary */}
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-neutral-200">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-full bg-[#e8f5f0] border border-[#008069]/30 text-[#008069] text-xs font-bold">
                      Justdial {selectedLead.leadtype || "Lead"}
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${getStatusBadgeClass(
                        selectedLead.status
                      )}`}
                    >
                      {selectedLead.status}
                    </span>
                    {selectedLead.claimedByName && (
                      <span className="px-2.5 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-sky-800 text-xs font-semibold">
                        Claimed by {selectedLead.claimedByName}
                      </span>
                    )}
                  </div>

                  <h2 className="text-xl font-bold text-slate-900">
                    {[selectedLead.prefix, selectedLead.name]
                      .filter(Boolean)
                      .join(" ")
                      .trim() ||
                      selectedLead.company ||
                      "Justdial Caller"}
                  </h2>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                    <span className="font-mono text-slate-700 font-semibold">
                      Lead ID: {selectedLead.leadid}
                    </span>
                    <span>
                      Received {formatDateTimeIst(selectedLead.receivedAt)} via{" "}
                      {selectedLead.requestMethod}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction === "claim"}
                    onClick={() =>
                      void postJustdialAction(
                        {
                          action:
                            selectedLead.claimedById === currentUserId
                              ? "unclaim"
                              : "claim",
                          id: selectedLead.id,
                        },
                        "claim"
                      )
                    }
                    className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer disabled:opacity-50"
                  >
                    <UserCheck className="w-3.5 h-3.5 text-[#008069]" />
                    <span>
                      {selectedLead.claimedById === currentUserId
                        ? "Release Claim"
                        : "Claim Lead"}
                    </span>
                  </button>

                  {selectedLead.conversationId ? (
                    <Link
                      href={`/dashboard/inbox?chat=${encodeURIComponent(
                        selectedLead.conversationId
                      )}`}
                      className="cc-btn cc-btn-sm cc-btn-primary"
                    >
                      <WhatsAppLogoIcon size={14} />
                      <span>Open WhatsApp Chat</span>
                      <ExternalLink className="w-3 h-3" />
                    </Link>
                  ) : (
                    (selectedLead.normalizedPhone ||
                      selectedLead.mobile ||
                      selectedLead.phone) && (
                      <button
                        type="button"
                        disabled={busyAction === "chat"}
                        onClick={async () => {
                          const res = await postJustdialAction(
                            {
                              action: "start_whatsapp_chat",
                              id: selectedLead.id,
                            },
                            "chat"
                          );
                          if (res?.ok && res.conversationId) {
                            router.push(
                              `/dashboard/inbox?chat=${encodeURIComponent(
                                res.conversationId
                              )}`
                            );
                          }
                        }}
                        className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
                      >
                        <WhatsAppLogoIcon size={14} />
                        <span>
                          {busyAction === "chat"
                            ? "Opening Chat..."
                            : "Open in WhatsApp Chat"}
                        </span>
                      </button>
                    )
                  )}
                </div>
              </div>

              {/* DND Compliance Banner */}
              {(selectedLead.dncmobile === 1 || selectedLead.dncphone === 1) && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-rose-900">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">DND Flag Active</div>
                    <p className="mt-0.5">
                      Justdial marked{" "}
                      {selectedLead.dncmobile === 1 && selectedLead.dncphone === 1
                        ? "both mobile and landline"
                        : selectedLead.dncmobile === 1
                        ? "mobile number"
                        : "landline number"}{" "}
                      as DND (Do Not Disturb). This contact has been kept out of bulk marketing lists automatically. Only follow up directly on their active enquiry.
                    </p>
                  </div>
                </div>
              )}

              {/* Primary Contact & Category Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3 space-y-1">
                  <div className="text-[11px] font-semibold text-slate-500">
                    Searched Category
                  </div>
                  <div className="text-sm font-bold text-[#008069]">
                    {selectedLead.category || "Not specified"}
                  </div>
                </div>

                <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3 space-y-1">
                  <div className="text-[11px] font-semibold text-slate-500">
                    Company
                  </div>
                  <div className="text-sm font-semibold text-slate-900">
                    {selectedLead.company || "Not provided"}
                  </div>
                </div>

                <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3 space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-500">
                    Mobile &amp; Landline
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {selectedLead.mobile ? (
                      <a
                        href={`tel:${selectedLead.normalizedPhone || selectedLead.mobile}`}
                        className="inline-flex items-center gap-1 font-mono font-bold text-[#008069] hover:underline"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span>{selectedLead.mobile}</span>
                      </a>
                    ) : (
                      <span className="text-slate-400">No mobile</span>
                    )}
                    {selectedLead.phone && (
                      <a
                        href={`tel:${selectedLead.phone}`}
                        className="inline-flex items-center gap-1 font-mono font-semibold text-slate-700 hover:underline"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span>{selectedLead.phone}</span>
                      </a>
                    )}
                  </div>
                </div>

                <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3 space-y-1">
                  <div className="text-[11px] font-semibold text-slate-500">
                    Email
                  </div>
                  {selectedLead.email ? (
                    <a
                      href={`mailto:${selectedLead.email}`}
                      className="inline-flex items-center gap-1 font-semibold text-[#008069] hover:underline break-all"
                    >
                      <Mail className="w-3.5 h-3.5 shrink-0" />
                      <span>{selectedLead.email}</span>
                    </a>
                  ) : (
                    <span className="text-slate-400">Not provided</span>
                  )}
                </div>
              </div>

              {/* All Justdial Metadata Details */}
              <div className="rounded-xl border border-neutral-200 bg-neutral-50/60 p-3.5 space-y-2.5">
                <div className="text-xs font-bold text-slate-800">
                  Location, Timing &amp; Justdial Reference Fields
                </div>
                <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2 text-xs">
                  <div>
                    <dt className="text-[11px] text-slate-500">City</dt>
                    <dd className="font-semibold text-slate-900">
                      {selectedLead.city || "N/A"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500">Caller Area &amp; Pincode</dt>
                    <dd className="font-semibold text-slate-900">
                      {[selectedLead.area, selectedLead.pincode]
                        .filter((v) => v && v !== "0")
                        .join(" • ") || "N/A"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500">Branch Area &amp; Pin</dt>
                    <dd className="font-semibold text-slate-900">
                      {[selectedLead.brancharea, selectedLead.branchpin]
                        .filter(Boolean)
                        .join(" • ") || "N/A"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500 flex items-center gap-1">
                      <Calendar className="w-3 h-3" />
                      <span>Lead Date</span>
                    </dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {selectedLead.leadDate || "N/A"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500 flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      <span>Lead Time</span>
                    </dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {selectedLead.leadTime || "N/A"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500">Parent / Contract ID</dt>
                    <dd className="font-mono font-semibold text-slate-900 truncate" title={selectedLead.parentid}>
                      {selectedLead.parentid || "N/A"}
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Workflow Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Lead Status
                  </label>
                  <select
                    value={selectedLead.status}
                    disabled={busyAction === "status"}
                    onChange={(e) =>
                      void postJustdialAction(
                        {
                          action: "update_status",
                          id: selectedLead.id,
                          status: e.target.value,
                        },
                        "status",
                        `Marked lead as ${e.target.value}.`
                      )
                    }
                    className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                  >
                    {STATUS_OPTIONS.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Assigned Staff Member
                  </label>
                  <select
                    value={selectedLead.assignedStaffId || ""}
                    disabled={busyAction === "assign"}
                    onChange={(e) =>
                      void postJustdialAction(
                        {
                          action: "assign",
                          id: selectedLead.id,
                          staffId: e.target.value || null,
                        },
                        "assign",
                        "Updated assigned staff member."
                      )
                    }
                    className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                  >
                    <option value="">Unassigned</option>
                    {staffList.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Staff Notes */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">
                  Team Follow-up Notes
                </label>
                <textarea
                  rows={3}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  placeholder="Write call outcome, quote sent, or next follow-up details..."
                  className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#008069]"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    {canDeleteLead &&
                      (confirmDeleteId === selectedLead.id ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyAction === "delete"}
                            onClick={async () => {
                              await postJustdialAction(
                                { action: "delete", id: selectedLead.id },
                                "delete",
                                "Lead removed."
                              );
                              setConfirmDeleteId(null);
                            }}
                            className="cc-btn cc-btn-sm bg-rose-600 hover:bg-rose-700 text-white cursor-pointer"
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(selectedLead.id)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 hover:text-rose-900 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete Lead</span>
                        </button>
                      ))}
                  </div>

                  <button
                    type="button"
                    disabled={busyAction === "notes"}
                    onClick={() =>
                      void postJustdialAction(
                        {
                          action: "save_notes",
                          id: selectedLead.id,
                          notes: notesDraft,
                        },
                        "notes",
                        "Saved lead notes."
                      )
                    }
                    className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      {busyAction === "notes" ? "Saving..." : "Save Notes"}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
