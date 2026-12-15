"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  AlertCircle,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Plus,
  RefreshCw,
} from "lucide-react";
import {
  ConfirmDialog,
  MetricStatCard,
  StatCardsSkeleton,
  TRACKING_PUBLIC_DOMAIN,
  TRACKING_PUBLIC_ORIGIN,
  TRACKING_SECONDARY_DOMAIN,
} from "@cc/ui";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";
import {
  ORDER_TRACKING_STAGES,
  normalizeTrackingStageKey,
  type OrderTrackingRow,
} from "./tracking-types";
import { TrackingTableCard } from "./TrackingTableCard";

const TrackingFormCard = dynamic(
  () => import("./TrackingFormCard").then((m) => m.TrackingFormCard),
  { ssr: false }
);

export function TrackingClient({
  initialData,
}: {
  initialData?: {
    trackingOrigin: string;
    trackings: OrderTrackingRow[];
  };
}) {
  const [rows, setRows] = useState<OrderTrackingRow[]>(
    initialData?.trackings ?? []
  );
  const [trackingOrigin, setTrackingOrigin] = useState<string>(
    initialData?.trackingOrigin || TRACKING_PUBLIC_ORIGIN
  );
  const [loading, setLoading] = useState<boolean>(!initialData);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const [toast, setToast] = useState<string>("");
  const [toastVariant, setToastVariant] = useState<"success" | "error">(
    "success"
  );

  const [query, setQuery] = useState<string>("");
  const [brandFilter, setBrandFilter] = useState<
    "ALL" | "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53"
  >("ALL");
  const [stageFilter, setStageFilter] = useState<string>("ALL");

  const [editingRow, setEditingRow] = useState<OrderTrackingRow | null>(null);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [showCreateForm, setShowCreateForm] = useState<boolean>(false);
  const [pendingDeleteRow, setPendingDeleteRow] =
    useState<OrderTrackingRow | null>(null);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const [trkUrlHydrated, setTrkUrlHydrated] = useState(false);
  const trkFromPopstateRef = useRef(false);
  const pendingEditOrderRef = useRef<string | null>(null);

  const editingOrderId = editingRow
    ? editingRow.orderno || editingRow.orderId
    : null;

  const showToast = useCallback(
    (msg: string, variant: "success" | "error" = "success") => {
      setToastVariant(variant);
      setToast(msg);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => {
        setToast("");
        toastTimerRef.current = null;
      }, 3200);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      fetchAbortRef.current?.abort();
    };
  }, []);

  const fetchTrackings = useCallback(async (isManual = false) => {
    fetchAbortRef.current?.abort();
    const ctrl = new AbortController();
    fetchAbortRef.current = ctrl;

    if (isManual) setRefreshing(true);
    setError("");
    try {
      const res = await fetch("/api/tracking?limit=500", {
        cache: "no-store",
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (ctrl.signal.aborted) return;
      if (!res.ok || !data.ok) {
        setError(data.error || "Could not load order tracking links.");
        return;
      }
      setRows(Array.isArray(data.trackings) ? data.trackings : []);
      if (data.trackingOrigin) setTrackingOrigin(String(data.trackingOrigin));
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError" || ctrl.signal.aborted) {
        return;
      }
      setError("Network error while loading order tracking links.");
    } finally {
      if (!ctrl.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!initialData) {
      void fetchTrackings(false);
    }
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubOrders = subscribeRealtimeEvent("order:updated", () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void fetchTrackings(false);
      }, 600);
    });
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      unsubOrders();
    };
  }, [initialData, fetchTrackings]);

  const resetForm = useCallback(() => {
    setEditingRow(null);
  }, []);

  const startEdit = useCallback((row: OrderTrackingRow) => {
    setEditingRow(row);
    setShowCreateForm(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  useEffect(() => {
    const sp = getClientSearchParams();
    const qParam = sp.get("q");
    if (qParam && qParam.trim()) setQuery(qParam);
    const br = (sp.get("brand") || "").toUpperCase();
    if (br === "CLASSIC_CONCEPTS" || br === "CLASSIC_EDGE_53") {
      setBrandFilter(br);
    }
    const st = sp.get("stage");
    if (st && st.trim()) setStageFilter(st.trim());
    const editId = sp.get("edit")?.trim();
    if (editId) {
      pendingEditOrderRef.current = editId;
    }
    setTrkUrlHydrated(true);
  }, []);

  useEffect(() => {
    const editId = pendingEditOrderRef.current;
    if (!editId || loading) return;
    pendingEditOrderRef.current = null;
    const match = rows.find((r) => (r.orderno || r.orderId) === editId);
    if (match) {
      startEdit(match);
    }
  }, [loading, rows, startEdit]);

  usePopstateSync((params) => {
    trkFromPopstateRef.current = true;
    setQuery(params.get("q") || "");
    const br = (params.get("brand") || "").toUpperCase();
    setBrandFilter(
      br === "CLASSIC_CONCEPTS" || br === "CLASSIC_EDGE_53" ? br : "ALL"
    );
    setStageFilter(params.get("stage")?.trim() || "ALL");
    const editId = params.get("edit")?.trim() || null;
    if (editId) {
      const match = rows.find((r) => (r.orderno || r.orderId) === editId);
      if (match) startEdit(match);
    } else {
      pendingEditOrderRef.current = null;
      resetForm();
      setShowCreateForm(false);
    }
    setTimeout(() => {
      trkFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!trkUrlHydrated || trkFromPopstateRef.current) return;
    syncUrlParams(
      {
        brand: brandFilter !== "ALL" ? brandFilter : null,
        stage: stageFilter !== "ALL" ? stageFilter : null,
      },
      "replace"
    );
  }, [trkUrlHydrated, brandFilter, stageFilter]);

  useEffect(() => {
    if (!trkUrlHydrated || trkFromPopstateRef.current) return;
    const timer = window.setTimeout(() => {
      syncUrlParams({ q: query.trim() || null }, "replace");
    }, 250);
    return () => window.clearTimeout(timer);
  }, [trkUrlHydrated, query]);

  useEffect(() => {
    if (!trkUrlHydrated || trkFromPopstateRef.current) return;
    if (pendingEditOrderRef.current) return;
    syncUrlParams(
      { edit: editingOrderId || null },
      editingOrderId ? "push" : "replace"
    );
  }, [trkUrlHydrated, editingOrderId]);

  const executeDelete = useCallback(
    async (row: OrderTrackingRow) => {
      setDeleting(true);
      try {
        const res = await fetch(
          `/api/tracking?id=${encodeURIComponent(row.id)}`,
          { method: "DELETE" }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          setPendingDeleteRow(null);
          showToast(
            data.error || "Could not delete tracking record.",
            "error"
          );
          return;
        }
        setPendingDeleteRow(null);
        showToast(
          `Deleted tracking record for ${row.orderno || row.orderId}.`
        );
        await fetchTrackings(false);
      } catch {
        setPendingDeleteRow(null);
        showToast("Network error while deleting tracking record.", "error");
      } finally {
        setDeleting(false);
      }
    },
    [fetchTrackings, showToast]
  );

  const { stageCounts, brandTotalCount } = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const st of ORDER_TRACKING_STAGES) counts[st.key] = 0;
    let total = 0;
    for (const r of rows) {
      if (brandFilter !== "ALL" && r.brand !== brandFilter) continue;
      total++;
      const k = normalizeTrackingStageKey(r.orderstatus || r.shipmentStatus);
      counts[k] = (counts[k] || 0) + 1;
    }
    return { stageCounts: counts, brandTotalCount: total };
  }, [rows, brandFilter]);

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => {
      if (brandFilter !== "ALL" && r.brand !== brandFilter) return false;
      if (
        stageFilter !== "ALL" &&
        normalizeTrackingStageKey(r.orderstatus || r.shipmentStatus) !==
          stageFilter
      ) {
        return false;
      }
      if (!q) return true;
      return [
        r.orderno,
        r.orderId,
        r.custname,
        r.customerName,
        r.custmobile,
        r.customerPhone,
        r.salesperson,
        r.courierName,
        r.providerName,
        r.awbNo,
        r.awbNumber,
        r.itemname,
        r.itemsSummary,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [rows, brandFilter, stageFilter, query]);

  const stats = useMemo(() => {
    let shippedOrDelivered = 0;
    let readyOrInWork = 0;
    let lookups = 0;
    for (const r of rows) {
      const st = normalizeTrackingStageKey(r.orderstatus || r.shipmentStatus);
      if (st === "shipped" || st === "delivered") shippedOrDelivered++;
      else if (st === "under cutting" || st === "ready to ship") readyOrInWork++;
      lookups += r.lookupsCount || 0;
    }
    return {
      total: rows.length,
      shippedOrDelivered,
      readyOrInWork,
      lookups,
    };
  }, [rows]);

  const handleRetryCb = useCallback(() => {
    void fetchTrackings(true);
  }, [fetchTrackings]);

  const handleCopyLinkCb = useCallback(
    (publicLink: string) => {
      void navigator.clipboard?.writeText(publicLink);
      showToast(`Copied ${publicLink}`);
    },
    [showToast]
  );

  const handleSavedFormCb = useCallback(async () => {
    await fetchTrackings(false);
  }, [fetchTrackings]);

  const handleCancelFormCb = useCallback(() => {
    resetForm();
    setShowCreateForm(false);
  }, [resetForm]);

  const handleDeleteRequestCb = useCallback((row: OrderTrackingRow) => {
    setPendingDeleteRow(row);
  }, []);

  const isFormOpen = showCreateForm || Boolean(editingRow);

  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-5">
      {refreshing && (
        <div
          aria-hidden="true"
          className="cc-progress-indeterminate rounded-full -mt-2"
        />
      )}
      {toast && (
        <div
          role={toastVariant === "error" ? "alert" : "status"}
          aria-live={toastVariant === "error" ? "assertive" : "polite"}
          className="fixed bottom-4 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm z-50 rounded-xl bg-neutral-900 text-white px-4 py-2.5 text-xs font-medium shadow-lg flex items-center justify-center sm:justify-start gap-2 [overflow-wrap:anywhere] cc-toast-in"
        >
          {toastVariant === "error" ? (
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          ) : (
            <Check className="w-4 h-4 text-[#00a884] shrink-0" />
          )}
          <span>{toast}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-900">
              Order Trackings
            </h1>
            <span className="text-xs font-medium text-neutral-500">
              {TRACKING_PUBLIC_DOMAIN} · {TRACKING_SECONDARY_DOMAIN}
            </span>
          </div>
          <p className="text-sm text-neutral-600 mt-0.5">
            Live dynamic tracking links synced with every order across{" "}
            <strong>Pending to Delivered</strong>, complete with courier
            redirect and 6-stage status page.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (isFormOpen) {
                resetForm();
                setShowCreateForm(false);
              } else {
                setShowCreateForm(true);
              }
            }}
            aria-expanded={isFormOpen}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>
              {isFormOpen ? "Hide Tracking Form" : "Add Tracking Link"}
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform ${
                isFormOpen ? "rotate-180" : ""
              }`}
            />
          </button>
          <Link
            href="/tracking"
            target="_blank"
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8"
          >
            <ExternalLink className="w-3.5 h-3.5 text-[#008069]" />
            <span>Open Public Portal</span>
          </Link>
          <button
            type="button"
            onClick={() => void fetchTrackings(true)}
            disabled={refreshing}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </button>
        </div>
      </div>

      {/* Dynamic Link Quick Reference */}
      <div className="rounded-lg border border-neutral-200 bg-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="space-y-0.5 min-w-0">
          <div className="font-semibold text-neutral-900">
            Dynamic Tracking Link Pattern
          </div>
          <div className="text-neutral-600 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              By Order ID:{" "}
              <code className="font-mono font-semibold text-neutral-900 bg-neutral-100 px-1.5 py-0.5 rounded border border-neutral-200">
                {trackingOrigin}/&#123;Order ID&#125;
              </code>
            </span>
            <span>
              By AWB:{" "}
              <code className="font-mono font-semibold text-neutral-900 bg-neutral-100 px-1.5 py-0.5 rounded border border-neutral-200">
                {trackingOrigin}/&#123;AWB&#125;
              </code>
            </span>
            <span>
              Status Card Only:{" "}
              <code className="font-mono font-semibold text-neutral-900 bg-neutral-100 px-1.5 py-0.5 rounded border border-neutral-200">
                {trackingOrigin}/&#123;Order ID&#125;?status=1
              </code>
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            const tplUrl = `${trackingOrigin}/{{1}}`;
            void navigator.clipboard?.writeText(tplUrl);
            showToast(`Copied WhatsApp template URL: ${tplUrl}`);
          }}
          className="cc-btn cc-btn-sm bg-white border border-emerald-300 text-[#008069] hover:bg-white/80 min-h-[44px] sm:min-h-8 cursor-pointer shrink-0"
        >
          <Copy className="w-3.5 h-3.5" />
          <span>Copy WhatsApp Template URL</span>
        </button>
      </div>

      {/* Stat Cards */}
      {loading ? (
        <StatCardsSkeleton count={4} />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricStatCard
            label="Tracked Orders"
            value={String(stats.total)}
            subtext={`${TRACKING_PUBLIC_DOMAIN}/order-id`}
          />
          <MetricStatCard
            label="Under Cutting & Ready"
            value={String(stats.readyOrInWork)}
            subtext="Active in production pipeline"
          />
          <MetricStatCard
            label="Shipped & Delivered"
            value={String(stats.shippedOrDelivered)}
            subtext="With courier or delivered"
          />
          <MetricStatCard
            label="Customer Track Clicks"
            value={String(stats.lookups)}
            subtext="WhatsApp button & portal lookups"
          />
        </div>
      )}

      {isFormOpen && (
        <TrackingFormCard
          key={editingOrderId ?? "new"}
          editingRow={editingRow}
          trackingOrigin={trackingOrigin}
          onSaved={handleSavedFormCb}
          onCancel={handleCancelFormCb}
          onShowToast={showToast}
        />
      )}

      <TrackingTableCard
        brandFilter={brandFilter}
        setBrandFilter={setBrandFilter}
        stageFilter={stageFilter}
        setStageFilter={setStageFilter}
        stageCounts={stageCounts}
        totalCount={brandTotalCount}
        query={query}
        setQuery={setQuery}
        error={error}
        loading={loading}
        refreshing={refreshing}
        filteredRows={filteredRows}
        trackingOrigin={trackingOrigin}
        onRetry={handleRetryCb}
        onCopyLink={handleCopyLinkCb}
        onEdit={startEdit}
        onDelete={handleDeleteRequestCb}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteRow)}
        title="Delete tracking link?"
        description={
          pendingDeleteRow
            ? `Remove the tracking link for Order ${
                pendingDeleteRow.orderno || pendingDeleteRow.orderId
              }?`
            : ""
        }
        confirmLabel="Delete"
        destructive
        holdToConfirm
        busy={deleting}
        onCancel={() => {
          if (!deleting) setPendingDeleteRow(null);
        }}
        onConfirm={() => {
          if (pendingDeleteRow) void executeDelete(pendingDeleteRow);
        }}
      />
    </div>
  );
}
