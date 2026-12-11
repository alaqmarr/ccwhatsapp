"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Calculator, X } from "lucide-react";

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

export function QuickQuotePopover({
  customerName,
  onInsertEstimate,
  onClose,
}: {
  customerName?: string;
  onInsertEstimate: (formattedText: string) => void;
  onClose: () => void;
}) {
  const [itemName, setItemName] = useState("");
  const [qty, setQty] = useState("1");
  const [unitPrice, setUnitPrice] = useState("");
  const [gstRate, setGstRate] = useState<number>(18);
  const [shipping, setShipping] = useState("0");
  const [deliveryTime, setDeliveryTime] = useState("4 to 5 working days");

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const calc = useMemo(() => {
    const q = Math.max(1, Number(qty) || 1);
    const price = Math.max(0, Number(unitPrice) || 0);
    const pack = Math.max(0, Number(shipping) || 0);
    const subtotal = q * price;
    const gstAmount = Math.round((subtotal * gstRate) / 100);
    const grandTotal = subtotal + gstAmount + pack;
    return { q, price, pack, subtotal, gstAmount, grandTotal };
  }, [gstRate, qty, shipping, unitPrice]);

  function handleInsert() {
    if (!itemName.trim() || calc.price <= 0) return;
    const lines = [
      `*Quick Price Estimate*${customerName ? ` for ${customerName}` : ""}`,
      `Item: *${itemName.trim()}*`,
      `Qty: ${calc.q} x ${formatInr(calc.price)} = ${formatInr(calc.subtotal)}`,
    ];
    if (gstRate > 0) {
      lines.push(`GST (${gstRate}%): ${formatInr(calc.gstAmount)}`);
    } else {
      lines.push("GST: Not applicable");
    }
    if (calc.pack > 0) {
      lines.push(`Packing & Shipping: ${formatInr(calc.pack)}`);
    }
    lines.push(`*Total Payable: ${formatInr(calc.grandTotal)}*`);
    if (deliveryTime.trim()) {
      lines.push(`Dispatch time: ${deliveryTime.trim()}`);
    }
    onInsertEstimate(lines.join("\n"));
    onClose();
  }

  return (
    <>
      <div aria-hidden="true" className="fixed inset-0 z-30" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick Quote and GST Calculator"
        style={{ ["--transform-origin" as string]: "bottom left" }}
        className="cc-popover-in absolute left-0 bottom-full mb-2 w-[310px] sm:w-[340px] max-w-[calc(100vw-1rem)] rounded-2xl bg-white border border-neutral-200 shadow-xl p-3.5 z-40 space-y-2.5 text-xs"
      >
        <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-neutral-100">
          <span className="inline-flex items-center gap-1.5 font-semibold text-neutral-900">
            <Calculator className="w-4 h-4 text-[#008069]" />
            <span>Quick Quote &amp; GST Calculator</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close calculator"
            className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded-full text-neutral-500 hover:text-neutral-700 hover:bg-neutral-100 inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="space-y-2">
          <div>
            <label
              htmlFor="cc-qq-item"
              className="block text-[11px] font-medium text-neutral-600 mb-0.5"
            >
              Product / Item Name
            </label>
            <input
              id="cc-qq-item"
              type="text"
              value={itemName}
              onChange={(e) => setItemName(e.target.value)}
              placeholder="e.g. Acrylic Podium / Sheet 5mm"
              className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-neutral-50 text-xs text-neutral-900 focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#008069]/30"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label
                htmlFor="cc-qq-qty"
                className="block text-[11px] font-medium text-neutral-600 mb-0.5"
              >
                Quantity
              </label>
              <input
                id="cc-qq-qty"
                type="number"
                min={1}
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-neutral-50 text-xs text-neutral-900 focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#008069]/30"
              />
            </div>
            <div>
              <label
                htmlFor="cc-qq-price"
                className="block text-[11px] font-medium text-neutral-600 mb-0.5"
              >
                Unit Price (₹)
              </label>
              <input
                id="cc-qq-price"
                type="number"
                min={0}
                value={unitPrice}
                onChange={(e) => setUnitPrice(e.target.value)}
                placeholder="12500"
                className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-neutral-50 text-xs text-neutral-900 focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#008069]/30"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label
                htmlFor="cc-qq-gst"
                className="block text-[11px] font-medium text-neutral-600 mb-0.5"
              >
                GST Rate
              </label>
              <select
                id="cc-qq-gst"
                value={gstRate}
                onChange={(e) => setGstRate(Number(e.target.value))}
                className="w-full px-2 py-1.5 rounded-lg border border-neutral-200 bg-neutral-50 text-xs text-neutral-900 focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#008069]/30"
              >
                <option value={18}>18% GST</option>
                <option value={12}>12% GST</option>
                <option value={5}>5% GST</option>
                <option value={0}>0% (No GST)</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="cc-qq-ship"
                className="block text-[11px] font-medium text-neutral-600 mb-0.5"
              >
                Packing &amp; Shipping (₹)
              </label>
              <input
                id="cc-qq-ship"
                type="number"
                min={0}
                value={shipping}
                onChange={(e) => setShipping(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-neutral-50 text-xs text-neutral-900 focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#008069]/30"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="cc-qq-delivery"
              className="block text-[11px] font-medium text-neutral-600 mb-0.5"
            >
              Dispatch / Delivery Note
            </label>
            <input
              id="cc-qq-delivery"
              type="text"
              value={deliveryTime}
              onChange={(e) => setDeliveryTime(e.target.value)}
              placeholder="4 to 5 working days"
              className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-neutral-50 text-xs text-neutral-900 focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#008069]/30"
            />
          </div>
        </div>

        <div className="rounded-xl bg-[#f0f7f4] border border-emerald-200 px-3 py-2 space-y-0.5">
          <div className="flex justify-between text-[11px] text-neutral-600">
            <span>Subtotal</span>
            <span className="tabular-nums">{formatInr(calc.subtotal)}</span>
          </div>
          <div className="flex justify-between text-[11px] text-neutral-600">
            <span>GST ({gstRate}%)</span>
            <span className="tabular-nums">{formatInr(calc.gstAmount)}</span>
          </div>
          {calc.pack > 0 && (
            <div className="flex justify-between text-[11px] text-neutral-600">
              <span>Packing &amp; Shipping</span>
              <span className="tabular-nums">{formatInr(calc.pack)}</span>
            </div>
          )}
          <div className="flex justify-between text-xs font-bold text-[#008069] pt-1 border-t border-emerald-200/70">
            <span>Grand Total</span>
            <span className="tabular-nums">{formatInr(calc.grandTotal)}</span>
          </div>
        </div>

        <button
          type="button"
          disabled={!itemName.trim() || calc.price <= 0}
          onClick={handleInsert}
          className="cc-press w-full py-2 rounded-xl bg-[#008069] hover:bg-[#006b57] disabled:opacity-45 text-white text-xs font-semibold cursor-pointer"
        >
          Insert Estimate into Reply
        </button>
      </div>
    </>
  );
}
