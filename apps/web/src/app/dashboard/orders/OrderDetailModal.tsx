"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { AlertCircle, Check, Loader2, Truck, X } from "lucide-react";
import { Badge } from "@astryxdesign/core/Badge";
import { WhatsAppLogoIcon, formatDateTimeShortIst } from "@cc/ui";
import type { ApprovedTemplateOption } from "@/lib/inbox-server-data";
import { getMappedTemplateNameForOrderStage } from "@/lib/template-variables";
import {
  ORDER_PROCESS_STEPS,
  computeDueAmount,
  formatMsgStatusLabel,
  formatOrderStageLabel,
  msgStatusBadgeVariant,
  normalizeStageKey,
  orderStageBadgeVariant,
  toDateInputValue,
  type OrderItemRow,
} from "./orders-types";

export function OrderDetailModal({
  order,
  approvedTemplates,
  saving,
  error,
  onClose,
  onSaveUpdate,
  onOpenSendTemplate,
}: {
  order: OrderItemRow | null;
  approvedTemplates?: ApprovedTemplateOption[];
  saving: boolean;
  error?: string;
  onClose: () => void;
  onSaveUpdate: (payload: {
    orderId: string;
    orderstatus: string;
    msgstatus: string;
    courierName: string;
    awbNo: string;
    dispatchdate: string;
    paidamt: string;
    dueamt: string;
    sendMappedTemplate?: boolean;
  }) => Promise<void>;
  onOpenSendTemplate: (order: OrderItemRow, targetStage?: string) => void;
}) {
  const [orderstatus, setOrderstatus] = useState("pending");
  const [sendMappedTemplate, setSendMappedTemplate] = useState(false);
  const [msgstatus, setMsgstatus] = useState("pending");
  const [courierName, setCourierName] = useState("");
  const [awbNo, setAwbNo] = useState("");
  const [dispatchdate, setDispatchdate] = useState("");
  const [rawDispatchDate, setRawDispatchDate] = useState("");
  const [parsedInitialDate, setParsedInitialDate] = useState("");
  const [dateTouched, setDateTouched] = useState(false);
  const [paidamt, setPaidamt] = useState("");
  const [dueamt, setDueamt] = useState("");
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const mouseDownOnBackdropRef = useRef(false);

  useEffect(() => {
    if (!order) return;
    const rawDate = (order.dispatchdate || "").trim();
    const parsedDate = toDateInputValue(rawDate);
    setOrderstatus(order.orderstatus || "pending");
    setMsgstatus(order.msgstatus || "pending");
    setCourierName(order.courierName || "");
    setAwbNo(order.awbNo || "");
    setRawDispatchDate(rawDate);
    setParsedInitialDate(parsedDate);
    setDispatchdate(parsedDate);
    setDateTouched(false);
    setPaidamt(order.paidamt || "0");
    setDueamt(order.dueamt || "0");
    setSendMappedTemplate(false);
  }, [order]);

  useEffect(() => {
    if (!order) return;
    const raf = window.requestAnimationFrame(() => {
      closeBtnRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [order?.id]);

  const approvedTemplateSet = useMemo(() => {
    const next = new Set<string>();
    for (const t of approvedTemplates ?? []) {
      const name = t.name?.trim().toLowerCase();
      if (name) next.add(name);
    }
    return next;
  }, [approvedTemplates]);

  const escapeStateRef = useRef({ onClose, saving });
  escapeStateRef.current = { onClose, saving };
  const isOpen = Boolean(order);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !escapeStateRef.current.saving) {
        escapeStateRef.current.onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen]);

  if (!order) return null;

  const activeStageKey = normalizeStageKey(orderstatus);
  const initialStageKey = normalizeStageKey(order.orderstatus || "pending");
  const mappedTemplateName = getMappedTemplateNameForOrderStage(orderstatus);
  const isMappedTemplateApproved = approvedTemplateSet.has(
    mappedTemplateName.toLowerCase()
  );
  const activeStepIdx = Math.max(
    0,
    ORDER_PROCESS_STEPS.findIndex((s) => s.key === activeStageKey)
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!order) return;
    const finalDispatchDate =
      !dateTouched && rawDispatchDate && !parsedInitialDate
        ? rawDispatchDate
        : dispatchdate;
    await onSaveUpdate({
      orderId: order.id,
      orderstatus,
      msgstatus,
      courierName,
      awbNo,
      dispatchdate: finalDispatchDate,
      paidamt,
      dueamt,
      sendMappedTemplate: sendMappedTemplate && isMappedTemplateApproved,
    });
  }

  const modalTree = (
    <div
      onMouseDown={(e) => {
        mouseDownOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (mouseDownOnBackdropRef.current && e.target === e.currentTarget && !saving) {
          onClose();
        }
        mouseDownOnBackdropRef.current = false;
      }}
      className="fixed inset-0 z-[900] bg-neutral-900/50 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-labelledby="order-detail-modal-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-2xl max-h-[88dvh] bg-white rounded-t-2xl sm:rounded-2xl border border-neutral-300 shadow-2xl flex flex-col overflow-hidden cc-modal-in pb-safe"
      >
        <div className="px-5 py-3.5 border-b border-neutral-200 bg-neutral-100 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3
                id="order-detail-modal-title"
                className="text-sm font-bold text-neutral-900 font-mono"
              >
                {order.orderno}
              </h3>
              {order.externalOrderId !== null && (
                <Badge variant="neutral" label={`ID #${order.externalOrderId}`} />
              )}
              <Badge
                variant={orderStageBadgeVariant(order.orderstatus)}
                label={formatOrderStageLabel(order.orderstatus)}
              />
              <Badge
                variant={msgStatusBadgeVariant(order.msgstatus)}
                label={`Message: ${formatMsgStatusLabel(order.msgstatus)}`}
              />
            </div>
            <p className="text-[11px] text-neutral-500 mt-0.5 truncate">
              {order.custname} ({order.custmobile}) • Added {formatDateTimeShortIst(order.orderedAt)}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            disabled={saving}
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] sm:min-w-9 sm:min-h-9 inline-flex items-center justify-center rounded-lg hover:bg-neutral-200/70 text-neutral-600 hover:text-neutral-900 cursor-pointer shrink-0 disabled:opacity-50"
            aria-label="Close order detail"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden text-xs">
          <div className="flex-1 min-h-0 overflow-y-auto scroll-contain p-5 space-y-5">
            {error && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{error}</span>
              </div>
            )}

          {/* 6-Stage Order Workflow Bar */}
          <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/70 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-neutral-800 inline-flex items-center gap-2">
                <span>Order Progress Stage</span>
                <span className="text-[11px] font-mono font-semibold text-[#008069] bg-[#e8f5f0] px-2 py-0.5 rounded-full tabular-nums">
                  {activeStepIdx + 1} / {ORDER_PROCESS_STEPS.length} ({Math.round(((activeStepIdx + 1) / ORDER_PROCESS_STEPS.length) * 100)}%)
                </span>
              </span>
              <span className="text-[11px] text-neutral-500">
                Click any stage below to move the order
              </span>
            </div>
            <div className="cc-progress-rail">
              <div
                className="cc-progress-fill"
                style={{
                  transform: `scaleX(${(activeStepIdx + 1) / ORDER_PROCESS_STEPS.length})`,
                }}
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5">
              {ORDER_PROCESS_STEPS.map((st, idx) => {
                const isSelected = activeStageKey === st.key;
                const isCompleted = idx < activeStepIdx;
                return (
                  <button
                    key={st.key}
                    type="button"
                    onClick={() => {
                      setOrderstatus(st.key);
                      if (st.key !== initialStageKey) {
                        const targetTpl = getMappedTemplateNameForOrderStage(st.key);
                        const approvedForTarget = Boolean(
                          approvedTemplates?.some(
                            (t) =>
                              t.name.trim().toLowerCase() ===
                              targetTpl.toLowerCase()
                          )
                        );
                        setSendMappedTemplate(approvedForTarget);
                      }
                    }}
                    title={st.hint}
                    className={`cc-press rounded-[10px] px-2.5 py-2 min-h-[44px] sm:min-h-0 text-left border cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-[#008069] text-white border-[#008069] font-semibold ring-2 ring-[#008069]/25 shadow-xs"
                        : isCompleted
                        ? "bg-[#e8f5f0] text-[#008069] border-[#008069]/35 font-medium"
                        : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-100"
                    }`}
                  >
                    <div
                      className={`text-[11px] flex items-center justify-between tabular-nums ${
                        isSelected
                          ? "text-white/90"
                          : isCompleted
                          ? "text-[#008069]"
                          : "text-neutral-500"
                      }`}
                    >
                      <span>Step {idx + 1}</span>
                      {(isSelected || isCompleted) && <Check className="w-3 h-3" />}
                    </div>
                    <div className="text-[11.5px] font-semibold truncate mt-0.5">
                      {st.label}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="pt-2 border-t border-neutral-200/80 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span className="text-neutral-600 font-medium">
                  Mapped WhatsApp update:
                </span>
                <code className="px-1.5 py-0.5 rounded bg-white border border-neutral-200 font-mono text-[11px] font-semibold text-neutral-900">
                  {mappedTemplateName}
                </code>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10.5px] font-semibold border ${
                    isMappedTemplateApproved
                      ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                      : "bg-amber-50 text-amber-800 border-amber-200"
                  }`}
                >
                  {isMappedTemplateApproved ? "Approved" : "Waiting for Meta approval"}
                </span>
              </div>

              {isMappedTemplateApproved && (
                <label className="inline-flex items-center gap-1.5 text-neutral-800 font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={sendMappedTemplate}
                    onChange={(e) => setSendMappedTemplate(e.target.checked)}
                    className="rounded border-neutral-300 text-[#008069] focus:ring-[#008069]"
                  />
                  <span>Send this WhatsApp update on save</span>
                </label>
              )}
            </div>
          </div>

          {/* Schema Details Readout */}
          <div className="rounded-xl border border-neutral-200 divide-y divide-neutral-100 bg-white">
            <DetailRow label="Customer Name" value={order.custname} />
            <DetailRow label="Customer Mobile" value={order.custmobile} mono />
            <DetailRow label="Item Name" value={order.itemname} />
            <DetailRow label="Quantity" value={order.qty} />
            <DetailRow
              label="Amounts"
              value={`Order: ₹${order.ordamt}  |  Paid: ₹${order.paidamt}  |  Due: ₹${order.dueamt}`}
              mono
            />
            <DetailRow
              label="Salesperson"
              value={order.salesperson || "Unassigned"}
            />
          </div>

          {/* Editable Dispatch, Courier, AWB & Payment Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="order-detail-courier" className="block font-medium text-neutral-700 mb-1">
                Courier Name
              </label>
              <input
                id="order-detail-courier"
                type="text"
                value={courierName}
                onChange={(e) => setCourierName(e.target.value)}
                placeholder="Delhivery, Blue Dart, DTDC..."
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
              />
            </div>

            <div>
              <label htmlFor="order-detail-awb" className="block font-medium text-neutral-700 mb-1">
                Courier Tracking Number (AWB / LR)
              </label>
              <input
                id="order-detail-awb"
                type="text"
                value={awbNo}
                onChange={(e) => setAwbNo(e.target.value)}
                placeholder="Tracking number"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
              />
            </div>

            <div>
              <label htmlFor="order-detail-dispatchdate" className="block font-medium text-neutral-700 mb-1">
                Dispatch Date
              </label>
              <input
                id="order-detail-dispatchdate"
                type="date"
                value={dispatchdate}
                onChange={(e) => {
                  setDateTouched(true);
                  setDispatchdate(e.target.value);
                }}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
              />
              {!dateTouched && rawDispatchDate && !parsedInitialDate && (
                <p className="text-[11px] text-neutral-500 mt-1">
                  Saved value: &quot;{rawDispatchDate}&quot;. Pick a date to replace.
                </p>
              )}
            </div>

            <div>
              <label htmlFor="order-detail-msgstatus" className="block font-medium text-neutral-700 mb-1">
                WhatsApp Message Status
              </label>
              <select
                id="order-detail-msgstatus"
                value={msgstatus}
                onChange={(e) => setMsgstatus(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
              >
                <option value="pending">Pending</option>
                <option value="sent">Sent</option>
                <option value="failed">Failed</option>
              </select>
            </div>

            <div>
              <label htmlFor="order-detail-paidamt" className="block font-medium text-neutral-700 mb-1">
                Paid Amount (₹)
              </label>
              <input
                id="order-detail-paidamt"
                type="text"
                value={paidamt}
                onChange={(e) => {
                  const nextPaid = e.target.value;
                  setPaidamt(nextPaid);
                  setDueamt((prevDue) =>
                    computeDueAmount(order.ordamt || "0", nextPaid, prevDue)
                  );
                }}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
              />
            </div>

            <div>
              <label htmlFor="order-detail-dueamt" className="block font-medium text-neutral-700 mb-1">
                Due Amount (₹)
              </label>
              <input
                id="order-detail-dueamt"
                type="text"
                value={dueamt}
                onChange={(e) => setDueamt(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
              />
            </div>
          </div>

          </div>

          <div className="px-5 py-3.5 border-t border-neutral-200 bg-neutral-50/80 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenSendTemplate(order, orderstatus)}
                className="cc-btn cc-btn-sm min-h-[44px] sm:min-h-8 bg-[#e8f5f0] hover:bg-[#d8efe6] text-[#008069] border border-emerald-200 cursor-pointer"
              >
                <WhatsAppLogoIcon className="w-3.5 h-3.5" />
                <span>Send Template Message</span>
              </button>
              {order.conversationId && (
                <Link
                  href={`/dashboard/inbox?chat=${encodeURIComponent(order.conversationId)}`}
                  className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8"
                >
                  <WhatsAppLogoIcon className="w-3.5 h-3.5 text-[#008069]" />
                  <span>Open Chat</span>
                </Link>
              )}
              {(order.awbNo || order.courierName) && (
                <Link
                  href={`/tracking/${encodeURIComponent(order.orderno)}`}
                  target="_blank"
                  className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8"
                >
                  <Truck className="w-3.5 h-3.5 text-[#008069]" />
                  <span>Tracking Link</span>
                </Link>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={saving}
                className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-50"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Changes</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );

  if (typeof document === "undefined") return modalTree;
  return createPortal(modalTree, document.body);
}

function DetailRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="px-3.5 py-2.5 flex items-start justify-between gap-4">
      <span className="text-neutral-500 font-medium shrink-0">{label}</span>
      <span
        className={`text-right text-neutral-900 font-semibold [overflow-wrap:anywhere] ${
          mono ? "font-mono text-[11.5px]" : ""
        }`}
      >
        {value}
      </span>
    </div>
  );
}
