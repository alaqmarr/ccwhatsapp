"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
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
  ConfirmDialog,
  ElementErrorState,
  TableRowsSkeleton,
  WhatsAppLogoIcon,
  formatDateTimeShortIst,
} from "@cc/ui";
import {
  TemplateSendDialog,
  type TemplateSendPayload,
} from "@/components/TemplateSendDialog";
import {
  DASHBOARD_STALE_TIME_MS,
  dashboardKeys,
  fetchOrdersData,
} from "@/lib/dashboard-queries";
import { getMappedTemplateNameForOrderStage } from "@/lib/template-variables";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
  useUrlParamState,
} from "@/lib/url-state";
import { OrderDetailModal } from "./OrderDetailModal";
import { OrdersApiGuidePanel } from "./OrdersApiGuidePanel";
import {
  ORDER_PROCESS_STEPS,
  computeDueAmount,
  formatMsgStatusLabel,
  formatOrderSourceLabel,
  formatOrderStageLabel,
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
  const queryClient = useQueryClient();
  const ordersQuery = useQuery<OrdersDashboardPayload, Error>({
    queryKey: dashboardKeys.orders,
    queryFn: fetchOrdersData,
    initialData,
    staleTime: DASHBOARD_STALE_TIME_MS,
  });
  const refetchOrders = ordersQuery.refetch;
  const data = ordersQuery.data ?? initialData;
  const [activeTab, setActiveTab] = useState<"ORDERS" | "QUOTATIONS">("ORDERS");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [query, setQuery] = useState<string>("");
  const refreshing = ordersQuery.isFetching;
  const loadError = ordersQuery.error?.message ?? "";
  const [toast, setToast] = useState("");
  const [toastVariant, setToastVariant] = useState<"success" | "error">("success");
  const [showApiPanel, setShowApiPanel] = useState(false);
  const [copiedKey, setCopiedKey] = useState("");
  const [rotatingKey, setRotatingKey] = useState(false);
  const [confirmRotateOpen, setConfirmRotateOpen] = useState(false);

  const [selectedOrder, setSelectedOrder] = useState<OrderItemRow | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const [detailError, setDetailError] = useState("");

  const [showAddOrder, setShowAddOrder] = useState(false);
  const [addOrderError, setAddOrderError] = useState("");
  const [visibleOrdersCount, setVisibleOrdersCount] = useState(50);
  const [visibleQuotationsCount, setVisibleQuotationsCount] = useState(50);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addOrderNoRef = useRef<HTMLInputElement | null>(null);
  const addModalMouseDownOnBackdropRef = useRef(false);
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
    | { kind: "ORDER"; order: OrderItemRow; targetStage?: string }
    | { kind: "QUOTATION"; quotation: QuotationItemRow }
    | null
  >(null);

  const ordersUrlHydratedRef = useRef(false);
  const ordersFromPopstateRef = useRef(false);
  const pendingRestoreOrderIdRef = useRef<string | null>(null);

  useEffect(() => {
    const sp = getClientSearchParams();
    const t = (sp.get("tab") || "").toUpperCase();
    if (t === "QUOTATIONS" || t === "ORDERS") {
      setActiveTab(t);
    }
    const st = sp.get("status");
    if (st && st.trim()) {
      setStatusFilter(st.trim());
    }
    const qParam = sp.get("q");
    if (qParam && qParam.trim()) {
      setQuery(qParam);
    }
    const ordId = sp.get("order");
    if (ordId && ordId.trim()) {
      pendingRestoreOrderIdRef.current = ordId.trim();
    }
    ordersUrlHydratedRef.current = true;
  }, []);

  useEffect(() => {
    const targetId = pendingRestoreOrderIdRef.current;
    if (!targetId) return;
    const match = data.orders.find((o) => o.id === targetId);
    if (match) {
      pendingRestoreOrderIdRef.current = null;
      setSelectedOrder(match);
    }
  }, [data.orders]);

  usePopstateSync((params) => {
    ordersFromPopstateRef.current = true;
    const t = (params.get("tab") || "").toUpperCase();
    setActiveTab(t === "QUOTATIONS" ? "QUOTATIONS" : "ORDERS");
    setStatusFilter(params.get("status")?.trim() || "ALL");
    setQuery(params.get("q") || "");
    const ordId = params.get("order")?.trim() || null;
    if (ordId) {
      const found = data.orders.find((o) => o.id === ordId) || null;
      setSelectedOrder(found);
    } else {
      pendingRestoreOrderIdRef.current = null;
      setSelectedOrder(null);
    }
    setTimeout(() => {
      ordersFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!ordersUrlHydratedRef.current || ordersFromPopstateRef.current) return;
    syncUrlParams(
      {
        tab: activeTab === "QUOTATIONS" ? "QUOTATIONS" : null,
        status: statusFilter !== "ALL" ? statusFilter : null,
        q: query.trim() || null,
      },
      "replace"
    );
  }, [activeTab, statusFilter, query]);

  useEffect(() => {
    if (!ordersUrlHydratedRef.current || ordersFromPopstateRef.current) return;
    if (pendingRestoreOrderIdRef.current) return;
    syncUrlParams(
      { order: selectedOrder?.id || null },
      selectedOrder ? "push" : "replace"
    );
  }, [selectedOrder]);

  const activeOrderModal: string | null = showAddOrder
    ? "add"
    : showApiPanel
    ? "api"
    : null;
  const restoreOrderModal = useCallback((next: string | null) => {
    setShowAddOrder(next === "add");
    setShowApiPanel(next === "api");
  }, []);
  useUrlParamState("modal", activeOrderModal, restoreOrderModal, {
    mode: "push",
    closeMode: "replace",
    skipInitialSync: true,
  });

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
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!showAddOrder) return;
    const raf = window.requestAnimationFrame(() => {
      addOrderNoRef.current?.focus();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !savingOrder) {
        setShowAddOrder(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [showAddOrder, savingOrder]);

  const refreshData = useCallback(async () => {
    await refetchOrders();
  }, [refetchOrders]);

  useEffect(() => {
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const scheduleInvalidate = () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        void queryClient.invalidateQueries({ queryKey: dashboardKeys.orders });
      }, 600);
    };
    const u1 = subscribeRealtimeEvent("order:updated", scheduleInvalidate);
    const u2 = subscribeRealtimeEvent("quotation:updated", scheduleInvalidate);
    return () => {
      if (debounce) clearTimeout(debounce);
      u1();
      u2();
    };
  }, [queryClient]);

  function handleCopy(id: string, value: string) {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(id);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedKey("");
      copyTimerRef.current = null;
    }, 1800);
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
        setConfirmRotateOpen(false);
        showToast(json.error || "Could not generate a new key.", "error");
        return;
      }
      setConfirmRotateOpen(false);
      await refreshData();
      showToast("Generated a new API key.");
    } catch {
      setConfirmRotateOpen(false);
      showToast("Network error while generating a new API key.", "error");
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
    sendMappedTemplate?: boolean;
  }) {
    setSavingOrder(true);
    setDetailError("");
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
        const msg = json.error || "Could not update order.";
        setDetailError(msg);
        showToast(msg, "error");
        return;
      }
      setSelectedOrder(null);
      setDetailError("");
      await refreshData();
      const waSentName = json.whatsappUpdate?.sent
        ? String(json.whatsappUpdate.templateName || "")
        : "";
      showToast(
        waSentName
          ? `Updated order ${json.order?.orderno || ""} and sent "${waSentName}" on WhatsApp.`
          : `Updated order ${json.order?.orderno || ""}.`
      );
    } catch {
      const msg = "Network error while saving order changes.";
      setDetailError(msg);
      showToast(msg, "error");
    } finally {
      setSavingOrder(false);
    }
  }

  async function handleCreateManualOrder(e: React.FormEvent) {
    e.preventDefault();
    setSavingOrder(true);
    setAddOrderError("");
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
        const msg = json.error || "Could not save order.";
        setAddOrderError(msg);
        showToast(msg, "error");
        return;
      }
      setShowAddOrder(false);
      setAddOrderError("");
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
    } catch {
      const msg = "Network error while saving order.";
      setAddOrderError(msg);
      showToast(msg, "error");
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
    if (payload.buttonUrlSuffix) {
      components.push({
        type: "button",
        sub_type: "url",
        index: "0",
        parameters: [
          {
            type: "text",
            text: encodeURIComponent(payload.buttonUrlSuffix),
          },
        ],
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
          ...(payload.buttonUrlSuffix
            ? { buttonUrlSuffix: encodeURIComponent(payload.buttonUrlSuffix) }
            : {}),
          ...(templateTarget.kind === "ORDER"
            ? { orderno: templateTarget.order.orderno }
            : {}),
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
        const markRes = await fetch("/api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "mark_order_message_sent",
            orderId: templateTarget.order.id,
            currentOrderStatus: templateTarget.order.orderstatus,
          }),
        });
        const markJson = await markRes.json().catch(() => ({}));
        if (!markRes.ok || !markJson.ok) {
          return {
            ok: false,
            error: markJson.error || "Message sent, but order status did not update.",
          };
        }
      } else {
        const markRes = await fetch("/api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "mark_quotation_message_sent",
            quotationId: templateTarget.quotation.id,
            conversationId: sendJson.conversationId || null,
          }),
        });
        const markJson = await markRes.json().catch(() => ({}));
        if (!markRes.ok || !markJson.ok) {
          return {
            ok: false,
            error: markJson.error || "Message sent, but quotation status did not update.",
          };
        }
      }

      await refreshData();
      showToast(`Sent template "${payload.template.name}" to ${customerName}.`);
      return { ok: true };
    } catch {
      return { ok: false, error: "Network error while sending template." };
    }
  }

  useEffect(() => {
    setVisibleOrdersCount(50);
    setVisibleQuotationsCount(50);
  }, [statusFilter, query]);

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

  const visibleOrders = useMemo(
    () => filteredOrders.slice(0, visibleOrdersCount),
    [filteredOrders, visibleOrdersCount]
  );
  const visibleQuotations = useMemo(
    () => filteredQuotations.slice(0, visibleQuotationsCount),
    [filteredQuotations, visibleQuotationsCount]
  );

  const orderColumns = useMemo<TableColumn<OrderTableRow>[]>(
    () => [
      {
        key: "orderno",
        header: "Order No",
        width: pixel(128),
        renderCell: (o) => (
          <div className="min-w-0 space-y-0.5">
            <div className="font-mono font-bold text-neutral-900 truncate" title={o.orderno}>
              {o.orderno}
            </div>
            <div className="text-[11px] text-neutral-500 font-mono truncate">
              {o.externalOrderId !== null ? `ID #${o.externalOrderId}` : formatOrderSourceLabel(o.source)}
            </div>
          </div>
        ),
      },
      {
        key: "custname",
        header: "Customer",
        width: proportional(1.2, { minWidth: 145 }),
        renderCell: (o) => (
          <div className="min-w-0 space-y-0.5">
            <div className="font-semibold text-neutral-900 truncate" title={o.custname}>
              {o.custname}
            </div>
            <div className="font-mono text-[11px] text-neutral-500 tabular-nums truncate">
              {o.custmobile}
            </div>
            {o.salesperson && (
              <div className="text-[11px] text-neutral-500 truncate">
                By {o.salesperson}
              </div>
            )}
          </div>
        ),
      },
      {
        key: "itemname",
        header: "Item & Qty",
        width: proportional(1.4, { minWidth: 160 }),
        renderCell: (o) => (
          <div className="min-w-0 space-y-0.5">
            <div className="text-neutral-900 font-medium truncate" title={o.itemname}>
              {o.itemname}
            </div>
            <div className="text-[11px] text-neutral-500 tabular-nums">
              Qty: {o.qty}
            </div>
          </div>
        ),
      },
      {
        key: "ordamt",
        header: "Amounts (₹)",
        width: pixel(118),
        renderCell: (o) => (
          <div className="font-mono text-[11.5px] tabular-nums space-y-0.5">
            <div className="font-bold text-neutral-900">₹{o.ordamt}</div>
            <div className="text-emerald-700">Paid: ₹{o.paidamt}</div>
            <div className={Number(o.dueamt) > 0 ? "text-amber-700 font-semibold" : "text-neutral-500"}>
              Due: ₹{o.dueamt}
            </div>
          </div>
        ),
      },
      {
        key: "dispatch",
        header: "Dispatch & Courier",
        width: proportional(1.1, { minWidth: 140 }),
        renderCell: (o) => (
          <div className="min-w-0 space-y-0.5">
            <div className="text-neutral-800 font-medium truncate" title={o.courierName || "Courier not set"}>
              {o.courierName || "Courier not set"}
            </div>
            {o.awbNo && (
              <div className="font-mono text-[11px] text-[#008069] truncate" title={o.awbNo}>
                AWB: {o.awbNo}
              </div>
            )}
            {o.dispatchdate && (
              <div className="text-[11px] text-neutral-500 font-mono tabular-nums">
                {o.dispatchdate}
              </div>
            )}
          </div>
        ),
      },
      {
        key: "orderstatus",
        header: "Order Status",
        width: pixel(118),
        renderCell: (o) => (
          <Badge
            variant={orderStageBadgeVariant(o.orderstatus)}
            label={formatOrderStageLabel(o.orderstatus)}
          />
        ),
      },
      {
        key: "msgstatus",
        header: "Msg Status",
        width: pixel(96),
        renderCell: (o) => (
          <Badge
            variant={msgStatusBadgeVariant(o.msgstatus)}
            label={formatMsgStatusLabel(o.msgstatus)}
          />
        ),
      },
      {
        key: "actions",
        header: "Actions",
        width: pixel(210),
        align: "end",
        renderCell: (o) => (
          <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
            <button
              type="button"
              onClick={() => {
                setDetailError("");
                setSelectedOrder(o);
              }}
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
                className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg border border-neutral-200 bg-white hover:bg-[#e8f5f0] text-[#008069] shrink-0"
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
        width: proportional(1.15, { minWidth: 145 }),
        renderCell: (qt) => (
          <div className="min-w-0 space-y-0.5">
            <div className="font-semibold text-neutral-900 truncate" title={qt.custname}>
              {qt.custname}
            </div>
            <div className="font-mono text-[11px] text-neutral-500 tabular-nums truncate">
              {qt.custmobile}
            </div>
          </div>
        ),
      },
      {
        key: "quotationLink",
        header: "Quotation Link",
        width: proportional(1.8, { minWidth: 205 }),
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
              className="min-w-8 min-h-8 inline-flex items-center justify-center rounded hover:bg-neutral-100 text-neutral-500 hover:text-neutral-900 cursor-pointer shrink-0"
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
        width: proportional(1.15, { minWidth: 145 }),
        renderCell: (qt) => (
          <div className="min-w-0 space-y-0.5">
            {qt.quotationNo && (
              <div className="font-mono font-semibold text-neutral-800 truncate">
                {qt.quotationNo}
              </div>
            )}
            {qt.amount && (
              <div className="text-[11px] font-mono text-neutral-700 tabular-nums">
                ₹{qt.amount}
              </div>
            )}
            {qt.notes && (
              <div className="text-[11px] text-neutral-500 truncate" title={qt.notes}>
                {qt.notes}
              </div>
            )}
          </div>
        ),
      },
      {
        key: "msgstatus",
        header: "Msg Status",
        width: pixel(105),
        renderCell: (qt) => (
          <Badge
            variant={msgStatusBadgeVariant(qt.msgstatus)}
            label={formatMsgStatusLabel(qt.msgstatus)}
          />
        ),
      },
      {
        key: "createdAt",
        header: "Received",
        width: pixel(145),
        renderCell: (qt) => (
          <span className="text-[11px] text-neutral-500 tabular-nums whitespace-nowrap">
            {formatDateTimeShortIst(qt.createdAt)}
          </span>
        ),
      },
      {
        key: "actions",
        header: "Actions",
        width: pixel(175),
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
                className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg border border-neutral-200 bg-white hover:bg-[#e7fce3] text-[#008069] shrink-0"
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
        <div
          role={toastVariant === "error" ? "alert" : "status"}
          aria-live={toastVariant === "error" ? "assertive" : "polite"}
          className="fixed bottom-4 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm z-50 rounded-xl bg-neutral-900 text-white px-4 py-2.5 text-xs font-medium shadow-lg flex items-center justify-center sm:justify-start gap-2 cc-toast-in"
        >
          {toastVariant === "error" ? (
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          ) : (
            <Check className="w-4 h-4 text-[#00a884] shrink-0" />
          )}
          <span>{toast}</span>
        </div>
      )}

      {/* Clean Header (Zero Decorative Eyebrow) */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-900">
            Orders &amp; Quotations
          </h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Track order progress from Pending to Delivered, update courier tracking, and send WhatsApp order or quotation templates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {(data.apiIntegration?.canViewFullKey ||
            data.apiIntegration?.canRotateApiKey) && (
            <button
              type="button"
              onClick={() => setShowApiPanel((v) => !v)}
              aria-expanded={showApiPanel}
              className={`cc-press cc-btn cc-btn-sm min-h-[44px] sm:min-h-8 border cursor-pointer ${
                showApiPanel
                  ? "border-[#008069] bg-[#e8f5f0] text-[#008069]"
                  : "border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-700"
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>API Setup &amp; Guide PDF</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setAddOrderError("");
              setShowAddOrder(true);
            }}
            className="cc-press cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Order</span>
          </button>

          <button
            type="button"
            onClick={() => void refreshData()}
            disabled={refreshing}
            className="cc-press cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-60"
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
          onRotateKey={() => setConfirmRotateOpen(true)}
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
              <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={activeTab === "ORDERS" ? "Search orders" : "Search quotations"}
                placeholder={
                  activeTab === "ORDERS"
                    ? "Search order #, customer, phone, item, AWB..."
                    : "Search quotation customer, phone, link..."
                }
                className="w-full rounded-xl border border-neutral-300 bg-white pl-8 pr-10 py-2 sm:py-1.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] sm:min-w-7 sm:min-h-7 inline-flex items-center justify-center rounded-lg text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {activeTab === "ORDERS" && (
            <div className="flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-neutral-100">
              <button
                type="button"
                onClick={() => setStatusFilter("ALL")}
                className={`cc-press cc-btn cc-btn-sm min-h-[44px] sm:min-h-8 tabular-nums cursor-pointer ${
                  statusFilter === "ALL"
                    ? "bg-neutral-900 hover:bg-neutral-800 text-white"
                    : "cc-btn-secondary text-neutral-700"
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
                  className={`cc-press cc-btn cc-btn-sm min-h-[44px] sm:min-h-8 tabular-nums cursor-pointer ${
                    statusFilter === st.key
                      ? "bg-[#008069] hover:bg-[#006b57] text-white"
                      : "cc-btn-secondary text-neutral-700"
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
            {/* Mobile & Tablet Cards (< xl) */}
            <div className="xl:hidden divide-y divide-neutral-200">
              {visibleOrders.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="No orders match"
                    description="Orders synced from your billing software or added by your team will appear here."
                    icon={<ClipboardList className="w-7 h-7 text-neutral-500" />}
                    isCompact
                    actions={
                      <button
                        type="button"
                        onClick={() => {
                          setAddOrderError("");
                          setShowAddOrder(true);
                        }}
                        className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Order</span>
                      </button>
                    }
                  />
                </div>
              ) : (
                visibleOrders.map((o) => (
                  <div key={o.id} className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-neutral-900">{o.orderno}</div>
                        <div className="font-semibold text-neutral-800 truncate">{o.custname}</div>
                        <div className="font-mono text-[11px] text-neutral-500">{o.custmobile}</div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <Badge
                          variant={orderStageBadgeVariant(o.orderstatus)}
                          label={formatOrderStageLabel(o.orderstatus)}
                        />
                        <Badge
                          variant={msgStatusBadgeVariant(o.msgstatus)}
                          label={`Message: ${formatMsgStatusLabel(o.msgstatus)}`}
                        />
                      </div>
                    </div>
                    <div className="text-neutral-700 font-medium [overflow-wrap:anywhere]">
                      {o.itemname} <span className="text-neutral-500 font-normal">(Qty: {o.qty})</span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-neutral-600">
                      <span>Order: ₹{o.ordamt} • Due: ₹{o.dueamt}</span>
                      <span>{o.courierName || "Courier not set"}{o.awbNo ? ` • ${o.awbNo}` : ""}</span>
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setDetailError("");
                          setSelectedOrder(o);
                        }}
                        className="flex-1 cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
                      >
                        Details
                      </button>
                      <button
                        type="button"
                        onClick={() => setTemplateTarget({ kind: "ORDER", order: o })}
                        className="flex-1 cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer"
                      >
                        <WhatsAppLogoIcon className="w-3.5 h-3.5" />
                        <span>Template</span>
                      </button>
                      {o.conversationId && (
                        <Link
                          href={`/dashboard/inbox?chat=${encodeURIComponent(o.conversationId)}`}
                          aria-label={`Open WhatsApp chat for ${o.custname}`}
                          className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg border border-neutral-200 bg-white hover:bg-[#e8f5f0] text-[#008069]"
                        >
                          <WhatsAppLogoIcon className="w-4 h-4" />
                        </Link>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Desktop Astryx Fixed-Column Table (xl+) */}
            <div className="hidden xl:block overflow-x-auto">
              <div className="min-w-[960px]">
              <Table
                data={visibleOrders as OrderTableRow[]}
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
                    description="Synced customer orders and tracking updates will appear here right away."
                    icon={<ClipboardList className="w-8 h-8 text-neutral-500" />}
                    actions={
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {(data.apiIntegration?.canViewFullKey ||
                          data.apiIntegration?.canRotateApiKey) && (
                          <a
                            href="/downloads/Classic-Concepts-Orders-Quotations-API-Guide.pdf"
                            download="Classic-Concepts-Orders-Quotations-API-Guide.pdf"
                            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download Setup PDF</span>
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setAddOrderError("");
                            setShowAddOrder(true);
                          }}
                          className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer"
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
            {filteredOrders.length > visibleOrders.length && (
              <div className="p-3 border-t border-neutral-200 bg-neutral-50/60 flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleOrdersCount((prev) => prev + 50)}
                  className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
                >
                  Show more orders (showing {visibleOrders.length} of {filteredOrders.length})
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            {/* Mobile & Tablet Quotation Cards (< xl) */}
            <div className="xl:hidden divide-y divide-neutral-200">
              {visibleQuotations.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="No quotations received yet"
                    description="Quotations synced from your billing desk will appear here ready to send on WhatsApp."
                    icon={<FileSpreadsheet className="w-7 h-7 text-neutral-500" />}
                    isCompact
                  />
                </div>
              ) : (
                visibleQuotations.map((qt) => (
                  <div key={qt.id} className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-neutral-900 truncate">{qt.custname}</div>
                        <div className="font-mono text-[11px] text-neutral-500">{qt.custmobile}</div>
                      </div>
                      <Badge
                        variant={msgStatusBadgeVariant(qt.msgstatus)}
                        label={formatMsgStatusLabel(qt.msgstatus)}
                      />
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
                        className="flex-1 cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer"
                      >
                        <WhatsAppLogoIcon className="w-3.5 h-3.5" />
                        <span>Send Template</span>
                      </button>
                      {qt.conversationId && (
                        <Link
                          href={`/dashboard/inbox?chat=${encodeURIComponent(qt.conversationId)}`}
                          aria-label={`Open WhatsApp chat for ${qt.custname}`}
                          className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg border border-neutral-200 bg-white hover:bg-[#e8f5f0] text-[#008069]"
                        >
                          <WhatsAppLogoIcon className="w-4 h-4" />
                        </Link>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Desktop Astryx Fixed-Column Quotations Table (xl+) */}
            <div className="hidden xl:block overflow-x-auto">
              <div className="min-w-[900px]">
              <Table
                data={visibleQuotations as QuotationTableRow[]}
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
                    description="Quotations synced from your billing desk will appear here ready to send on WhatsApp."
                    icon={<FileSpreadsheet className="w-8 h-8 text-neutral-500" />}
                  />
                }
              />
              </div>
            </div>
            {filteredQuotations.length > visibleQuotations.length && (
              <div className="p-3 border-t border-neutral-200 bg-neutral-50/60 flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleQuotationsCount((prev) => prev + 50)}
                  className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
                >
                  Show more quotations (showing {visibleQuotations.length} of {filteredQuotations.length})
                </button>
              </div>
            )}
          </>
        )}
      </div>

      <OrderDetailModal
        order={selectedOrder}
        approvedTemplates={data.approvedTemplates}
        saving={savingOrder}
        error={detailError}
        onClose={() => {
          setDetailError("");
          setSelectedOrder(null);
        }}
        onSaveUpdate={handleSaveOrderUpdate}
        onOpenSendTemplate={(order, targetStage) => {
          setDetailError("");
          setSelectedOrder(null);
          setTemplateTarget({ kind: "ORDER", order, targetStage });
        }}
      />

      <ConfirmDialog
        open={confirmRotateOpen}
        title="Generate a new API key?"
        description="Your current billing sync key will stop working right away. Any connected billing software will need the new key."
        confirmLabel="Generate Key"
        destructive
        holdToConfirm
        busy={rotatingKey}
        onCancel={() => {
          if (!rotatingKey) setConfirmRotateOpen(false);
        }}
        onConfirm={() => void handleRotateKey()}
      />

      {templateTarget && (
        <TemplateSendDialog
          open={Boolean(templateTarget)}
          onClose={() => setTemplateTarget(null)}
          templates={data.approvedTemplates}
          windowOpen={false}
          isExistingChatOrCustomer
          recommendedTemplateName={
            templateTarget.kind === "ORDER"
              ? getMappedTemplateNameForOrderStage(
                  templateTarget.targetStage || templateTarget.order.orderstatus
                )
              : undefined
          }
          rates={data.rates}
          customer={
            templateTarget.kind === "ORDER"
              ? (() => {
                  const ord = templateTarget.order;
                  const spKey = String(ord.salesperson || "").trim().toLowerCase();
                  const spFirst = spKey.split(/\s+/)[0] || "";
                  const spPhone =
                    (spKey && data.salespersonPhones?.[spKey]) ||
                    (spFirst && data.salespersonPhones?.[spFirst]) ||
                    "+91 73372 20568";
                  return {
                    name: ord.custname,
                    phone: ord.customerPhone || ord.custmobile,
                    companyName: null,
                    city: null,
                    latestOrderNumber: ord.orderno,
                    order: {
                      orderno: ord.orderno,
                      itemname: ord.itemname || ord.itemsSummary,
                      qty: ord.qty || String(ord.quantity || 1),
                      ordamt: ord.ordamt || String(ord.totalAmountInr || 0),
                      paidamt: ord.paidamt || "0",
                      dueamt: ord.dueamt || "0",
                      dispatchdate: ord.dispatchdate || "",
                      salesperson: ord.salesperson || "",
                      salespersonPhone: spPhone,
                      courierName: ord.courierName || "",
                      awbNo: ord.awbNo || "",
                      trackingUrl: `https://track.ccapl.cc/${encodeURIComponent(ord.orderno)}`,
                      orderstatus: templateTarget.targetStage || ord.orderstatus,
                    },
                  };
                })()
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
              onMouseDown={(e) => {
                addModalMouseDownOnBackdropRef.current = e.target === e.currentTarget;
              }}
              onClick={(e) => {
                if (
                  addModalMouseDownOnBackdropRef.current &&
                  e.target === e.currentTarget &&
                  !savingOrder
                ) {
                  setShowAddOrder(false);
                }
                addModalMouseDownOnBackdropRef.current = false;
              }}
              className="fixed inset-0 z-[900] bg-neutral-900/50 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden"
              role="dialog"
              aria-modal="true"
              aria-labelledby="add-order-modal-title"
            >
              <form
                onClick={(e) => e.stopPropagation()}
                onSubmit={handleCreateManualOrder}
                className="w-full sm:max-w-xl max-h-[88dvh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl border border-neutral-200/80 shadow-2xl overflow-hidden cc-modal-in text-xs"
              >
                <div className="px-5 py-3.5 border-b border-neutral-200 bg-neutral-100 flex items-center justify-between shrink-0">
                  <h3
                    id="add-order-modal-title"
                    className="font-display text-sm font-semibold text-neutral-900 flex items-center gap-2"
                  >
                    <Truck className="w-4 h-4 text-[#008069]" />
                    <span>Add New Order</span>
                  </h3>
                  <button
                    type="button"
                    disabled={savingOrder}
                    onClick={() => setShowAddOrder(false)}
                    className="min-w-[44px] min-h-[44px] sm:min-w-9 sm:min-h-9 inline-flex items-center justify-center rounded-lg hover:bg-neutral-200/70 text-neutral-600 hover:text-neutral-900 cursor-pointer disabled:opacity-50"
                    aria-label="Close add order modal"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto scroll-contain p-5 space-y-4">
                  {addOrderError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800 flex items-start gap-2"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                      <span>{addOrderError}</span>
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="add-order-orderno" className="block font-medium text-neutral-700 mb-1">
                  Order Number *
                </label>
                <input
                  id="add-order-orderno"
                  ref={addOrderNoRef}
                  type="text"
                  required
                  value={addForm.orderno}
                  onChange={(e) => setAddForm({ ...addForm, orderno: e.target.value })}
                  placeholder="ORD-2026-101"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div>
                <label htmlFor="add-order-ext-id" className="block font-medium text-neutral-700 mb-1">
                  Billing Software Order ID (optional)
                </label>
                <input
                  id="add-order-ext-id"
                  type="number"
                  value={addForm.id}
                  onChange={(e) => setAddForm({ ...addForm, id: e.target.value })}
                  placeholder="1042"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div>
                <label htmlFor="add-order-custname" className="block font-medium text-neutral-700 mb-1">
                  Customer Name *
                </label>
                <input
                  id="add-order-custname"
                  type="text"
                  required
                  value={addForm.custname}
                  onChange={(e) => setAddForm({ ...addForm, custname: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div>
                <label htmlFor="add-order-custmobile" className="block font-medium text-neutral-700 mb-1">
                  Customer Mobile *
                </label>
                <input
                  id="add-order-custmobile"
                  type="tel"
                  required
                  value={addForm.custmobile}
                  onChange={(e) => setAddForm({ ...addForm, custmobile: e.target.value })}
                  placeholder="9848012345"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="add-order-itemname" className="block font-medium text-neutral-700 mb-1">
                  Item Name *
                </label>
                <input
                  id="add-order-itemname"
                  type="text"
                  required
                  value={addForm.itemname}
                  onChange={(e) => setAddForm({ ...addForm, itemname: e.target.value })}
                  placeholder="Clear Acrylic Podium CCP-053"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div>
                <label htmlFor="add-order-qty" className="block font-medium text-neutral-700 mb-1">
                  Quantity
                </label>
                <input
                  id="add-order-qty"
                  type="text"
                  value={addForm.qty}
                  onChange={(e) => setAddForm({ ...addForm, qty: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div>
                <label htmlFor="add-order-ordamt" className="block font-medium text-neutral-700 mb-1">
                  Order Amount (₹)
                </label>
                <input
                  id="add-order-ordamt"
                  type="text"
                  value={addForm.ordamt}
                  onChange={(e) => {
                    const nextOrd = e.target.value;
                    const nextDue = computeDueAmount(nextOrd, addForm.paidamt, addForm.dueamt);
                    setAddForm({ ...addForm, ordamt: nextOrd, dueamt: nextDue });
                  }}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div>
                <label htmlFor="add-order-paidamt" className="block font-medium text-neutral-700 mb-1">
                  Paid Amount (₹)
                </label>
                <input
                  id="add-order-paidamt"
                  type="text"
                  value={addForm.paidamt}
                  onChange={(e) => {
                    const nextPaid = e.target.value;
                    const nextDue = computeDueAmount(addForm.ordamt, nextPaid, addForm.dueamt);
                    setAddForm({ ...addForm, paidamt: nextPaid, dueamt: nextDue });
                  }}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div>
                <label htmlFor="add-order-dueamt" className="block font-medium text-neutral-700 mb-1">
                  Due Amount (₹)
                </label>
                <input
                  id="add-order-dueamt"
                  type="text"
                  value={addForm.dueamt}
                  onChange={(e) => setAddForm({ ...addForm, dueamt: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div>
                <label htmlFor="add-order-salesperson" className="block font-medium text-neutral-700 mb-1">
                  Salesperson
                </label>
                <input
                  id="add-order-salesperson"
                  type="text"
                  value={addForm.salesperson}
                  onChange={(e) => setAddForm({ ...addForm, salesperson: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div>
                <label htmlFor="add-order-dispatchdate" className="block font-medium text-neutral-700 mb-1">
                  Dispatch Date
                </label>
                <input
                  id="add-order-dispatchdate"
                  type="date"
                  value={addForm.dispatchdate}
                  onChange={(e) => setAddForm({ ...addForm, dispatchdate: e.target.value })}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
              <div>
                <label htmlFor="add-order-courier" className="block font-medium text-neutral-700 mb-1">
                  Courier Name
                </label>
                <input
                  id="add-order-courier"
                  type="text"
                  value={addForm.courierName}
                  onChange={(e) => setAddForm({ ...addForm, courierName: e.target.value })}
                  placeholder="Delhivery"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                />
              </div>
                  <div>
                    <label htmlFor="add-order-awb" className="block font-medium text-neutral-700 mb-1">
                      Courier Tracking Number (AWB / LR)
                    </label>
                    <input
                      id="add-order-awb"
                      type="text"
                      value={addForm.awbNo}
                      onChange={(e) => setAddForm({ ...addForm, awbNo: e.target.value })}
                      className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
                    />
                  </div>
                </div>

                </div>

                <div className="px-5 pt-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom,0px))] border-t border-neutral-200 bg-neutral-50/80 flex justify-end gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={savingOrder}
                    onClick={() => setShowAddOrder(false)}
                    className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingOrder}
                    className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-50"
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
