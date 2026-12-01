"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Check, Loader2, MessageSquare, Send, Truck, X } from "lucide-react";
import { formatDateTimeShortIst } from "@cc/ui";
import {
  ORDER_PROCESS_STEPS,
  msgStatusBadgeClass,
  normalizeStageKey,
  orderStatusBadgeClass,
  type OrderItemRow,
} from "./orders-types";

export function OrderDetailModal({
  order,
  saving,
  onClose,
  onSaveUpdate,
  onOpenSendTemplate,
}: {
  order: OrderItemRow | null;
  saving: boolean;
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
  }) => Promise<void>;
  onOpenSendTemplate: (order: OrderItemRow) => void;
}) {
  const [orderstatus, setOrderstatus] = useState("pending");
  const [msgstatus, setMsgstatus] = useState("pending");
  const [courierName, setCourierName] = useState("");
  const [awbNo, setAwbNo] = useState("");
  const [dispatchdate, setDispatchdate] = useState("");
  const [paidamt, setPaidamt] = useState("");
  const [dueamt, setDueamt] = useState("");

  useEffect(() => {
    if (!order) return;
    setOrderstatus(order.orderstatus || "pending");
    setMsgstatus(order.msgstatus || "pending");
    setCourierName(order.courierName || "");
    setAwbNo(order.awbNo || "");
    setDispatchdate(order.dispatchdate || "");
    setPaidamt(order.paidamt || "0");
    setDueamt(order.dueamt || "0");
  }, [order]);

  useEffect(() => {
    if (!order) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, saving, onClose]);

  if (!order) return null;

  const activeStageKey = normalizeStageKey(orderstatus);
  const activeStepIdx = Math.max(
    0,
    ORDER_PROCESS_STEPS.findIndex((s) => s.key === activeStageKey)
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!order) return;
    await onSaveUpdate({
      orderId: order.id,
      orderstatus,
      msgstatus,
      courierName,
      awbNo,
      dispatchdate,
      paidamt,
      dueamt,
    });
  }

  const modalTree = (
    <div
      onClick={() => {
        if (!saving) onClose();
      }}
      className="fixed inset-0 z-[900] bg-slate-900/50 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-2xl max-h-[92dvh] bg-white rounded-t-2xl sm:rounded-2xl border border-neutral-200/80 shadow-2xl flex flex-col overflow-hidden my-auto cc-modal-in"
      >
        <div className="px-5 py-3.5 border-b border-neutral-200 bg-[#f0f2f5] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900 font-mono">
                {order.orderno}
              </h3>
              {order.externalOrderId !== null && (
                <span className="cc-pill cc-pill-sm bg-white border border-neutral-300 text-[10.5px] font-mono text-slate-700">
                  <span>ID #{order.externalOrderId}</span>
                </span>
              )}
              <span
                className={`cc-pill cc-pill-sm text-[10.5px] font-semibold capitalize ${orderStatusBadgeClass(
                  order.orderstatus
                )}`}
              >
                <span>{order.orderstatus}</span>
              </span>
              <span
                className={`cc-pill cc-pill-sm text-[10.5px] font-semibold capitalize ${msgStatusBadgeClass(
                  order.msgstatus
                )}`}
              >
                <span>Msg: {order.msgstatus}</span>
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5 truncate">
              {order.custname} ({order.custmobile}) • Added {formatDateTimeShortIst(order.orderedAt)}
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-neutral-200/70 text-slate-500 cursor-pointer shrink-0"
            aria-label="Close order detail"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5 text-xs">
          {/* 6-Stage Order Workflow Bar */}
          <div className="rounded-xl border border-neutral-200/80 bg-slate-50/70 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-800 inline-flex items-center gap-2">
                <span>Order Progress Stage</span>
                <span className="text-[10.5px] font-mono font-bold text-[#008069] bg-[#e7fce3] px-2 py-0.5 rounded-full tabular-nums">
                  {activeStepIdx + 1} / {ORDER_PROCESS_STEPS.length} ({Math.round(((activeStepIdx + 1) / ORDER_PROCESS_STEPS.length) * 100)}%)
                </span>
              </span>
              <span className="text-[11px] text-slate-500">
                Click any stage below to move the order
              </span>
            </div>
            <div className="cc-progress-rail">
              <div
                className="cc-progress-fill"
                style={{
                  width: `${Math.round(((activeStepIdx + 1) / ORDER_PROCESS_STEPS.length) * 100)}%`,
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
                    onClick={() => setOrderstatus(st.key)}
                    title={st.hint}
                    className={`cc-press rounded-[10px] px-2.5 py-2 text-left border cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-[#00a884] text-white border-[#00a884] font-semibold ring-2 ring-[#00a884]/25 shadow-xs"
                        : isCompleted
                        ? "bg-[#e7fce3] text-[#008069] border-[#00a884]/35 font-medium"
                        : "bg-white text-slate-600 border-neutral-200 hover:bg-slate-100"
                    }`}
                  >
                    <div className="text-[10px] opacity-85 flex items-center justify-between tabular-nums">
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
              <label className="block font-medium text-slate-700 mb-1">
                Courier Name (courierName)
              </label>
              <input
                type="text"
                value={courierName}
                onChange={(e) => setCourierName(e.target.value)}
                placeholder="Delhivery, Blue Dart, DTDC..."
                className="w-full rounded-lg border border-neutral-300 px-3 py-2"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                AWB / LR Number (awbNo)
              </label>
              <input
                type="text"
                value={awbNo}
                onChange={(e) => setAwbNo(e.target.value)}
                placeholder="Tracking number"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Dispatch Date (dispatchdate)
              </label>
              <input
                type="text"
                value={dispatchdate}
                onChange={(e) => setDispatchdate(e.target.value)}
                placeholder="YYYY-MM-DD"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                WhatsApp Message Status (msgstatus)
              </label>
              <select
                value={msgstatus}
                onChange={(e) => setMsgstatus(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 bg-white"
              >
                <option value="pending">pending</option>
                <option value="sent">sent</option>
                <option value="failed">failed</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Paid Amount (paidamt)
              </label>
              <input
                type="text"
                value={paidamt}
                onChange={(e) => setPaidamt(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Due Amount (dueamt)
              </label>
              <input
                type="text"
                value={dueamt}
                onChange={(e) => setDueamt(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-neutral-200">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenSendTemplate(order)}
                className="cc-pill bg-[#25d366]/15 hover:bg-[#25d366]/25 text-[#008069] font-semibold cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send Template Message</span>
              </button>
              {order.conversationId && (
                <Link
                  href={`/dashboard/inbox?chat=${encodeURIComponent(order.conversationId)}`}
                  className="cc-pill border border-neutral-300 bg-white hover:bg-neutral-50 text-slate-700 font-semibold"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Open Chat</span>
                </Link>
              )}
              {(order.awbNo || order.courierName) && (
                <Link
                  href={`/tracking/${encodeURIComponent(order.orderno)}`}
                  target="_blank"
                  className="cc-pill border border-neutral-300 bg-white hover:bg-neutral-50 text-slate-700 font-semibold"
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
                className="cc-pill border border-neutral-300 bg-white hover:bg-neutral-50 text-slate-700 font-semibold cursor-pointer"
              >
                <span>Close</span>
              </button>
              <button
                type="submit"
                disabled={saving}
                className="cc-pill bg-[#00a884] hover:bg-[#008f6f] text-white font-semibold cursor-pointer disabled:opacity-50"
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
      <span className="text-slate-500 font-medium shrink-0">{label}</span>
      <span
        className={`text-right text-slate-900 font-semibold [overflow-wrap:anywhere] ${
          mono ? "font-mono text-[11.5px]" : ""
        }`}
      >
        {value}
      </span>
    </div>
  );
}
