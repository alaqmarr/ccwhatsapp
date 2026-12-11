"use client";

import React, { useState } from "react";
import { AlertCircle, Check, Plus, Truck, X } from "lucide-react";
import {
  SHIPPING_PROVIDER_OPTIONS,
  buildClientProviderTrackingUrl,
} from "@cc/ui";
import {
  ORDER_TRACKING_STAGES,
  computeDueAmount,
  normalizeTrackingStageKey,
  toDateInputValue,
  trackingStageToShipmentStatus,
  type OrderTrackingRow,
} from "./tracking-types";

export function TrackingFormCard({
  editingRow,
  trackingOrigin,
  onSaved,
  onCancel,
  onShowToast,
}: {
  editingRow: OrderTrackingRow | null;
  trackingOrigin: string;
  onSaved: () => Promise<void> | void;
  onCancel: () => void;
  onShowToast: (msg: string, variant?: "success" | "error") => void;
}) {
  const editingOrderId = editingRow
    ? editingRow.orderno || editingRow.orderId
    : null;
  const initialRawDate = editingRow
    ? String(editingRow.dispatchdate || "").trim()
    : "";
  const initialParsedDate = initialRawDate
    ? toDateInputValue(initialRawDate)
    : "";

  const [orderIdInput, setOrderIdInput] = useState<string>(
    editingOrderId || ""
  );
  const [brandInput, setBrandInput] = useState<
    "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53"
  >(editingRow?.brand ?? "CLASSIC_CONCEPTS");
  const [providerKeyInput, setProviderKeyInput] = useState<string>(
    editingRow
      ? editingRow.providerCode ||
          (editingRow.awbNo || editingRow.awbNumber ? "DELHIVERY" : "WORKSHOP")
      : "WORKSHOP"
  );
  const [courierNameInput, setCourierNameInput] = useState<string>(
    editingRow?.courierName || editingRow?.providerName || ""
  );
  const [awbInput, setAwbInput] = useState<string>(
    editingRow?.awbNo || editingRow?.awbNumber || ""
  );
  const [providerUrlInput, setProviderUrlInput] = useState<string>(
    editingRow?.providerTrackingUrl || ""
  );
  const [orderStatusInput, setOrderStatusInput] = useState<string>(
    editingRow
      ? normalizeTrackingStageKey(
          editingRow.orderstatus || editingRow.shipmentStatus
        )
      : "pending"
  );
  const [msgStatusInput, setMsgStatusInput] = useState<string>(
    editingRow?.msgstatus || "pending"
  );
  const [customerNameInput, setCustomerNameInput] = useState<string>(
    editingRow?.custname || editingRow?.customerName || ""
  );
  const [customerPhoneInput, setCustomerPhoneInput] = useState<string>(
    editingRow?.custmobile || editingRow?.customerPhone || ""
  );
  const [itemsInput, setItemsInput] = useState<string>(
    editingRow?.itemname || editingRow?.itemsSummary || ""
  );
  const [qtyInput, setQtyInput] = useState<string>(editingRow?.qty || "1");
  const [ordAmtInput, setOrdAmtInput] = useState<string>(
    editingRow?.ordamt || "0"
  );
  const [paidAmtInput, setPaidAmtInput] = useState<string>(
    editingRow?.paidamt || "0"
  );
  const [dueAmtInput, setDueAmtInput] = useState<string>(
    editingRow?.dueamt || "0"
  );
  const [salespersonInput, setSalespersonInput] = useState<string>(
    editingRow?.salesperson || ""
  );
  const [dispatchDateInput, setDispatchDateInput] =
    useState<string>(initialParsedDate);
  const [dispatchDateTouched, setDispatchDateTouched] =
    useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [formError, setFormError] = useState<string>("");

  const unparsedDispatchHint =
    !dispatchDateTouched && initialRawDate && !initialParsedDate
      ? initialRawDate
      : "";

  const activeStageKey = normalizeTrackingStageKey(orderStatusInput);
  const activeStepIdx = Math.max(
    0,
    ORDER_TRACKING_STAGES.findIndex((s) => s.key === activeStageKey)
  );
  const progressPct = Math.round(
    ((activeStepIdx + 1) / ORDER_TRACKING_STAGES.length) * 100
  );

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
      !dispatchDateTouched && initialRawDate && !initialParsedDate
        ? initialRawDate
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
        onShowToast(msg, "error");
        return;
      }
      onShowToast(
        `Saved ${data.tracking?.publicTrackingUrl || `${trackingOrigin}/${cleanId}`}`
      );
      onCancel();
      await onSaved();
    } catch {
      const msg = "Network error while saving tracking link.";
      setFormError(msg);
      onShowToast(msg, "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSave(e)}
      className="rounded-2xl border border-neutral-200/85 bg-white p-5 cc-bubble-surface space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Plus className="w-4 h-4 text-[#008069]" />
          <h2 className="font-display text-sm font-semibold text-neutral-900">
            {editingOrderId
              ? `Update Order Tracking: ${editingOrderId}`
              : "Create or Update Order Tracking"}
          </h2>
        </div>
        {editingOrderId && (
          <button
            type="button"
            onClick={onCancel}
            className="cc-press cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Cancel Edit</span>
          </button>
        )}
      </div>

      {formError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
          <span>{formError}</span>
        </div>
      )}

      {/* 6-Stage Order Status Selector with Progress Bar */}
      <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/75 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-neutral-800 inline-flex items-center gap-2">
            <span>Order Status</span>
            <span className="text-[11px] font-mono font-semibold text-[#008069] bg-[#e8f5f0] px-2 py-0.5 rounded-full tabular-nums">
              Step {activeStepIdx + 1} / {ORDER_TRACKING_STAGES.length} ({progressPct}%)
            </span>
          </span>
          <span className="text-[11px] text-neutral-500">
            Updates both the customer link and the Orders list
          </span>
        </div>
        <div className="cc-progress-rail">
          <div
            className="cc-progress-fill"
            style={{
              transform: `scaleX(${(activeStepIdx + 1) / ORDER_TRACKING_STAGES.length})`,
            }}
          />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5">
          {ORDER_TRACKING_STAGES.map((st, idx) => {
            const isSelected = activeStageKey === st.key;
            const isCompleted = idx < activeStepIdx;
            return (
              <button
                key={st.key}
                type="button"
                onClick={() => setOrderStatusInput(st.key)}
                title={st.hint}
                className={`cc-press rounded-[10px] px-2.5 py-2 min-h-[44px] sm:min-h-0 text-left border cursor-pointer transition-colors ${
                  isSelected
                    ? "bg-[#008069] text-white border-[#008069] font-semibold ring-2 ring-[#008069]/25 shadow-2xs"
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
      </div>

      {/* Row 1: Core Order & Customer Identity */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <label htmlFor="tf-orderno" className="block text-xs font-medium text-neutral-700 mb-1">
            Order No. *
          </label>
          <input
            id="tf-orderno"
            type="text"
            required
            value={orderIdInput}
            onChange={(e) => {
              const val = e.target.value;
              setOrderIdInput(val);
              if (val.trim().toUpperCase().startsWith("CE")) {
                setBrandInput("CLASSIC_EDGE_53");
              }
              if (
                providerKeyInput !== "CUSTOM" &&
                providerKeyInput !== "WORKSHOP" &&
                !awbInput.trim()
              ) {
                setProviderUrlInput(
                  buildClientProviderTrackingUrl(providerKeyInput, val.trim())
                );
              }
            }}
            placeholder="0001 or CC-2026-1089"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs font-mono"
          />
        </div>

        <div>
          <label htmlFor="tf-custname" className="block text-xs font-medium text-neutral-700 mb-1">
            Customer Name
          </label>
          <input
            id="tf-custname"
            type="text"
            value={customerNameInput}
            onChange={(e) => setCustomerNameInput(e.target.value)}
            placeholder="Customer or company"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
          />
        </div>

        <div>
          <label htmlFor="tf-custmobile" className="block text-xs font-medium text-neutral-700 mb-1">
            Customer Mobile
          </label>
          <input
            id="tf-custmobile"
            type="tel"
            value={customerPhoneInput}
            onChange={(e) => setCustomerPhoneInput(e.target.value)}
            placeholder="919848000000"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs font-mono"
          />
        </div>

        <div>
          <label htmlFor="tf-brand" className="block text-xs font-medium text-neutral-700 mb-1">
            Brand / Store
          </label>
          <select
            id="tf-brand"
            value={brandInput}
            onChange={(e) =>
              setBrandInput(
                e.target.value as "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53"
              )
            }
            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs"
          >
            <option value="CLASSIC_CONCEPTS">Classic Concepts</option>
            <option value="CLASSIC_EDGE_53">Classic Edge 53</option>
          </select>
        </div>
      </div>

      {/* Row 2: Item, Quantity & Amounts */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="lg:col-span-2">
          <label htmlFor="tf-itemname" className="block text-xs font-medium text-neutral-700 mb-1">
            Item Name
          </label>
          <input
            id="tf-itemname"
            type="text"
            value={itemsInput}
            onChange={(e) => setItemsInput(e.target.value)}
            placeholder="Clear Acrylic Podium CCP-053"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
          />
        </div>

        <div>
          <label htmlFor="tf-qty" className="block text-xs font-medium text-neutral-700 mb-1">
            Quantity
          </label>
          <input
            id="tf-qty"
            type="text"
            value={qtyInput}
            onChange={(e) => setQtyInput(e.target.value)}
            placeholder="1"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs font-mono"
          />
        </div>

        <div>
          <label htmlFor="tf-ordamt" className="block text-xs font-medium text-neutral-700 mb-1">
            Order / Paid (₹)
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <input
              id="tf-ordamt"
              type="text"
              value={ordAmtInput}
              onChange={(e) => {
                const nextOrd = e.target.value;
                setOrdAmtInput(nextOrd);
                setDueAmtInput(computeDueAmount(nextOrd, paidAmtInput, dueAmtInput));
              }}
              placeholder="Order"
              aria-label="Order amount"
              className="w-full rounded-lg border border-neutral-300 px-2.5 py-2 text-xs font-mono"
            />
            <input
              id="tf-paidamt"
              type="text"
              value={paidAmtInput}
              onChange={(e) => {
                const nextPaid = e.target.value;
                setPaidAmtInput(nextPaid);
                setDueAmtInput(computeDueAmount(ordAmtInput, nextPaid, dueAmtInput));
              }}
              placeholder="Paid"
              aria-label="Paid amount"
              className="w-full rounded-lg border border-neutral-300 px-2.5 py-2 text-xs font-mono"
            />
          </div>
        </div>

        <div>
          <label htmlFor="tf-dueamt" className="block text-xs font-medium text-neutral-700 mb-1">
            Balance Due (₹)
          </label>
          <input
            id="tf-dueamt"
            type="text"
            value={dueAmtInput}
            onChange={(e) => setDueAmtInput(e.target.value)}
            placeholder="0"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs font-mono"
          />
        </div>
      </div>

      {/* Row 3: Salesperson, Dispatch Date, Msg Status, Courier & AWB */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div>
          <label htmlFor="tf-salesperson" className="block text-xs font-medium text-neutral-700 mb-1">
            Salesperson
          </label>
          <input
            id="tf-salesperson"
            type="text"
            value={salespersonInput}
            onChange={(e) => setSalespersonInput(e.target.value)}
            placeholder="HUSSAIN"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
          />
        </div>

        <div>
          <label htmlFor="tf-dispatchdate" className="block text-xs font-medium text-neutral-700 mb-1">
            Dispatch Date
          </label>
          <input
            id="tf-dispatchdate"
            type="date"
            value={dispatchDateInput}
            onChange={(e) => {
              setDispatchDateTouched(true);
              setDispatchDateInput(e.target.value);
            }}
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs font-mono"
          />
          {unparsedDispatchHint && (
            <p className="text-[11px] text-neutral-500 mt-1">
              Saved value: &quot;{unparsedDispatchHint}&quot;. Pick a date to replace.
            </p>
          )}
        </div>

        <div>
          <label htmlFor="tf-msgstatus" className="block text-xs font-medium text-neutral-700 mb-1">
            WhatsApp Alert Status
          </label>
          <select
            id="tf-msgstatus"
            value={msgStatusInput}
            onChange={(e) => setMsgStatusInput(e.target.value)}
            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs"
          >
            <option value="pending">Pending</option>
            <option value="sent">Sent</option>
            <option value="failed">Failed</option>
          </select>
        </div>

        <div>
          <label htmlFor="tf-provider" className="block text-xs font-medium text-neutral-700 mb-1">
            Courier Partner
          </label>
          <select
            id="tf-provider"
            value={providerKeyInput}
            onChange={(e) => {
              const prov = e.target.value;
              setProviderKeyInput(prov);
              const matched = SHIPPING_PROVIDER_OPTIONS.find((p) => p.code === prov);
              if (matched) {
                setCourierNameInput(prov === "CUSTOM" ? courierNameInput : matched.name);
              } else if (prov === "WORKSHOP") {
                setCourierNameInput("Workshop Fulfillment");
                setProviderUrlInput("");
                return;
              }
              if (prov !== "CUSTOM" && awbInput.trim()) {
                setProviderUrlInput(
                  buildClientProviderTrackingUrl(prov, awbInput.trim())
                );
              }
            }}
            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs"
          >
            <option value="WORKSHOP">Workshop / Pending Courier</option>
            {SHIPPING_PROVIDER_OPTIONS.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="tf-awb" className="block text-xs font-medium text-neutral-700 mb-1">
            Courier Tracking Number (AWB / LR)
          </label>
          <input
            id="tf-awb"
            type="text"
            value={awbInput}
            onChange={(e) => {
              const awb = e.target.value;
              setAwbInput(awb);
              if (providerKeyInput !== "CUSTOM" && providerKeyInput !== "WORKSHOP") {
                setProviderUrlInput(
                  awb.trim()
                    ? buildClientProviderTrackingUrl(providerKeyInput, awb.trim())
                    : ""
                );
              }
            }}
            placeholder="Courier AWB or LR #"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs font-mono"
          />
        </div>
      </div>

      {/* Row 4: Courier Name Override + Direct Redirect URL */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label htmlFor="tf-couriername" className="block text-xs font-medium text-neutral-700 mb-1">
            Courier Label (optional custom name)
          </label>
          <input
            id="tf-couriername"
            type="text"
            value={courierNameInput}
            onChange={(e) => setCourierNameInput(e.target.value)}
            placeholder="Delhivery, Blue Dart, DTDC..."
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="tf-providerurl" className="block text-xs font-medium text-neutral-700 mb-1">
            Courier Tracking Page URL (leave blank before handover to show the 6-stage status page)
          </label>
          <input
            id="tf-providerurl"
            type="url"
            value={providerUrlInput}
            onChange={(e) => setProviderUrlInput(e.target.value)}
            placeholder="https://www.delhivery.com/track/package/..."
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs font-mono"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-neutral-100">
        <div className="text-xs text-neutral-600">
          Live dynamic link:{" "}
          <span className="font-mono font-semibold text-[#008069]">
            {trackingOrigin}/
            {encodeURIComponent(orderIdInput.trim() || "{orderno}")}
          </span>
        </div>
        <button
          type="submit"
          disabled={saving || !orderIdInput.trim()}
          className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer disabled:opacity-50"
        >
          <Truck className="w-3.5 h-3.5" />
          <span>
            {saving
              ? "Saving..."
              : editingOrderId
              ? "Save Tracking Changes"
              : "Save Tracking Link"}
          </span>
        </button>
      </div>
    </form>
  );
}
