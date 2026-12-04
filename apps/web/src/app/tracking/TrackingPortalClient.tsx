"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Clock,
  ExternalLink,
  Package,
  Search,
} from "lucide-react";
import {
  ClassicConceptsMark,
  ClassicConceptsWordmark,
  ClassicEdgeMark,
  ClassicEdgeWordmark,
  OrderTracker,
  WhatsAppLogoIcon,
} from "@cc/ui";

interface PublicTrackingData {
  orderId: string;
  orderno?: string;
  brand: "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53";
  brandLabel: string;
  itemsSummary: string;
  itemname?: string;
  qty?: string;
  orderstatus?: string;
  dispatchdate?: string;
  salesperson?: string;
  courierName?: string;
  awbNo?: string;
  providerCode: string;
  providerName: string;
  awbNumber: string;
  providerTrackingUrl: string | null;
  publicTrackingUrl: string;
  shipmentStatus: string;
  estimatedDelivery: string | null;
  updatedAt: string;
}

const STATUS_STEPS = [
  {
    key: "pending",
    label: "Pending",
    hint: "Order received by our team.",
  },
  {
    key: "new",
    label: "New",
    hint: "Order confirmed and added to our workshop schedule.",
  },
  {
    key: "under cutting",
    label: "Under Cutting",
    hint: "Your order is being made in our workshop.",
  },
  {
    key: "ready to ship",
    label: "Ready to Ship",
    hint: "Order is complete and packed for dispatch.",
  },
  {
    key: "shipped",
    label: "Shipped",
    hint: "Handed over to the courier and on the way.",
  },
  {
    key: "delivered",
    label: "Delivered",
    hint: "Delivered to your address.",
  },
] as const;

function getStepIndex(status: string, orderstatus?: string): number {
  const stage = String(orderstatus || "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ");
  if (stage === "delivered" || status === "DELIVERED") return 5;
  if (
    stage === "shipped" ||
    status === "DISPATCHED" ||
    status === "IN_TRANSIT" ||
    status === "OUT_FOR_DELIVERY"
  ) {
    return 4;
  }
  if (stage === "ready to ship" || status === "READY_FOR_DISPATCH") return 3;
  if (stage === "under cutting" || status === "IN_PRODUCTION") return 2;
  if (stage === "new" || status === "ORDER_CONFIRMED") return 1;
  return 0;
}

function formatStatusLabel(status: string, orderstatus?: string): string {
  const idx = getStepIndex(status, orderstatus);
  return STATUS_STEPS[idx]?.label || status;
}

