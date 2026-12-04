"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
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
  Plus,
  RefreshCw,
  Search,
  Truck,
  X,
} from "lucide-react";
import { Badge } from "@astryxdesign/core/Badge";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import {
  Table,
  pixel,
  proportional,
  type TableColumn,
} from "@astryxdesign/core/Table";
import {
  ElementErrorState,
  TableRowsSkeleton,
  WhatsAppLogoIcon,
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
  msgStatusBadgeVariant,
  normalizeStageKey,
  orderStageBadgeVariant,
  type OrderItemRow,
  type OrdersDashboardPayload,
  type QuotationItemRow,
} from "./orders-types";

type OrderTableRow = OrderItemRow & Record<string, unknown>;
type QuotationTableRow = QuotationItemRow & Record<string, unknown>;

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

  const orderColumns = useMemo<TableColumn<OrderTableRow>[]>(
    () => [
      {
        key: "orderno",
        header: "Order No",
        width: pixel(145),
        renderCell: (o) => (
          <div className="min-w-0 space-y-0.5">
            <div className="font-mono font-bold text-slate-900 truncate" title={o.orderno}>
              {o.orderno}
            </div>
            <div className="text-[11px] text-slate-500 font-mono truncate">
              {o.externalOrderId !== null ? `ID #${o.externalOrderId}` : o.source}
            </div>
          </div>
        ),
      },
      {
        key: "custname",
        header: "Customer",
        width: proportional(1.25, { minWidth: 165 }),
        renderCell: (o) => (
          <div className="min-w-0 space-y-0.5">
            <div className="font-semibold text-slate-900 truncate" title={o.custname}>
              {o.custname}
            </div>
            <div className="font-mono text-[11px] text-slate-500 tabular-nums truncate">
              {o.custmobile}
            </div>
            {o.salesperson && (
              <div className="text-[10.5px] text-slate-500 truncate">
                By {o.salesperson}
              </div>
            )}
          </div>
        ),
      },
      {
        key: "itemname",
        header: "Item & Qty",
        width: proportional(1.6, { minWidth: 195 }),
        renderCell: (o) => (
          <div className="min-w-0 space-y-0.5">
            <div className="text-slate-900 font-medium truncate" title={o.itemname}>
              {o.itemname}
            </div>
            <div className="text-[11px] text-slate-500 tabular-nums">
              Qty: {o.qty}
            </div>
          </div>
        ),
      },
      {
        key: "ordamt",
        header: "Amounts (₹)",
        width: pixel(135),
        renderCell: (o) => (
          <div className="font-mono text-[11.5px] tabular-nums space-y-0.5">
            <div className="font-bold text-slate-900">₹{o.ordamt}</div>
            <div className="text-emerald-700">Paid: ₹{o.paidamt}</div>
            <div className={Number(o.dueamt) > 0 ? "text-amber-700 font-semibold" : "text-slate-400"}>
              Due: ₹{o.dueamt}
            </div>
          </div>
        ),
      },
      {
        key: "dispatch",
        header: "Dispatch & Courier",
        width: proportional(1.2, { minWidth: 160 }),
        renderCell: (o) => (
          <div className="min-w-0 space-y-0.5">
            <div className="text-slate-800 font-medium truncate" title={o.courierName || "Courier not set"}>
              {o.courierName || "Courier not set"}
            </div>
            {o.awbNo && (
              <div className="font-mono text-[11px] text-[#008069] truncate" title={o.awbNo}>
                AWB: {o.awbNo}
              </div>
            )}
            {o.dispatchdate && (
              <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                {o.dispatchdate}
              </div>
            )}
          </div>
        ),
      },
      {
        key: "orderstatus",
        header: "Order Status",
        width: pixel(128),
        renderCell: (o) => (
          <Badge
            variant={orderStageBadgeVariant(o.orderstatus)}
            label={o.orderstatus}
          />
        ),
      },
      {
        key: "msgstatus",
        header: "Msg Status",
        width: pixel(110),
        renderCell: (o) => (
          <Badge
            variant={msgStatusBadgeVariant(o.msgstatus)}
            label={o.msgstatus}
          />
        ),
      },
      {
        key: "actions",
        header: "Actions",
        width: pixel(225),
        align: "end",
        renderCell: (o) => (
          <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
            <button
              type="button"
              onClick={() => setSelectedOrder(o)}
              className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
            >
              Details
            </button>
            <button
              type="button"
              onClick={() => setTemplateTarget({ kind: "ORDER", order: o })}
              className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer"
            >
              <WhatsAppLogoIcon className="w-3 h-3" />
              <span>Template</span>
            </button>
            {o.conversationId && (
              <Link
                href={`/dashboard/inbox?chat=${encodeURIComponent(o.conversationId)}`}
                title="Open WhatsApp Chat"
                aria-label={`Open WhatsApp chat for ${o.custname}`}
                className="p-1.5 rounded-lg border border-neutral-200 bg-white hover:bg-[#e8f5f0] text-[#008069] shrink-0"
              >
                <WhatsAppLogoIcon className="w-3.5 h-3.5" />
              </Link>
            )}
          </div>
        ),
      },
    ],
    []
  );

  const quotationColumns = useMemo<TableColumn<QuotationTableRow>[]>(
    () => [
      {
        key: "custname",
        header: "Customer",
        width: proportional(1.2, { minWidth: 165 }),
        renderCell: (qt) => (
          <div className="min-w-0 space-y-0.5">
            <div className="font-semibold text-slate-900 truncate" title={qt.custname}>
              {qt.custname}
            </div>
            <div className="font-mono text-[11px] text-slate-500 tabular-nums truncate">
              {qt.custmobile}
            </div>
          </div>
        ),
      },
      {
        key: "quotationLink",
        header: "Quotation Link",
        width: proportional(1.9, { minWidth: 230 }),
        renderCell: (qt) => (
          <div className="flex items-center gap-1.5 min-w-0">
            <a
              href={qt.quotationLink}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-[11.5px] text-[#008069] hover:underline truncate min-w-0"
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{qt.quotationLink}</span>
              <ExternalLink className="w-3 h-3 shrink-0" />
            </a>
            <button
              type="button"
              onClick={() => handleCopy(qt.id, qt.quotationLink)}
              title="Copy quotation link"
              aria-label="Copy quotation link"
              className="p-1 rounded hover:bg-neutral-100 text-slate-500 cursor-pointer shrink-0"
            >
              {copiedKey === qt.id ? (
                <Check className="w-3 h-3 text-[#008069]" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
          </div>
        ),
      },
      {
        key: "info",
        header: "Quotation Info",
        width: proportional(1.2, { minWidth: 165 }),
        renderCell: (qt) => (
          <div className="min-w-0 space-y-0.5">
            {qt.quotationNo && (
              <div className="font-mono font-semibold text-slate-800 truncate">
                {qt.quotationNo}
              </div>
            )}
            {qt.amount && (
              <div className="text-[11px] font-mono text-slate-700 tabular-nums">
                ₹{qt.amount}
              </div>
            )}
            {qt.notes && (
              <div className="text-[11px] text-slate-500 truncate" title={qt.notes}>
                {qt.notes}
              </div>
            )}
          </div>
        ),
      },
      {
        key: "msgstatus",
        header: "Msg Status",
        width: pixel(115),
        renderCell: (qt) => (
          <Badge
            variant={msgStatusBadgeVariant(qt.msgstatus)}
            label={qt.msgstatus}
          />
        ),
      },
      {
        key: "createdAt",
        header: "Received",
        width: pixel(155),
        renderCell: (qt) => (
          <span className="text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
            {formatDateTimeShortIst(qt.createdAt)}
          </span>
        ),
      },
      {
        key: "actions",
        header: "Actions",
        width: pixel(190),
        align: "end",
        renderCell: (qt) => (
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setTemplateTarget({ kind: "QUOTATION", quotation: qt })}
              className="cc-btn cc-btn-sm cc-btn-primary text-[11px] cursor-pointer"
            >
              <WhatsAppLogoIcon className="w-3 h-3" />
              <span>Template</span>
            </button>
            {qt.conversationId && (
              <Link
                href={`/dashboard/inbox?chat=${encodeURIComponent(qt.conversationId)}`}
                title="Open WhatsApp Chat"
                aria-label={`Open WhatsApp chat for ${qt.custname}`}
                className="p-1.5 rounded-lg border border-neutral-200 bg-white hover:bg-[#e7fce3] text-[#008069] shrink-0"
              >
                <WhatsAppLogoIcon className="w-3.5 h-3.5" />
              </Link>
            )}
          </div>
        ),
      },
    ],
    [copiedKey]
  );

  return (
    <div className="w-full min-w-0 flex-1 px-4 sm:px-6 py-5 space-y-4 cc-page-in">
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

      {/* Clean Header (Zero Decorative Eyebrow) */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Orders &amp; Quotations
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Track order progress from Pending to Delivered, update courier tracking, and send WhatsApp order or quotation templates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {(data.apiIntegration?.canViewFullKey ||
            data.apiIntegration?.canRotateApiKey) && (
            <button
              type="button"
              onClick={() => setShowApiPanel((v) => !v)}
              className={`cc-press cc-btn cc-btn-sm border cursor-pointer ${
                showApiPanel
                  ? "border-[#008069] bg-[#e8f5f0] text-[#008069]"
                  : "border-neutral-300 bg-white hover:bg-neutral-50 text-slate-700"
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>API Setup &amp; Guide PDF</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowAddOrder(true)}
            className="cc-press cc-btn cc-btn-sm cc-btn-primary cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Order</span>
          </button>

          <button
            type="button"
            onClick={() => void refreshData()}
            disabled={refreshing}
            className="cc-press cc-btn cc-btn-sm bg-slate-900 hover:bg-slate-800 text-white cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </button>
        </div>
      </div>

      {showApiPanel &&
        (data.apiIntegration?.canViewFullKey ||
          data.apiIntegration?.canRotateApiKey) && (
        <OrdersApiGuidePanel
          apiIntegration={data.apiIntegration}
          copiedKey={copiedKey}
          rotatingKey={rotatingKey}
          onCopy={handleCopy}
          onRotateKey={() => void handleRotateKey()}
        />
      )}

      {/* Unified Full-Width Control & Table Frame (Locks Column & Page Width Across Tabs) */}
      <div className="w-full min-w-0 rounded-2xl border border-neutral-200/85 bg-white cc-bubble-surface overflow-hidden">
        <div className="p-4 border-b border-neutral-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabList
              value={activeTab}
              onChange={(val) => setActiveTab(val as "ORDERS" | "QUOTATIONS")}
              size="sm"
            >
              <Tab
                value="ORDERS"
                label="Orders"
                icon={<ClipboardList className="w-3.5 h-3.5" />}
                endContent={
                  <Badge
                    variant={activeTab === "ORDERS" ? "teal" : "neutral"}
                    label={data.orders.length}
                  />
                }
              />
              <Tab
                value="QUOTATIONS"
                label="Quotations"
                icon={<FileSpreadsheet className="w-3.5 h-3.5" />}
                endContent={
                  <Badge
                    variant={activeTab === "QUOTATIONS" ? "teal" : "neutral"}
                    label={data.quotations.length}
                  />
                }
              />
            </TabList>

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
                className="w-full rounded-xl border border-neutral-300 bg-white pl-8 pr-3 py-1.5 text-xs focus:outline-none focus:border-[#00a884]"
              />
            </div>
          </div>

          {activeTab === "ORDERS" && (
            <div className="flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-neutral-100">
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
                      ? "bg-[#008069] text-white shadow-2xs"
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
        </div>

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
          <>
            {/* Mobile Cards (< md) */}
            <div className="md:hidden divide-y divide-neutral-200">
              {filteredOrders.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="No orders match"
                    description={
                      data.apiIntegration?.canViewFullKey ||
                      data.apiIntegration?.canRotateApiKey
                        ? "Orders sent from your billing software via POST api.ccapl.cc/v1/orders/insert will appear here."
                        : "Synced orders or orders added by your team will appear here."
                    }
                    icon={<ClipboardList className="w-7 h-7 text-slate-400" />}
                    isCompact
                    actions={
                      <button
                        type="button"
                        onClick={() => setShowAddOrder(true)}
                        className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Order</span>
                      </button>
                    }
                  />
                </div>
              ) : (
                filteredOrders.map((o) => (
                  <div key={o.id} className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-slate-900">{o.orderno}</div>
                        <div className="font-semibold text-slate-800 truncate">{o.custname}</div>
                        <div className="font-mono text-[11px] text-slate-500">{o.custmobile}</div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <Badge variant={orderStageBadgeVariant(o.orderstatus)} label={o.orderstatus} />
                        <Badge variant={msgStatusBadgeVariant(o.msgstatus)} label={`Msg: ${o.msgstatus}`} />
                      </div>
                    </div>
                    <div className="text-slate-700 font-medium [overflow-wrap:anywhere]">
                      {o.itemname} <span className="text-slate-500 font-normal">(Qty: {o.qty})</span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600">
                      <span>Order: ₹{o.ordamt} • Due: ₹{o.dueamt}</span>
                      <span>{o.courierName || "Courier not set"}{o.awbNo ? ` • ${o.awbNo}` : ""}</span>
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setSelectedOrder(o)}
                        className="flex-1 py-2 rounded-lg border border-neutral-300 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
                      >
                        Details
                      </button>
                      <button
                        type="button"
                        onClick={() => setTemplateTarget({ kind: "ORDER", order: o })}
                        className="flex-1 cc-btn cc-btn-sm cc-btn-primary cursor-pointer"
                      >
                        <WhatsAppLogoIcon className="w-3.5 h-3.5" />
                        <span>Template</span>
                      </button>
                      {o.conversationId && (
                        <Link
                          href={`/dashboard/inbox?chat=${encodeURIComponent(o.conversationId)}`}
                          aria-label={`Open WhatsApp chat for ${o.custname}`}
                          className="p-2 rounded-lg border border-neutral-200 bg-white text-[#008069]"
                        >
                          <WhatsAppLogoIcon className="w-4 h-4" />
                        </Link>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Desktop Astryx Fixed-Column Table (md+) */}
            <div className="hidden md:block overflow-x-auto">
              <div className="min-w-[1040px]">
              <Table
                data={filteredOrders as OrderTableRow[]}
                columns={orderColumns}
                idKey="id"
                density="balanced"
                dividers="rows"
                verticalAlign="top"
                textOverflow="wrap"
                hasHover
                emptyState={
                  <EmptyState
                    title="No orders yet"
                    description={
                      data.apiIntegration?.canViewFullKey ||
                      data.apiIntegration?.canRotateApiKey
                        ? "Orders sent via POST api.ccapl.cc/v1/orders/insert will show up here right away."
                        : "Synced customer orders and tracking updates will appear here right away."
                    }
                    icon={<ClipboardList className="w-8 h-8 text-slate-400" />}
                    actions={
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {(data.apiIntegration?.canViewFullKey ||
                          data.apiIntegration?.canRotateApiKey) && (
                          <a
                            href="/downloads/Classic-Concepts-Orders-Quotations-API-Guide.pdf"
                            download="Classic-Concepts-Orders-Quotations-API-Guide.pdf"
                            className="cc-btn cc-btn-sm cc-btn-secondary"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download Setup PDF</span>
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => setShowAddOrder(true)}
                          className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add Order</span>
                        </button>
                      </div>
                    }
                  />
                }
              />
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Mobile Quotation Cards (< md) */}
            <div className="md:hidden divide-y divide-neutral-200">
              {filteredQuotations.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="No quotations received yet"
                    description={
                      data.apiIntegration?.canViewFullKey ||
                      data.apiIntegration?.canRotateApiKey
                        ? "Quotations sent via POST api.ccapl.cc/v1/quotations/insert will appear here ready to send."
                        : "Quotations synced from your billing desk will appear here ready to send on WhatsApp."
                    }
                    icon={<FileSpreadsheet className="w-7 h-7 text-slate-400" />}
                    isCompact
                  />
                </div>
              ) : (
                filteredQuotations.map((qt) => (
                  <div key={qt.id} className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">{qt.custname}</div>
                        <div className="font-mono text-[11px] text-slate-500">{qt.custmobile}</div>
                      </div>
                      <Badge variant={msgStatusBadgeVariant(qt.msgstatus)} label={qt.msgstatus} />
                    </div>
                    <a
                      href={qt.quotationLink}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1.5 font-mono text-[11px] text-[#008069] [overflow-wrap:anywhere]"
                    >
                      <FileText className="w-3.5 h-3.5 shrink-0" />
                      <span>{qt.quotationLink}</span>
                    </a>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setTemplateTarget({ kind: "QUOTATION", quotation: qt })}
                        className="flex-1 cc-btn cc-btn-sm cc-btn-primary cursor-pointer"
                      >
                        <WhatsAppLogoIcon className="w-3.5 h-3.5" />
                        <span>Send Template</span>
                      </button>
                      {qt.conversationId && (
                        <Link
                          href={`/dashboard/inbox?chat=${encodeURIComponent(qt.conversationId)}`}
                          aria-label={`Open WhatsApp chat for ${qt.custname}`}
                          className="p-2 rounded-lg border border-neutral-200 bg-white text-[#008069]"
                        >
                          <WhatsAppLogoIcon className="w-4 h-4" />
                        </Link>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Desktop Astryx Fixed-Column Quotations Table (md+) */}
            <div className="hidden md:block overflow-x-auto">
              <div className="min-w-[980px]">
              <Table
                data={filteredQuotations as QuotationTableRow[]}
                columns={quotationColumns}
                idKey="id"
                density="balanced"
                dividers="rows"
                verticalAlign="top"
                textOverflow="wrap"
                hasHover
                emptyState={
                  <EmptyState
                    title="No quotations received yet"
                    description={
                      data.apiIntegration?.canViewFullKey ||
                      data.apiIntegration?.canRotateApiKey
                        ? "Quotations sent via POST api.ccapl.cc/v1/quotations/insert with link, name, and phone will appear here."
                        : "Quotations synced from your billing desk will appear here ready to send on WhatsApp."
                    }
                    icon={<FileSpreadsheet className="w-8 h-8 text-slate-400" />}
                  />
                }
              />
              </div>
            </div>
          </>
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
              className="fixed inset-0 z-[900] bg-slate-900/50 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden"
              role="dialog"
              aria-modal="true"
            >
              <form
                onClick={(e) => e.stopPropagation()}
                onSubmit={handleCreateManualOrder}
                className="w-full sm:max-w-xl max-h-[88dvh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl border border-neutral-200/80 shadow-2xl overflow-hidden cc-modal-in text-xs"
              >
                <div className="px-5 py-3.5 border-b border-neutral-200 bg-[#f0f2f5] flex items-center justify-between shrink-0">
                  <h3 className="font-display text-sm font-semibold text-[#111b21] flex items-center gap-2">
                    <Truck className="w-4 h-4 text-[#008069]" />
                    <span>Add New Order</span>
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

                <div className="flex-1 min-h-0 overflow-y-auto scroll-contain p-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Order Number *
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
                  External Reference ID (optional number)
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
                  Customer Name *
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
                  Customer Mobile *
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
                  Item Name *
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
                  Quantity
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
                  Order Amount (₹)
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
                  Paid Amount (₹)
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
                  Due Amount (₹)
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
                  Courier Name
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
                      AWB Number
                    </label>
                    <input
                      type="text"
                      value={addForm.awbNo}
                      onChange={(e) => setAddForm({ ...addForm, awbNo: e.target.value })}
                      className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
                    />
                  </div>
                </div>

                </div>

                <div className="px-5 pt-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom,0px))] border-t border-neutral-200 bg-neutral-50/80 flex justify-end gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowAddOrder(false)}
                    className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingOrder}
                    className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
                  >
                    {savingOrder ? "Saving..." : "Save Order"}
                  </button>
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
