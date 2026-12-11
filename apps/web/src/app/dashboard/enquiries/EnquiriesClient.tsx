"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Mail, RefreshCw } from "lucide-react";
import { CardListSkeleton, ElementErrorState } from "@cc/ui";
import {
  DASHBOARD_STALE_TIME_MS,
  dashboardKeys,
  fetchEnquiriesData,
} from "@/lib/dashboard-queries";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import { EnquiriesKpiAndFilters } from "./EnquiriesKpiAndFilters";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";
import { EnquiriesListPane } from "./EnquiriesListPane";
import type {
  EcosystemEnquiry,
  EnquiriesInitialData,
  EnquiriesStats,
} from "./enquiries-types";

const EnquiryDetailPane = dynamic(() => import("./EnquiryDetailPane"), {
  loading: () => (
    <div className="lg:col-span-7">
      <CardListSkeleton rows={4} />
    </div>
  ),
});

export function EnquiriesClient({
  initialData,
}: {
  initialData?: EnquiriesInitialData;
}) {
  const queryClient = useQueryClient();
  const enquiriesQuery = useQuery<EnquiriesInitialData, Error>({
    queryKey: dashboardKeys.enquiries,
    queryFn: () => fetchEnquiriesData(false),
    initialData,
    staleTime: DASHBOARD_STALE_TIME_MS,
  });
  const refetchEnquiries = enquiriesQuery.refetch;
  const enquiries = useMemo(
    () => enquiriesQuery.data?.enquiries ?? [],
    [enquiriesQuery.data?.enquiries]
  );
  const stats: EnquiriesStats = enquiriesQuery.data?.stats ?? {
    total: 0,
    newCount: 0,
    repliedCount: 0,
    ccCount: 0,
    ce53Count: 0,
  };
  const bridgeHealth = useMemo(() => {
    const bh = enquiriesQuery.data?.bridgeHealth;
    return bh
      ? {
          ccOnline: Boolean(
            bh.classicConcepts3003?.online ||
              bh.classicConcepts3003?.dbFallbackAvailable
          ),
          ceOnline: Boolean(
            bh.classicEdge3002?.online ||
              bh.classicEdge3002?.dbFallbackAvailable
          ),
        }
      : { ccOnline: true, ceOnline: true };
  }, [enquiriesQuery.data?.bridgeHealth]);

  const loading = enquiriesQuery.isPending && !enquiriesQuery.data;
  const syncing = enquiriesQuery.isFetching;
  const loadError = enquiriesQuery.error?.message ?? null;
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [brandFilter, setBrandFilter] = useState<
    "ALL" | "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53"
  >("ALL");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "New" | "Replied">("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(
    initialData?.enquiries?.[0]?.id ?? null
  );
  const enqUrlHydratedRef = useRef(false);
  const enqFromPopstateRef = useRef(false);

  useEffect(() => {
    const sp = getClientSearchParams();
    const br = (sp.get("brand") || "").toUpperCase();
    if (br === "CLASSIC_CONCEPTS" || br === "CLASSIC_EDGE_53") {
      setBrandFilter(br);
    }
    const st = sp.get("status");
    if (st === "New" || st === "Replied") {
      setStatusFilter(st);
    }
    const qParam = sp.get("q");
    if (qParam && qParam.trim()) {
      setSearchQuery(qParam);
    }
    const enqId = sp.get("enquiry");
    if (enqId && enqId.trim()) {
      setSelectedId(enqId.trim());
    }
    if (sp.get("pane") === "detail") {
      setMobileShowDetail(true);
    }
    enqUrlHydratedRef.current = true;
  }, []);

  usePopstateSync((params) => {
    enqFromPopstateRef.current = true;
    const br = (params.get("brand") || "").toUpperCase();
    setBrandFilter(
      br === "CLASSIC_CONCEPTS" || br === "CLASSIC_EDGE_53" ? br : "ALL"
    );
    const st = params.get("status");
    setStatusFilter(st === "New" || st === "Replied" ? st : "ALL");
    setSearchQuery(params.get("q") || "");
    const enqId = params.get("enquiry")?.trim();
    if (enqId) {
      setSelectedId(enqId);
    }
    setMobileShowDetail(params.get("pane") === "detail");
    setTimeout(() => {
      enqFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!enqUrlHydratedRef.current || enqFromPopstateRef.current) return;
    syncUrlParams(
      {
        brand: brandFilter !== "ALL" ? brandFilter : null,
        status: statusFilter !== "ALL" ? statusFilter : null,
        q: searchQuery.trim() || null,
      },
      "replace"
    );
  }, [brandFilter, statusFilter, searchQuery]);

  const [replyText, setReplyText] = useState("");
  const [pendingAiDraft, setPendingAiDraft] = useState<string | null>(null);
  const [customTone, setCustomTone] = useState("");
  const [aiDrafting, setAiDrafting] = useState(false);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [sendingChannel, setSendingChannel] = useState<
    "EMAIL" | "WHATSAPP" | "BOTH" | null
  >(null);
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const loadEnquiries = useCallback(
    async (forceSync = false) => {
      if (forceSync) {
        try {
          const fresh = await fetchEnquiriesData(true);
          queryClient.setQueryData(dashboardKeys.enquiries, fresh);
          return;
        } catch (err) {
          setBanner({
            type: "error",
            text: err instanceof Error ? err.message : "Could not sync enquiries.",
          });
          return;
        }
      }
      await refetchEnquiries();
    },
    [queryClient, refetchEnquiries]
  );

  useEffect(() => {
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeRealtimeEvent("enquiry:updated", () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        void queryClient.invalidateQueries({
          queryKey: dashboardKeys.enquiries,
        });
      }, 600);
    });
    return () => {
      if (debounce) clearTimeout(debounce);
      unsub();
    };
  }, [queryClient]);

  const filteredEnquiries = useMemo(() => {
    return enquiries.filter((e) => {
      if (brandFilter !== "ALL" && e.brand !== brandFilter) return false;
      if (statusFilter !== "ALL" && e.status !== statusFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const blob = `${e.customerName} ${e.customerEmail} ${e.customerPhone} ${e.productName} ${e.source} ${e.message} ${e.lastReplyText}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });
  }, [enquiries, brandFilter, statusFilter, searchQuery]);

  const selectedEnquiry = useMemo(
    () =>
      filteredEnquiries.find((e) => e.id === selectedId) ||
      enquiries.find((e) => e.id === selectedId) ||
      filteredEnquiries[0] ||
      null,
    [filteredEnquiries, enquiries, selectedId]
  );

  useEffect(() => {
    setPendingAiDraft(null);
    setBanner(null);
    if (selectedEnquiry?.aiSuggestedReply && !selectedEnquiry.lastReplyText) {
      setReplyText(selectedEnquiry.aiSuggestedReply);
    } else {
      setReplyText("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEnquiry?.id]);

  async function handleDraftWithAcrio(toneInstruction?: string) {
    if (!selectedEnquiry) return;
    setAiDrafting(true);
    setBanner(null);
    try {
      const res = await fetch("/api/enquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "draft_ai_reply",
          id: selectedEnquiry.id,
          brand: selectedEnquiry.brand,
          customerName: selectedEnquiry.customerName,
          customerEmail: selectedEnquiry.customerEmail,
          customerPhone: selectedEnquiry.customerPhone,
          productName: selectedEnquiry.productName,
          message: selectedEnquiry.message,
          customTone: toneInstruction || customTone,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.draftEmailReply) {
        setPendingAiDraft(data.draftEmailReply);
      } else {
        setBanner({
          type: "error",
          text: data?.error || "Could not generate ACRIO draft right now.",
        });
      }
    } catch {
      setBanner({
        type: "error",
        text: "Network error while contacting ACRIO reply assistant.",
      });
    } finally {
      setAiDrafting(false);
    }
  }

  async function handleToggleClaim(enq: EcosystemEnquiry, unclaim: boolean) {
    const prevData =
      queryClient.getQueryData<EnquiriesInitialData>(dashboardKeys.enquiries);
    queryClient.setQueryData<EnquiriesInitialData>(
      dashboardKeys.enquiries,
      (prev) =>
        prev
          ? {
              ...prev,
              enquiries: prev.enquiries.map((item) =>
                item.id === enq.id
                  ? {
                      ...item,
                      claimedById: unclaim ? "" : item.claimedById || "pending",
                      claimedByName: unclaim ? "" : "You",
                      claimedAt: unclaim ? null : new Date().toISOString(),
                    }
                  : item
              ),
            }
          : prev
    );
    setClaimingId(enq.id);
    setBanner(null);
    try {
      const res = await fetch("/api/enquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: unclaim ? "unclaim" : "claim",
          id: enq.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) {
        queryClient.setQueryData<EnquiriesInitialData>(
          dashboardKeys.enquiries,
          (prev) =>
            prev
              ? {
                  ...prev,
                  enquiries: prev.enquiries.map((item) =>
                    item.id === enq.id
                      ? {
                          ...item,
                          claimedById: String(data.claimedById || ""),
                          claimedByName: String(data.claimedByName || ""),
                          claimedAt: data.claimedAt || null,
                        }
                      : item
                  ),
                }
              : prev
        );
      } else {
        if (prevData) {
          queryClient.setQueryData(dashboardKeys.enquiries, prevData);
        }
        setBanner({
          type: "error",
          text: data?.error || "Could not update enquiry claim.",
        });
      }
    } catch {
      if (prevData) {
        queryClient.setQueryData(dashboardKeys.enquiries, prevData);
      }
      setBanner({
        type: "error",
        text: "Network error while updating enquiry claim.",
      });
    } finally {
      setClaimingId(null);
    }
  }

  async function handleSendReply(channel: "EMAIL" | "WHATSAPP" | "BOTH") {
    if (!selectedEnquiry) return;
    const text = replyText.trim();
    if (!text) {
      setBanner({
        type: "error",
        text: "Please enter or confirm a reply message before sending.",
      });
      return;
    }

    const prevData =
      queryClient.getQueryData<EnquiriesInitialData>(dashboardKeys.enquiries);
    const wasNew = selectedEnquiry.status === "New";
    const targetId = selectedEnquiry.id;
    const targetName = selectedEnquiry.customerName;

    queryClient.setQueryData<EnquiriesInitialData>(
      dashboardKeys.enquiries,
      (prev) =>
        prev
          ? {
              ...prev,
              stats: wasNew
                ? {
                    ...prev.stats,
                    newCount: Math.max(0, prev.stats.newCount - 1),
                    repliedCount: prev.stats.repliedCount + 1,
                  }
                : prev.stats,
              enquiries: prev.enquiries.map((item) =>
                item.id === targetId
                  ? {
                      ...item,
                      status: "Replied",
                      lastReplyText: text,
                      lastReplyChannel: channel,
                      repliedAt: new Date().toISOString(),
                    }
                  : item
              ),
            }
          : prev
    );

    setSendingChannel(channel);
    setBanner(null);
    try {
      const res = await fetch("/api/enquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_reply",
          id: targetId,
          replyMessage: text,
          channel,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) {
        const updated: EcosystemEnquiry | undefined = data.enquiry;
        if (updated) {
          queryClient.setQueryData<EnquiriesInitialData>(
            dashboardKeys.enquiries,
            (prev) =>
              prev
                ? {
                    ...prev,
                    enquiries: prev.enquiries.map((item) =>
                      item.id === updated.id ? updated : item
                    ),
                  }
                : prev
          );
        }
        const channelDesc =
          channel === "BOTH"
            ? "Email & WhatsApp"
            : channel === "WHATSAPP"
            ? "WhatsApp"
            : "Email";
        setBanner({
          type: "success",
          text: `Reply sent to ${targetName} via ${channelDesc} and synced across Classic Concepts, Classic Edge 53 & WhatsApp Chats!`,
        });
        setReplyText("");
        void loadEnquiries(false);
      } else {
        if (prevData) {
          queryClient.setQueryData(dashboardKeys.enquiries, prevData);
        }
        setBanner({
          type: "error",
          text: data?.error || "Failed to send reply. Please check settings.",
        });
      }
    } catch {
      if (prevData) {
        queryClient.setQueryData(dashboardKeys.enquiries, prevData);
      }
      setBanner({
        type: "error",
        text: "Network error while sending reply.",
      });
    } finally {
      setSendingChannel(null);
    }
  }

  return (
    <div className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-5 bg-neutral-50 text-neutral-900">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-200 pb-4">
        <div className="flex items-start gap-2.5">
          <span className="w-9 h-9 rounded-xl bg-[#e8f5f0] text-[#008069] flex items-center justify-center shrink-0">
            <Mail className="w-5 h-5" />
          </span>
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-neutral-900">
              Website Enquiries
            </h1>
            <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
              Manage and reply to enquiries from{" "}
              <span className="font-semibold text-neutral-800">classicconcepts.in</span> and{" "}
              <span className="font-semibold text-neutral-800">classicedge53.com</span> in one place. Replies sync across both websites and WhatsApp automatically.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white border border-neutral-200 text-xs font-medium text-neutral-700">
            <span
              className={`w-2 h-2 rounded-full ${
                bridgeHealth.ccOnline ? "bg-emerald-500" : "bg-amber-500"
              }`}
            />
            Classic Concepts website
          </div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white border border-neutral-200 text-xs font-medium text-neutral-700">
            <span
              className={`w-2 h-2 rounded-full ${
                bridgeHealth.ceOnline ? "bg-emerald-500" : "bg-amber-500"
              }`}
            />
            Classic Edge 53 website
          </div>
          <button
            type="button"
            onClick={() => void loadEnquiries(true)}
            disabled={syncing}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#008069] ${syncing ? "animate-spin" : ""}`} />
            <span>{syncing ? "Syncing..." : "Sync Both Sites"}</span>
          </button>
        </div>
      </div>

      {loadError && (
        <ElementErrorState
          title="Could not load website enquiries"
          message={loadError}
          onRetry={() => void loadEnquiries(true)}
          retrying={syncing}
        />
      )}

      <EnquiriesKpiAndFilters
        stats={stats}
        brandFilter={brandFilter}
        setBrandFilter={setBrandFilter}
        statusFilter={statusFilter}
        setStatusFilter={setStatusFilter}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <EnquiriesListPane
          loading={loading}
          filteredEnquiries={filteredEnquiries}
          selectedEnquiryId={selectedEnquiry?.id ?? null}
          mobileHidden={mobileShowDetail}
          onSelectEnquiry={(id) => {
            setSelectedId(id);
            setMobileShowDetail(true);
            syncUrlParams(
              {
                enquiry: id,
                pane:
                  typeof window !== "undefined" && window.innerWidth < 1024
                    ? "detail"
                    : null,
              },
              "push"
            );
          }}
        />

        <EnquiryDetailPane
          selectedEnquiry={selectedEnquiry}
          mobileVisible={mobileShowDetail}
          onMobileBack={() => {
            setMobileShowDetail(false);
            syncUrlParams({ pane: null }, "replace");
          }}
          replyText={replyText}
          setReplyText={setReplyText}
          pendingAiDraft={pendingAiDraft}
          setPendingAiDraft={setPendingAiDraft}
          customTone={customTone}
          setCustomTone={setCustomTone}
          aiDrafting={aiDrafting}
          claiming={claimingId === selectedEnquiry?.id}
          sendingChannel={sendingChannel}
          banner={banner}
          onToggleClaim={(enq, unclaim) => void handleToggleClaim(enq, unclaim)}
          onDraftWithAcrio={(tone) => void handleDraftWithAcrio(tone)}
          onSendReply={(ch) => void handleSendReply(ch)}
        />
      </div>
    </div>
  );
}
