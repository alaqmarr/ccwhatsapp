"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, Truck, X } from "lucide-react";
import { computeDueAmount } from "./orders-types";

const INITIAL_ADD_FORM = {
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
};

export interface AddOrderModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (orderNo: string) => Promise<void> | void;
  onErrorToast: (message: string) => void;
}

export function AddOrderModal({
  open,
  onClose,
  onCreated,
  onErrorToast,
}: AddOrderModalProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [addForm, setAddForm] = useState(INITIAL_ADD_FORM);
  const orderNoRef = useRef<HTMLInputElement | null>(null);
  const mouseDownOnBackdropRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setError("");
    const timer = window.setTimeout(() => orderNoRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, saving, onClose]);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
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
        setError(msg);
        onErrorToast(msg);
        return;
      }
      setAddForm(INITIAL_ADD_FORM);
      await onCreated(json.order?.orderno || "");
    } catch {
      const msg = "Network error while saving order.";
      setError(msg);
      onErrorToast(msg);
    } finally {
      setSaving(false);
    }
  }

  const addModal = (
    <div
      onMouseDown={(e) => {
        mouseDownOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (
          mouseDownOnBackdropRef.current &&
          e.target === e.currentTarget &&
          !saving
        ) {
          onClose();
        }
        mouseDownOnBackdropRef.current = false;
      }}
      className="fixed inset-0 z-[900] bg-neutral-900/50 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-order-modal-title"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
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
            disabled={saving}
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] sm:min-w-9 sm:min-h-9 inline-flex items-center justify-center rounded-lg hover:bg-neutral-200/70 text-neutral-600 hover:text-neutral-900 cursor-pointer disabled:opacity-50"
            aria-label="Close add order modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto scroll-contain p-5 space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span>{error}</span>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="add-order-orderno" className="block font-medium text-neutral-700 mb-1">
                Order Number *
              </label>
              <input
                id="add-order-orderno"
                ref={orderNoRef}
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
            disabled={saving}
            onClick={onClose}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Order"}
          </button>
        </div>
      </form>
    </div>
  );

  return typeof document === "undefined"
    ? addModal
    : createPortal(addModal, document.body);
}
