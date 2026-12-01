"use client";

import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import {
  Check,
  ClipboardList,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  KeyRound,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  Truck,
  X,
} from "lucide-react";
import {
  ElementErrorState,
  TableRowsSkeleton,
  formatDateTimeShortIst,
} from "@cc/ui";
import {
  TemplateSendDialog,
  type TemplateSendPayload,
} from "@/components/TemplateSendDialog";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import { OrderDetailModal } from "./OrderDetailModal";
import { OrdersApiGuidePanel } from "./OrdersApiGuidePanel";
import {
  ORDER_PROCESS_STEPS,
  msgStatusBadgeClass,
  normalizeStageKey,
  orderStatusBadgeClass,
  type OrderItemRow,
  type OrdersDashboardPayload,
  type QuotationItemRow,
} from "./orders-types";

export function OrdersClient({
  initialData,
}: {
  initialData: OrdersDashboardPayload;
}) {
  const [data, setData] = useState<OrdersDashboardPayload>(initialData);
  const [activeTab, setActiveTab] = useState<"ORDERS" | "QUOTATIONS">("ORDERS");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [query, setQuery] = useState<string>("");
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [toast, setToast] = useState("");
  const [showApiPanel, setShowApiPanel] = useState(false);
  const [copiedKey, setCopiedKey] = useState("");
  const [rotatingKey, setRotatingKey] = useState(false);

  const [selectedOrder, setSelectedOrder] = useState<OrderItemRow | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);

  const [showAddOrder, setShowAddOrder] = useState(false);
  const [addForm, setAddForm] = useState({
    id: "",
    orderno: "",
    custname: "",
    custmobile: "",
    itemname: "",
    qty: "1",
    ordamt: "0",
    paidamt: "0",
    dueamt: "0",
    salesperson: "",
    dispatchdate: "",
    courierName: "",
    awbNo: "",
  });

  const [templateTarget, setTemplateTarget] = useState<
    | { kind: "ORDER"; order: OrderItemRow }
    | { kind: "QUOTATION"; quotation: QuotationItemRow }
    | null
  >(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(""), 3200);
  }, []);

  const refreshData = useCallback(async () => {
    setRefreshing(true);
    setLoadError("");
    try {
      const res = await fetch("/api/orders", { cache: "no-store" });
      const json = (await res.json().catch(() => ({}))) as OrdersDashboardPayload & {
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setLoadError(json.error || "Could not load orders.");
        return;
      }
      setData(json);
    } catch {
      setLoadError("Network error while refreshing orders.");
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const u1 = subscribeRealtimeEvent("order:updated", () => {
      void refreshData();
    });
    const u2 = subscribeRealtimeEvent("quotation:updated", () => {
      void refreshData();
    });
    return () => {
      u1();
      u2();
    };
  }, [refreshData]);

  function handleCopy(id: string, value: string) {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(""), 1800);
  }

  async function handleRotateKey() {
    setRotatingKey(true);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rotate_api_key" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        showToast(json.error || "Could not generate a new key.");
        return;
      }
      await refreshData();
      showToast("Generated a new API key.");
    } finally {
      setRotatingKey(false);
    }
  }

  async function handleSaveOrderUpdate(payload: {
    orderId: string;
    orderstatus: string;
    msgstatus: string;
    courierName: string;
    awbNo: string;
    dispatchdate: string;
    paidamt: string;
    dueamt: string;
  }) {
    setSavingOrder(true);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_order",
          ...payload,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        showToast(json.error || "Could not update order.");
        return;
      }
      setSelectedOrder(null);
      await refreshData();
      showToast(`Updated order ${json.order?.orderno || ""}.`);
    } finally {
      setSavingOrder(false);
    }
  }

  async function handleCreateManualOrder(e: React.FormEvent) {
    e.preventDefault();
    setSavingOrder(true);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_order",
          ...addForm,
          orderstatus: "pending",
          msgstatus: "pending",
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        showToast(json.error || "Could not save order.");
        return;
      }
      setShowAddOrder(false);
      setAddForm({
        id: "",
        orderno: "",
        custname: "",
        custmobile: "",
        itemname: "",
        qty: "1",
        ordamt: "0",
        paidamt: "0",
        dueamt: "0",
        salesperson: "",
        dispatchdate: "",
        courierName: "",
        awbNo: "",
      });
      await refreshData();
      showToast(`Saved order ${json.order?.orderno || ""}.`);
    } finally {
      setSavingOrder(false);
    }
  }

  async function handleSendTemplateSubmit(
    payload: TemplateSendPayload
  ): Promise<{ ok: boolean; error?: string }> {
    if (!templateTarget) return { ok: false, error: "No recipient selected." };
    const customerName =
      templateTarget.kind === "ORDER"
        ? templateTarget.order.custname
        : templateTarget.quotation.custname;
    const customerPhone =
      templateTarget.kind === "ORDER"
        ? templateTarget.order.customerPhone || templateTarget.order.custmobile
        : templateTarget.quotation.customerPhone ||
          templateTarget.quotation.custmobile;

    const components: Array<Record<string, unknown>> = [];
    if (payload.headerMediaUrl) {
      const hdrType = payload.template.headerType || "DOCUMENT";
      const mediaKey = hdrType.toLowerCase();
      components.push({
        type: "header",
        parameters: [
          {
            type: mediaKey,
            [mediaKey]: { link: payload.headerMediaUrl },
          },
        ],
      });
    } else if (payload.headerValues.length > 0) {
      components.push({
        type: "header",
        parameters: payload.headerValues.map((text) => ({ type: "text", text })),
      });
    }
    if (payload.bodyValues.length > 0) {
      components.push({
        type: "body",
        parameters: payload.bodyValues.map((text) => ({ type: "text", text })),
      });
    }

    try {
      const sendRes = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerPhone,
          customerName,
          direction: "OUTBOUND",
          messageType: "TEMPLATE",
          templateName: payload.template.name,
          billingCategory: payload.template.category,
          languageCode: payload.template.language,
          ...(components.length > 0 ? { templateComponents: components } : {}),
          messageText: payload.renderedText,
        }),
      });
      const sendJson = await sendRes.json().catch(() => ({}));
      if (!sendRes.ok || !sendJson.ok) {
        return {
          ok: false,
          error: sendJson.error || "Could not send WhatsApp template.",
        };
      }

      if (templateTarget.kind === "ORDER") {
        await fetch("/api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "mark_order_message_sent",
            orderId: templateTarget.order.id,
            currentOrderStatus: templateTarget.order.orderstatus,
          }),
        });
      } else {
        await fetch("/api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "mark_quotation_message_sent",
            quotationId: templateTarget.quotation.id,
            conversationId: sendJson.conversationId || null,
          }),
        });
      }

      await refreshData();
      showToast(`Sent template "${payload.template.name}" to ${customerName}.`);
      return { ok: true };
    } catch {
      return { ok: false, error: "Network error while sending template." };
    }
  }

  const filteredOrders = data.orders.filter((o) => {
    if (
      statusFilter !== "ALL" &&
      normalizeStageKey(o.orderstatus) !== statusFilter
    ) {
      return false;
    }
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [
      o.orderno,
      o.externalOrderId !== null ? String(o.externalOrderId) : "",
      o.custname,
      o.custmobile,
      o.itemname,
      o.salesperson,
      o.courierName,
      o.awbNo,
    ]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  const filteredQuotations = data.quotations.filter((qt) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [
      qt.custname,
      qt.custmobile,
      qt.quotationLink,
      qt.quotationNo,
      qt.salesperson,
      qt.notes,
    ]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-5 cc-page-in">
      {(refreshing || savingOrder) && (
        <div
          aria-hidden="true"
          className="cc-progress-indeterminate rounded-full -mt-2"
        />
      )}
      {toast && (
        <div className="fixed bottom-4 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm z-50 rounded-xl bg-neutral-900 text-white px-4 py-2.5 text-xs font-medium shadow-lg flex items-center justify-center sm:justify-start gap-2 cc-toast-in">
          <Check className="w-4 h-4 text-[#00a884] shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="cc-pill cc-pill-sm text-xs font-semibold text-[#008069] bg-[#e7fce3] mb-2">
            <ClipboardList className="w-3.5 h-3.5" />
            <span>Orders &amp; Quotations Desk</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Orders &amp; Quotations
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Inspect incoming orders across every stage (Pending to Delivered), send approved WhatsApp templates, and manage incoming quotation links.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowApiPanel((v) => !v)}
            className={`cc-press cc-pill border text-xs font-semibold cursor-pointer ${
              showApiPanel
                ? "border-[#00a884] bg-[#e7fce3] text-[#008069]"
                : "border-neutral-300 bg-white hover:bg-neutral-50 text-slate-700"
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>API Setup &amp; Guide PDF</span>
          </button>

          <button
            type="button"
            onClick={() => setShowAddOrder(true)}
            className="cc-press cc-pill bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Order</span>
          </button>

          <button
            type="button"
            onClick={() => void refreshData()}
            disabled={refreshing}
            className="cc-press cc-pill bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </button>
        </div>
      </div>

      {showApiPanel && (
        <OrdersApiGuidePanel
          apiIntegration={data.apiIntegration}
          copiedKey={copiedKey}
          rotatingKey={rotatingKey}
          onCopy={handleCopy}
          onRotateKey={() => void handleRotateKey()}
        />
      )}

      {/* Primary View Tabs: Orders vs Quotations */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="cc-segmented">
          <button
            type="button"
            onClick={() => setActiveTab("ORDERS")}
            className={`cc-segmented-item inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold tabular-nums cursor-pointer ${
              activeTab === "ORDERS"
                ? "bg-white text-slate-900 shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            <span>Orders ({data.orders.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("QUOTATIONS")}
            className={`cc-segmented-item inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold tabular-nums cursor-pointer ${
              activeTab === "QUOTATIONS"
                ? "bg-white text-slate-900 shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Quotations ({data.quotations.length})</span>
          </button>
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              activeTab === "ORDERS"
                ? "Search order #, customer, phone, item, AWB..."
                : "Search quotation customer, phone, link..."
            }
            className="w-full rounded-xl border border-neutral-300 bg-white pl-8 pr-3 py-2 text-xs"
          />
        </div>
      </div>

      {/* 6-Stage Order Filter Bar */}
      {activeTab === "ORDERS" && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setStatusFilter("ALL")}
            className={`cc-press cc-pill cc-pill-sm text-xs font-semibold tabular-nums cursor-pointer ${
              statusFilter === "ALL"
                ? "bg-slate-900 text-white shadow-2xs"
                : "bg-white border border-neutral-200 text-slate-700 hover:bg-neutral-50"
            }`}
          >
            <span>All ({data.orders.length})</span>
          </button>
          {ORDER_PROCESS_STEPS.map((st) => (
            <button
              key={st.key}
              type="button"
              onClick={() => setStatusFilter(st.key)}
              title={st.hint}
              className={`cc-press cc-pill cc-pill-sm text-xs font-semibold tabular-nums cursor-pointer ${
                statusFilter === st.key
                  ? "bg-[#00a884] text-white shadow-2xs"
                  : "bg-white border border-neutral-200 text-slate-700 hover:bg-neutral-50"
              }`}
            >
              <span>
                {st.label} ({data.stageCounts[st.key] ?? 0})
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Main Table Surface */}
      <div className="rounded-2xl border border-neutral-200/80 bg-white cc-bubble-surface overflow-hidden">
        {loadError ? (
          <div className="p-6">
            <ElementErrorState
              title="Could not load orders"
              message={loadError}
              onRetry={() => void refreshData()}
              retrying={refreshing}
            />
          </div>
        ) : refreshing && data.orders.length === 0 && data.quotations.length === 0 ? (
          <div className="p-4">
            <TableRowsSkeleton rows={5} />
          </div>
        ) : activeTab === "ORDERS" ? (
          filteredOrders.length === 0 ? (
            <div className="p-10 text-center space-y-2.5">
              <ClipboardList className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">
                No orders yet
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Orders sent from your third-party billing software via{" "}
                <code className="font-mono text-slate-700">POST api.ccapl.cc/v1/orders/insert</code>{" "}
                will show up here right away.
              </p>
              <div className="pt-1 flex justify-center gap-2">
                <a
                  href="/downloads/Classic-Concepts-Orders-Quotations-API-Guide.pdf"
                  download="Classic-Concepts-Orders-Quotations-API-Guide.pdf"
                  className="cc-pill cc-pill-sm border border-neutral-300 bg-white hover:bg-neutral-50 text-xs font-semibold text-slate-700"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Setup PDF</span>
                </a>
                <button
                  type="button"
                  onClick={() => setShowAddOrder(true)}
                  className="cc-pill cc-pill-sm bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-semibold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Test Order</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs min-w-[920px]">
                <thead className="bg-slate-50 border-b border-neutral-200 text-slate-600 uppercase text-[11px]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Order No</th>
                    <th className="px-4 py-3 font-semibold">Customer</th>
                    <th className="px-4 py-3 font-semibold">Item &amp; Qty</th>
                    <th className="px-4 py-3 font-semibold">Amounts (₹)</th>
                    <th className="px-4 py-3 font-semibold">Dispatch &amp; Courier</th>
                    <th className="px-4 py-3 font-semibold">Order Status</th>
                    <th className="px-4 py-3 font-semibold">Msg Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {filteredOrders.map((o) => (
                    <tr key={o.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-mono font-bold text-slate-900">
                          {o.orderno}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {o.externalOrderId !== null ? `ID #${o.externalOrderId}` : o.source}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">
                          {o.custname}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {o.custmobile}
                        </div>
                        {o.salesperson && (
                          <div className="text-[10.5px] text-slate-500">
                            By {o.salesperson}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 max-w-[230px]">
                        <div className="text-slate-900 font-medium truncate" title={o.itemname}>
                          {o.itemname}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Qty: {o.qty}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11.5px]">
                        <div className="font-bold text-slate-900">₹{o.ordamt}</div>
                        <div className="text-emerald-700">Paid: ₹{o.paidamt}</div>
                        <div className={Number(o.dueamt) > 0 ? "text-amber-700 font-semibold" : "text-slate-400"}>
                          Due: ₹{o.dueamt}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-slate-800 font-medium">
                          {o.courierName || "Courier not set"}
                        </div>
                        {o.awbNo && (
                          <div className="font-mono text-[11px] text-[#008069]">
                            AWB: {o.awbNo}
                          </div>
                        )}
                        {o.dispatchdate && (
                          <div className="text-[11px] text-slate-500">
                            Date: {o.dispatchdate}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`cc-pill cc-pill-sm text-[10.5px] font-semibold capitalize ${orderStatusBadgeClass(
                            o.orderstatus
                          )}`}
                        >
                          <span>{o.orderstatus}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`cc-pill cc-pill-sm text-[10.5px] font-semibold capitalize ${msgStatusBadgeClass(
                            o.msgstatus
                          )}`}
                        >
                          <span>{o.msgstatus}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedOrder(o)}
                            className="cc-pill cc-pill-sm border border-neutral-300 bg-white hover:bg-neutral-50 text-[11px] font-semibold text-slate-700 cursor-pointer"
                          >
                            <span>Details</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setTemplateTarget({ kind: "ORDER", order: o })}
                            className="cc-pill cc-pill-sm bg-[#00a884] hover:bg-[#008f6f] text-white text-[11px] font-semibold cursor-pointer"
                          >
                            <Send className="w-3 h-3" />
                            <span>Template</span>
                          </button>
                          {o.conversationId && (
                            <Link
                              href={`/dashboard/inbox?chat=${encodeURIComponent(o.conversationId)}`}
                              title="Open Customer Chat"
                              className="p-1.5 rounded-lg border border-neutral-200 bg-white hover:bg-neutral-50 text-[#008069]"
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                            </Link>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : filteredQuotations.length === 0 ? (
          <div className="p-10 text-center space-y-2.5">
            <FileSpreadsheet className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-800">
              No quotations received yet
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Quotations sent via{" "}
              <code className="font-mono text-slate-700">POST api.ccapl.cc/v1/quotations/insert</code>{" "}
              with quotation link, customer name, and phone number will appear here ready to send.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[760px]">
              <thead className="bg-slate-50 border-b border-neutral-200 text-slate-600 uppercase text-[11px]">
                <tr>
                  <th className="px-4 py-3 font-semibold">Customer</th>
                  <th className="px-4 py-3 font-semibold">Quotation Link</th>
                  <th className="px-4 py-3 font-semibold">Info</th>
                  <th className="px-4 py-3 font-semibold">Msg Status</th>
                  <th className="px-4 py-3 font-semibold">Received</th>
                  <th className="px-4 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {filteredQuotations.map((qt) => (
                  <tr key={qt.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{qt.custname}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {qt.custmobile}
                      </div>
                    </td>
                    <td className="px-4 py-3 max-w-[260px]">
                      <div className="flex items-center gap-1.5">
                        <a
                          href={qt.quotationLink}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-[11.5px] text-[#008069] hover:underline truncate"
                        >
                          <FileText className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{qt.quotationLink}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                        <button
                          type="button"
                          onClick={() => handleCopy(qt.id, qt.quotationLink)}
                          title="Copy quotation link"
                          className="p-1 rounded hover:bg-neutral-100 text-slate-500 cursor-pointer shrink-0"
                        >
                          {copiedKey === qt.id ? (
                            <Check className="w-3 h-3 text-[#008069]" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {qt.quotationNo && (
                        <div className="font-mono font-semibold text-slate-800">
                          {qt.quotationNo}
                        </div>
                      )}
                      {qt.amount && (
                        <div className="text-[11px] font-mono text-slate-700">
                          ₹{qt.amount}
                        </div>
                      )}
                      {qt.notes && (
                        <div className="text-[11px] text-slate-500 truncate max-w-[200px]">
                          {qt.notes}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`cc-pill cc-pill-sm text-[10.5px] font-semibold capitalize ${msgStatusBadgeClass(
                          qt.msgstatus
                        )}`}
                      >
                        <span>{qt.msgstatus}</span>
                      </span>
                    </td>
                    <td className="px-4 py-3 text-[11px] text-slate-500 whitespace-nowrap">
                      {formatDateTimeShortIst(qt.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setTemplateTarget({ kind: "QUOTATION", quotation: qt })
                          }
                          className="cc-pill cc-pill-sm bg-[#00a884] hover:bg-[#008f6f] text-white text-[11px] font-semibold cursor-pointer"
                        >
                          <Send className="w-3 h-3" />
                          <span>Send Template</span>
                        </button>
                        {qt.conversationId && (
                          <Link
                            href={`/dashboard/inbox?chat=${encodeURIComponent(
                              qt.conversationId
                            )}`}
                            title="Open Customer Chat"
                            className="p-1.5 rounded-lg border border-neutral-200 bg-white hover:bg-neutral-50 text-[#008069]"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <OrderDetailModal
        order={selectedOrder}
        saving={savingOrder}
        onClose={() => setSelectedOrder(null)}
        onSaveUpdate={handleSaveOrderUpdate}
        onOpenSendTemplate={(order) => {
          setSelectedOrder(null);
          setTemplateTarget({ kind: "ORDER", order });
        }}
      />

      {templateTarget && (
        <TemplateSendDialog
          open={Boolean(templateTarget)}
          onClose={() => setTemplateTarget(null)}
          templates={data.approvedTemplates}
          windowOpen={false}
          rates={data.rates}
          customer={
            templateTarget.kind === "ORDER"
              ? {
                  name: templateTarget.order.custname,
                  phone:
                    templateTarget.order.customerPhone ||
                    templateTarget.order.custmobile,
                  companyName: null,
                  city: null,
                  latestOrderNumber: templateTarget.order.orderno,
                }
              : {
                  name: templateTarget.quotation.custname,
                  phone:
                    templateTarget.quotation.customerPhone ||
                    templateTarget.quotation.custmobile,
                  companyName: null,
                  city: null,
                  latestOrderNumber: null,
                }
          }
          onSend={handleSendTemplateSubmit}
        />
      )}

      {showAddOrder &&
        (() => {
          const addModal = (
            <div
              onClick={() => !savingOrder && setShowAddOrder(false)}
              className="fixed inset-0 z-[900] bg-slate-900/50 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
              role="dialog"
              aria-modal="true"
            >
              <form
                onClick={(e) => e.stopPropagation()}
                onSubmit={handleCreateManualOrder}
                className="w-full sm:max-w-xl max-h-[92dvh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl border border-neutral-200/80 shadow-2xl overflow-hidden my-auto cc-modal-in text-xs"
              >
                <div className="px-5 py-3.5 border-b border-neutral-200 bg-[#f0f2f5] flex items-center justify-between shrink-0">
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <Truck className="w-4 h-4 text-[#008069]" />
                    <span>Add Order (Matching Third-Party Schema)</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowAddOrder(false)}
                    className="p-1.5 rounded-lg hover:bg-neutral-200/70 text-slate-500 hover:text-slate-900 cursor-pointer"
                    aria-label="Close add order modal"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Order Number (orderno) *
                </label>
                <input
                  type="text"
                  required
                  value={addForm.orderno}
                  onChange={(e) => setAddForm({ ...addForm, orderno: e.target.value })}
                  placeholder="ORD-2026-101"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  External ID (id, optional number)
                </label>
                <input
                  type="number"
                  value={addForm.id}
                  onChange={(e) => setAddForm({ ...addForm, id: e.target.value })}
                  placeholder="1042"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Customer Name (custname) *
                </label>
                <input
                  type="text"
                  required
                  value={addForm.custname}
                  onChange={(e) => setAddForm({ ...addForm, custname: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Customer Mobile (custmobile) *
                </label>
                <input
                  type="text"
                  required
                  value={addForm.custmobile}
                  onChange={(e) => setAddForm({ ...addForm, custmobile: e.target.value })}
                  placeholder="9848012345"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">
                  Item Name (itemname) *
                </label>
                <input
                  type="text"
                  required
                  value={addForm.itemname}
                  onChange={(e) => setAddForm({ ...addForm, itemname: e.target.value })}
                  placeholder="Clear Acrylic Podium CCP-053"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Qty (qty)
                </label>
                <input
                  type="text"
                  value={addForm.qty}
                  onChange={(e) => setAddForm({ ...addForm, qty: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Order Amount (ordamt)
                </label>
                <input
                  type="text"
                  value={addForm.ordamt}
                  onChange={(e) => setAddForm({ ...addForm, ordamt: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Paid Amount (paidamt)
                </label>
                <input
                  type="text"
                  value={addForm.paidamt}
                  onChange={(e) => setAddForm({ ...addForm, paidamt: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Due Amount (dueamt)
                </label>
                <input
                  type="text"
                  value={addForm.dueamt}
                  onChange={(e) => setAddForm({ ...addForm, dueamt: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Salesperson
                </label>
                <input
                  type="text"
                  value={addForm.salesperson}
                  onChange={(e) => setAddForm({ ...addForm, salesperson: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Dispatch Date
                </label>
                <input
                  type="text"
                  value={addForm.dispatchdate}
                  onChange={(e) => setAddForm({ ...addForm, dispatchdate: e.target.value })}
                  placeholder="2026-12-05"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Courier Name (courierName)
                </label>
                <input
                  type="text"
                  value={addForm.courierName}
                  onChange={(e) => setAddForm({ ...addForm, courierName: e.target.value })}
                  placeholder="Delhivery"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2"
                />
              </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      AWB Number (awbNo)
                    </label>
                    <input
                      type="text"
                      value={addForm.awbNo}
                      onChange={(e) => setAddForm({ ...addForm, awbNo: e.target.value })}
                      className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-neutral-200">
                  <button
                    type="button"
                    onClick={() => setShowAddOrder(false)}
                    className="cc-pill border border-neutral-300 bg-white hover:bg-neutral-50 font-semibold text-slate-700 cursor-pointer"
                  >
                    <span>Cancel</span>
                  </button>
                  <button
                    type="submit"
                    disabled={savingOrder}
                    className="cc-pill bg-[#00a884] hover:bg-[#008f6f] text-white font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <span>{savingOrder ? "Saving..." : "Save Order"}</span>
                  </button>
                </div>
                </div>
              </form>
            </div>
          );
          return typeof document === "undefined"
            ? addModal
            : createPortal(addModal, document.body);
        })()}
    </div>
  );
}
