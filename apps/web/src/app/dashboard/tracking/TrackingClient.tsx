"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertCircle, Check, ChevronDown, Copy, ExternalLink, Plus, RefreshCw } from "lucide-react";
import {
  ConfirmDialog,
  MetricStatCard,
  StatCardsSkeleton,
  TRACKING_PUBLIC_DOMAIN,
  TRACKING_PUBLIC_ORIGIN,
  TRACKING_SECONDARY_DOMAIN,
  buildClientProviderTrackingUrl,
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
  toDateInputValue,
  trackingStageToShipmentStatus,
  type OrderTrackingRow,
} from "./tracking-types";
import { TrackingFormCard } from "./TrackingFormCard";
import { TrackingTableCard } from "./TrackingTableCard";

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
  const [toastVariant, setToastVariant] = useState<"success" | "error">("success");

  const [query, setQuery] = useState<string>("");
  const [brandFilter, setBrandFilter] = useState<
    "ALL" | "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53"
  >("ALL");
  const [stageFilter, setStageFilter] = useState<string>("ALL");

  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [orderIdInput, setOrderIdInput] = useState<string>("");
  const [brandInput, setBrandInput] = useState<
    "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53"
  >("CLASSIC_CONCEPTS");
  const [providerKeyInput, setProviderKeyInput] =
    useState<string>("WORKSHOP");
  const [courierNameInput, setCourierNameInput] = useState<string>("");
  const [awbInput, setAwbInput] = useState<string>("");
  const [providerUrlInput, setProviderUrlInput] = useState<string>("");
  const [orderStatusInput, setOrderStatusInput] = useState<string>("pending");
  const [msgStatusInput, setMsgStatusInput] = useState<string>("pending");
  const [customerNameInput, setCustomerNameInput] = useState<string>("");
  const [customerPhoneInput, setCustomerPhoneInput] = useState<string>("");
  const [itemsInput, setItemsInput] = useState<string>("");
  const [qtyInput, setQtyInput] = useState<string>("1");
  const [ordAmtInput, setOrdAmtInput] = useState<string>("0");
  const [paidAmtInput, setPaidAmtInput] = useState<string>("0");
  const [dueAmtInput, setDueAmtInput] = useState<string>("0");
  const [salespersonInput, setSalespersonInput] = useState<string>("");
  const [dispatchDateInput, setDispatchDateInput] = useState<string>("");
  const [rawDispatchDate, setRawDispatchDate] = useState<string>("");
  const [parsedInitialDispatchDate, setParsedInitialDispatchDate] = useState<string>("");
  const [dispatchDateTouched, setDispatchDateTouched] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string>("");
  const [showCreateForm, setShowCreateForm] = useState<boolean>(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trkUrlHydratedRef = useRef(false);
  const trkFromPopstateRef = useRef(false);
  const pendingEditOrderRef = useRef<string | null>(null);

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
    };
  }, []);

  const fetchTrackings = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    setError("");
    try {
      const res = await fetch("/api/tracking?limit=500", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setError(data.error || "Could not load order tracking links.");
        return;
      }
      setRows(Array.isArray(data.trackings) ? data.trackings : []);
      if (data.trackingOrigin) setTrackingOrigin(String(data.trackingOrigin));
    } catch {
      setError("Network error while loading order tracking links.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!initialData) {
      void fetchTrackings(false);
    }
    const unsubOrders = subscribeRealtimeEvent("order:updated", () => {
      void fetchTrackings(false);
    });
    return () => {
      unsubOrders();
    };
  }, [initialData, fetchTrackings]);

  function resetForm() {
    setEditingOrderId(null);
    setFormError("");
    setOrderIdInput("");
    setBrandInput("CLASSIC_CONCEPTS");
    setProviderKeyInput("WORKSHOP");
    setCourierNameInput("");
    setAwbInput("");
    setProviderUrlInput("");
    setOrderStatusInput("pending");
    setMsgStatusInput("pending");
    setCustomerNameInput("");
    setCustomerPhoneInput("");
    setItemsInput("");
    setQtyInput("1");
    setOrdAmtInput("0");
    setPaidAmtInput("0");
    setDueAmtInput("0");
    setSalespersonInput("");
    setDispatchDateInput("");
    setRawDispatchDate("");
    setParsedInitialDispatchDate("");
    setDispatchDateTouched(false);
  }

  function startEdit(row: OrderTrackingRow) {
    setFormError("");
    setEditingOrderId(row.orderno || row.orderId);
    setOrderIdInput(row.orderno || row.orderId);
    setBrandInput(row.brand);
    setProviderKeyInput(row.providerCode || (row.awbNo || row.awbNumber ? "DELHIVERY" : "WORKSHOP"));
    setCourierNameInput(row.courierName || row.providerName || "");
    setAwbInput(row.awbNo || row.awbNumber || "");
    setProviderUrlInput(row.providerTrackingUrl || "");
    setOrderStatusInput(normalizeTrackingStageKey(row.orderstatus || row.shipmentStatus));
    setMsgStatusInput(row.msgstatus || "pending");
    setCustomerNameInput(row.custname || row.customerName || "");
    setCustomerPhoneInput(row.custmobile || row.customerPhone || "");
    setItemsInput(row.itemname || row.itemsSummary || "");
    setQtyInput(row.qty || "1");
    setOrdAmtInput(row.ordamt || "0");
    setPaidAmtInput(row.paidamt || "0");
    setDueAmtInput(row.dueamt || "0");
    setSalespersonInput(row.salesperson || "");
    const rawDate = String(row.dispatchdate || "").trim();
    const parsedDate = toDateInputValue(rawDate);
    setRawDispatchDate(rawDate);
    setParsedInitialDispatchDate(parsedDate);
    setDispatchDateInput(parsedDate);
    setDispatchDateTouched(false);
    setShowCreateForm(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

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
    trkUrlHydratedRef.current = true;
  }, []);

  useEffect(() => {
    const editId = pendingEditOrderRef.current;
    if (!editId) return;
    const match = rows.find((r) => (r.orderno || r.orderId) === editId);
    if (match) {
      pendingEditOrderRef.current = null;
      startEdit(match);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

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
    if (!trkUrlHydratedRef.current || trkFromPopstateRef.current) return;
    syncUrlParams(
      {
        q: query.trim() || null,
        brand: brandFilter !== "ALL" ? brandFilter : null,
        stage: stageFilter !== "ALL" ? stageFilter : null,
      },
      "replace"
    );
  }, [query, brandFilter, stageFilter]);

  useEffect(() => {
    if (!trkUrlHydratedRef.current || trkFromPopstateRef.current) return;
    if (pendingEditOrderRef.current) return;
    syncUrlParams(
      { edit: editingOrderId || null },
      editingOrderId ? "push" : "replace"
    );
  }, [editingOrderId]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const cleanId = orderIdInput.trim();
    if (!cleanId) return;

    const awbClean = awbInput.trim();
    const finalUrl =
      providerUrlInput.trim() ||
      (providerKeyInput !== "WORKSHOP" && awbClean
        ? buildClientProviderTrackingUrl(providerKeyInput, awbClean)
        : "");
    const finalDispatchDate =
      !dispatchDateTouched && rawDispatchDate && !parsedInitialDispatchDate
        ? rawDispatchDate
        : dispatchDateInput.trim();

    setSaving(true);
    setFormError("");
    try {
      const res = await fetch("/api/tracking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: cleanId,
          orderno: cleanId,
          brand: brandInput,
          custname: customerNameInput.trim(),
          customerName: customerNameInput.trim(),
          custmobile: customerPhoneInput.trim(),
          customerPhone: customerPhoneInput.trim(),
          itemname: itemsInput.trim(),
          itemsSummary: itemsInput.trim(),
          qty: qtyInput.trim() || "1",
          ordamt: ordAmtInput.trim() || "0",
          paidamt: paidAmtInput.trim() || "0",
          dueamt: dueAmtInput.trim() || "0",
          salesperson: salespersonInput.trim(),
          dispatchdate: finalDispatchDate,
          orderstatus: orderStatusInput,
          msgstatus: msgStatusInput,
          courierName: courierNameInput.trim(),
          awbNo: awbClean,
          providerCode: providerKeyInput,
          awbNumber: awbClean,
          providerTrackingUrl: finalUrl,
          shipmentStatus: trackingStageToShipmentStatus(orderStatusInput),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const msg = data.error || "Could not save order tracking link.";
        setFormError(msg);
        showToast(msg, "error");
        return;
      }
      showToast(
        `Saved ${data.tracking?.publicTrackingUrl || `${trackingOrigin}/${cleanId}`}`
      );
      resetForm();
      await fetchTrackings(false);
    } catch {
      const msg = "Network error while saving tracking link.";
      setFormError(msg);
      showToast(msg, "error");
    } finally {
      setSaving(false);
    }
  }

  const [pendingDeleteRow, setPendingDeleteRow] =
    useState<OrderTrackingRow | null>(null);

  async function executeDelete(row: OrderTrackingRow) {
    setDeleting(true);
    try {
      const res = await fetch(
        `/api/tracking?id=${encodeURIComponent(row.id)}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setPendingDeleteRow(null);
        showToast(data.error || "Could not delete tracking record.", "error");
        return;
      }
      setPendingDeleteRow(null);
      showToast(`Deleted tracking record for ${row.orderno || row.orderId}.`);
      await fetchTrackings(false);
    } catch {
      setPendingDeleteRow(null);
      showToast("Network error while deleting tracking record.", "error");
    } finally {
      setDeleting(false);
    }
  }

  const stageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const st of ORDER_TRACKING_STAGES) counts[st.key] = 0;
    for (const r of rows) {
      if (brandFilter !== "ALL" && r.brand !== brandFilter) continue;
      const k = normalizeTrackingStageKey(r.orderstatus || r.shipmentStatus);
      counts[k] = (counts[k] || 0) + 1;
    }
    return counts;
  }, [rows, brandFilter]);

  const filteredRows = useMemo(() => {
    return rows.filter((r) => {
      if (brandFilter !== "ALL" && r.brand !== brandFilter) return false;
      if (
        stageFilter !== "ALL" &&
        normalizeTrackingStageKey(r.orderstatus || r.shipmentStatus) !== stageFilter
      ) {
        return false;
      }
      const q = query.trim().toLowerCase();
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
    const total = rows.length;
    const shippedOrDelivered = rows.filter((r) => {
      const st = normalizeTrackingStageKey(r.orderstatus || r.shipmentStatus);
      return st === "shipped" || st === "delivered";
    }).length;
    const readyOrInWork = rows.filter((r) => {
      const st = normalizeTrackingStageKey(r.orderstatus || r.shipmentStatus);
      return st === "under cutting" || st === "ready to ship";
    }).length;
    const lookups = rows.reduce((sum, r) => sum + (r.lookupsCount || 0), 0);
    return { total, shippedOrDelivered, readyOrInWork, lookups };
  }, [rows]);

  const isFormOpen = showCreateForm || Boolean(editingOrderId);
  const unparsedDispatchHint =
    !dispatchDateTouched && rawDispatchDate && !parsedInitialDispatchDate
      ? rawDispatchDate
      : "";

  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-5">
      {(refreshing || saving) && (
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
            <strong>Pending to Delivered</strong>, complete with courier redirect and 6-stage status page.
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
            <span>{isFormOpen ? "Hide Tracking Form" : "Add Tracking Link"}</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isFormOpen ? "rotate-180" : ""}`} />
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
          editingOrderId={editingOrderId}
          resetForm={() => {
            resetForm();
            setShowCreateForm(false);
          }}
          orderIdInput={orderIdInput}
          setOrderIdInput={setOrderIdInput}
          brandInput={brandInput}
          setBrandInput={setBrandInput}
          providerKeyInput={providerKeyInput}
          setProviderKeyInput={setProviderKeyInput}
          courierNameInput={courierNameInput}
          setCourierNameInput={setCourierNameInput}
          awbInput={awbInput}
          setAwbInput={setAwbInput}
          providerUrlInput={providerUrlInput}
          setProviderUrlInput={setProviderUrlInput}
          orderStatusInput={orderStatusInput}
          setOrderStatusInput={setOrderStatusInput}
          msgStatusInput={msgStatusInput}
          setMsgStatusInput={setMsgStatusInput}
          customerNameInput={customerNameInput}
          setCustomerNameInput={setCustomerNameInput}
          customerPhoneInput={customerPhoneInput}
          setCustomerPhoneInput={setCustomerPhoneInput}
          itemsInput={itemsInput}
          setItemsInput={setItemsInput}
          qtyInput={qtyInput}
          setQtyInput={setQtyInput}
          ordAmtInput={ordAmtInput}
          setOrdAmtInput={setOrdAmtInput}
          paidAmtInput={paidAmtInput}
          setPaidAmtInput={setPaidAmtInput}
          dueAmtInput={dueAmtInput}
          setDueAmtInput={setDueAmtInput}
          salespersonInput={salespersonInput}
          setSalespersonInput={setSalespersonInput}
          dispatchDateInput={dispatchDateInput}
          setDispatchDateInput={(val) => {
            setDispatchDateTouched(true);
            setDispatchDateInput(val);
          }}
          unparsedDispatchHint={unparsedDispatchHint}
          trackingOrigin={trackingOrigin}
          saving={saving}
          formError={formError}
          onSubmit={handleSave}
        />
      )}

      <TrackingTableCard
        brandFilter={brandFilter}
        setBrandFilter={setBrandFilter}
        stageFilter={stageFilter}
        setStageFilter={setStageFilter}
        stageCounts={stageCounts}
        totalCount={rows.filter((r) => brandFilter === "ALL" || r.brand === brandFilter).length}
        query={query}
        setQuery={setQuery}
        error={error}
        loading={loading}
        refreshing={refreshing}
        filteredRows={filteredRows}
        trackingOrigin={trackingOrigin}
        onRetry={() => void fetchTrackings(true)}
        onCopyLink={(publicLink) => {
          void navigator.clipboard?.writeText(publicLink);
          showToast(`Copied ${publicLink}`);
        }}
        onEdit={startEdit}
        onDelete={(row) => setPendingDeleteRow(row)}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteRow)}
        title="Delete tracking link?"
        description={
          pendingDeleteRow
            ? `Remove the tracking link for Order ${pendingDeleteRow.orderno || pendingDeleteRow.orderId}?`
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