export function TrackingPortalClient({
  initialOrderId = "",
  initialNotFound = false,
  initialTracking = null,
  isTrackingHost = false,
}: {
  initialOrderId?: string;
  initialNotFound?: boolean;
  initialTracking?: PublicTrackingData | null;
  isTrackingHost?: boolean;
}) {
  const router = useRouter();
  const [orderInput, setOrderInput] = useState(initialOrderId);
  const [brandFilter, setBrandFilter] = useState<
    "AUTO" | "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53"
  >("AUTO");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notFoundId, setNotFoundId] = useState<string | null>(
    initialNotFound && initialOrderId ? initialOrderId : null
  );
  const [tracking, setTracking] = useState<PublicTrackingData | null>(
    initialTracking
  );

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = orderInput.trim();
    if (!trimmed) {
      setErrorMsg("Please enter your Classic Concepts or Classic Edge 53 Order ID.");
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setNotFoundId(null);

    try {
      const res = await fetch("/api/tracking/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: trimmed,
          brand: brandFilter,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || "Could not look up your order right now.");
        setTracking(null);
        return;
      }

      if (!data.found || !data.tracking) {
        setTracking(null);
        setNotFoundId(trimmed);
        return;
      }

      const resolvedOrderKey = String(
        data.tracking.orderno || data.tracking.orderId || trimmed
      ).trim();
      setTracking(data.tracking);
      const detailHref = isTrackingHost
        ? `/${encodeURIComponent(resolvedOrderKey)}`
        : `/tracking/${encodeURIComponent(resolvedOrderKey)}`;
      router.push(detailHref);
    } catch {
      setErrorMsg("Network error while checking order status. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const activeStep = tracking
    ? getStepIndex(tracking.shipmentStatus, tracking.orderstatus)
    : 0;
  const waSupportUrl = `https://wa.me/917337220568?text=${encodeURIComponent(
    orderInput.trim()
      ? `Hello Classic Concepts team, please share the tracking status for my order ${orderInput.trim()}.`
      : "Hello Classic Concepts team, I need help tracking my order."
  )}`;

  return (
    <div className="min-h-dvh bg-neutral-50 text-neutral-900 flex flex-col justify-between">
      {/* Top Brand Header */}
      <header className="w-full bg-white border-b border-neutral-200 sticky top-0 z-30">
        <div className="w-full px-4 sm:px-6 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <ClassicConceptsWordmark height={36} variant="light" />
            <span className="hidden sm:inline-block h-5 w-px bg-neutral-200" />
            <ClassicEdgeWordmark height={28} />
          </div>
          <a
            href={waSupportUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100/70 text-[#008069] px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <WhatsAppLogoIcon size={14} />
            <span>WhatsApp Support</span>
          </a>
        </div>
      </header>

      {/* Main Full-Width Order Lookup Grid */}
      <main className="flex-1 w-full px-4 sm:px-6 lg:px-8 py-6 sm:py-10">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Lookup Form & Inline Preview */}
          <section className="lg:col-span-7 xl:col-span-8 bg-white border border-neutral-200 rounded-lg p-6 sm:p-8 space-y-6">
            <div className="space-y-1.5">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-neutral-900">
                Track Your Order
              </h1>
              <p className="text-sm text-neutral-600 leading-relaxed">
                Enter your <strong>Classic Concepts</strong> or{" "}
                <strong>Classic Edge 53</strong> Order ID or AWB number to see live
                workshop progress and courier tracking.
              </p>
            </div>

            <form onSubmit={handleLookup} className="space-y-4">
              {/* Brand Selector Tabs */}
              <div className="inline-flex flex-wrap gap-1 p-1 rounded-lg bg-neutral-100 border border-neutral-200 text-xs font-semibold">
                {(
                  [
                    { key: "AUTO", label: "All Orders", brand: null },
                    {
                      key: "CLASSIC_CONCEPTS",
                      label: "Classic Concepts",
                      brand: "CC" as const,
                    },
                    {
                      key: "CLASSIC_EDGE_53",
                      label: "Classic Edge 53",
                      brand: "CE53" as const,
                    },
                  ] as const
                ).map((b) => (
                  <button
                    key={b.key}
                    type="button"
                    onClick={() => setBrandFilter(b.key)}
                    className={`py-1.5 px-3 rounded-md transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                      brandFilter === b.key
                        ? "bg-white text-neutral-900 shadow-2xs border border-neutral-200/80"
                        : "text-neutral-600 hover:text-neutral-900"
                    }`}
                  >
                    {b.brand === "CC" && <ClassicConceptsMark size={14} />}
                    {b.brand === "CE53" && <ClassicEdgeMark size={14} />}
                    <span>{b.label}</span>
                  </button>
                ))}
              </div>

              {/* Order ID Input + Submit Row */}
              <div className="space-y-1.5">
                <label
                  htmlFor="order-id-input"
                  className="block text-xs font-semibold text-neutral-700"
                >
                  Order ID or AWB Number
                </label>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="order-id-input"
                      type="text"
                      value={orderInput}
                      onChange={(e) => setOrderInput(e.target.value)}
                      placeholder="Example: CC-2026-1089 or CE53-2026-401"
                      autoFocus
                      className="w-full rounded-lg border border-neutral-300 bg-white pl-10 pr-4 py-2.5 text-sm font-mono font-medium text-neutral-900 placeholder:font-sans placeholder:text-neutral-400 focus:outline-none focus:border-[#008069] focus:ring-2 focus:ring-[#008069]/15"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="rounded-lg bg-[#008069] hover:bg-[#006b57] text-white px-5 py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60 shrink-0"
                  >
                    <span>{loading ? "Checking..." : "Track Order"}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {errorMsg && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </form>

            {/* Inline Status Summary if Preloaded */}
            {tracking && (
              <div className="border-t border-neutral-200 pt-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-neutral-900 text-white text-[11px] font-semibold">
                      {tracking.brandLabel}
                    </span>
                    <span className="font-mono text-sm font-bold text-neutral-900">
                      {tracking.orderId}
                    </span>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[#008069] text-xs font-semibold">
                    {formatStatusLabel(tracking.shipmentStatus, tracking.orderstatus)}
                  </span>
                </div>

                <OrderTracker
                  stages={STATUS_STEPS}
                  activeIndex={activeStep}
                  compact
                  className="pt-1"
                />

                {(tracking.itemname || tracking.itemsSummary) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-700 border-t border-neutral-100 pt-3 min-w-0">
                    <span className="inline-flex items-start gap-2 min-w-0">
                      <Package className="w-4 h-4 text-neutral-500 shrink-0 mt-0.5" />
                      <span className="min-w-0 [overflow-wrap:anywhere] font-medium">
                        {tracking.itemname || tracking.itemsSummary}
                        {tracking.qty ? ` (Qty: ${tracking.qty})` : ""}
                      </span>
                    </span>
                    {tracking.dispatchdate && (
                      <span className="font-mono text-[11px] text-neutral-500">
                        Dispatch: {tracking.dispatchdate}
                      </span>
                    )}
                  </div>
                )}

                {tracking.providerTrackingUrl ? (
                  <a
                    href={tracking.providerTrackingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-2.5 px-4 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <span>Open {tracking.providerName} Live Tracking</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                ) : (
                  <div className="flex items-start gap-2 border-l-2 border-amber-500 bg-amber-50/50 pl-3.5 pr-3 py-2.5 text-xs text-neutral-700">
                    <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      Your order is currently being prepared by our workshop team.
                      Once handed over to the courier, live courier tracking will
                      appear here.
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Not Found Help Banner */}
            {notFoundId && !tracking && (
              <div className="border-l-2 border-amber-500 bg-amber-50/60 p-4 rounded-r-lg space-y-2.5">
                <div className="flex items-center gap-2 text-amber-950 font-semibold text-xs">
                  <AlertCircle className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>
                    No shipment found for Order ID{" "}
                    <code className="font-mono font-bold">{notFoundId}</code>
                  </span>
                </div>
                <p className="text-xs text-neutral-700 leading-relaxed">
                  Please check the Order ID shared on your invoice or WhatsApp
                  confirmation, or message our dispatch desk on WhatsApp.
                </p>
                <a
                  href={waSupportUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#008069] hover:bg-[#006b57] text-white px-3 py-1.5 text-xs font-semibold transition-colors"
                >
                  <WhatsAppLogoIcon size={13} />
                  <span>Ask Dispatch Desk on WhatsApp</span>
                </a>
              </div>
            )}
          </section>

          {/* Right Column: Order Progress Stages & Support */}
          <aside className="lg:col-span-5 xl:col-span-4 bg-white border border-neutral-200 rounded-lg divide-y divide-neutral-200 overflow-hidden">
            <div className="px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold text-neutral-900">
                Order Progress Stages
              </h2>
            </div>

            <ol className="divide-y divide-neutral-100 text-xs">
              {STATUS_STEPS.map((step, idx) => (
                <li key={step.key} className="px-5 py-3 flex items-start gap-3">
                  <span className="font-mono font-semibold text-neutral-400 tabular-nums shrink-0 mt-0.5">
                    0{idx + 1}
                  </span>
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-semibold text-neutral-900">
                      {step.label}
                    </div>
                    <p className="text-neutral-600 leading-snug">{step.hint}</p>
                  </div>
                </li>
              ))}
            </ol>

            <div className="px-5 py-4 bg-neutral-50/60 space-y-2.5">
              <div className="text-xs font-semibold text-neutral-900">
                Need help finding your Order ID?
              </div>
              <p className="text-xs text-neutral-600 leading-relaxed">
                Your Order ID is printed at the top of your invoice and in your
                WhatsApp confirmation message.
              </p>
              <a
                href={waSupportUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-[#008069] py-2 px-3 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <WhatsAppLogoIcon size={14} />
                <span>Message Dispatch Desk on WhatsApp</span>
              </a>
            </div>
          </aside>
        </div>
      </main>

      <footer className="w-full bg-white border-t border-neutral-200 px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-neutral-500">
        <span>Official Shipment Portal for Classic Concepts &amp; Classic Edge 53</span>
        <span>Classic Concepts Acrylic Private Limited · Hyderabad, India</span>
      </footer>
    </div>
  );
}
