"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  Search,
} from "lucide-react";
import {
  ClassicConceptsMark,
  ClassicConceptsWordmark,
  ClassicEdgeMark,
  ClassicEdgeWordmark,
  WhatsAppLogoIcon,
} from "@cc/ui/brand";
import { OrderTracker } from "@cc/ui/motion-ui/OrderTracker";
import { formatDateTimeIst } from "@cc/ui/dates";

export interface PublicOrderTrackingDetail {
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

const ORDER_STAGES = [
  {
    key: "pending",
    label: "Pending",
    hint: "Order received by our team.",
    description:
      "We have received your order and are checking the details.",
  },
  {
    key: "new",
    label: "New",
    hint: "Order confirmed and added to our workshop schedule.",
    description:
      "Your order is confirmed and queued to start work in our workshop.",
  },
  {
    key: "under cutting",
    label: "Under Cutting",
    hint: "Your order is being made in our workshop.",
    description:
      "Our workshop team is cutting, finishing, and checking your order.",
  },
  {
    key: "ready to ship",
    label: "Ready to Ship",
    hint: "Order is complete and packed for dispatch.",
    description:
      "Work is finished and your order is packed safely for courier pickup.",
  },
  {
    key: "shipped",
    label: "Shipped",
    hint: "Handed over to the courier and on the way.",
    description:
      "Your parcel has been picked up by the courier and is moving toward your address.",
  },
  {
    key: "delivered",
    label: "Delivered",
    hint: "Delivered to your address.",
    description:
      "Your order has been delivered. Message us on WhatsApp if you need any help.",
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

function getStageBadgeStyle(stepIndex: number): string {
  if (stepIndex >= 5) return "bg-emerald-50 text-[#008069] border-emerald-200";
  if (stepIndex === 4) return "bg-sky-50 text-sky-800 border-sky-200";
  if (stepIndex === 3) return "bg-[#e8f5f0] text-[#008069] border-[#a7dfd0]";
  if (stepIndex === 2) return "bg-amber-50 text-amber-800 border-amber-200";
  return "bg-neutral-100 text-neutral-800 border-neutral-200";
}

const HeaderOrderSearchForm = React.memo(function HeaderOrderSearchForm({
  onSearch,
}: {
  onSearch: (rawOrder: string) => void;
}) {
  const [headerQuery, setHeaderQuery] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSearch(headerQuery);
      }}
      className="hidden md:flex items-center gap-1.5"
    >
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={headerQuery}
          onChange={(e) => setHeaderQuery(e.target.value)}
          placeholder="Order ID or AWB..."
          aria-label="Search another Order ID or AWB"
          className="w-48 lg:w-60 rounded-lg border border-neutral-300 bg-white pl-8 pr-2.5 py-1.5 text-xs font-mono text-neutral-900 placeholder:font-sans placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus:ring-2 focus:ring-[#008069]/15"
        />
      </div>
      <button
        type="submit"
        className="rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 px-2.5 py-1.5 text-xs font-semibold cursor-pointer transition-colors"
      >
        Go
      </button>
    </form>
  );
});

export function OrderTrackingDetailClient({
  requestedId,
  initialTracking,
  portalHomeHref,
  isTrackingHost,
}: {
  requestedId: string;
  initialTracking: PublicOrderTrackingDetail | null;
  portalHomeHref: string;
  isTrackingHost: boolean;
}) {
  const router = useRouter();
  const [tracking, setTracking] = useState<PublicOrderTrackingDetail | null>(
    initialTracking
  );
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<"" | "LINK" | "AWB">("");
  const [searchDraft, setSearchDraft] = useState(requestedId);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const displayOrderId =
    tracking?.orderno || tracking?.orderId || requestedId || "Order";
  const activeStep = tracking
    ? getStepIndex(tracking.shipmentStatus, tracking.orderstatus)
    : 0;
  const activeStage = ORDER_STAGES[activeStep] ?? ORDER_STAGES[0];
  const awbValue = (tracking?.awbNo || tracking?.awbNumber || "").trim();
  const hasCourierUrl = Boolean(
    tracking?.providerTrackingUrl &&
      /^https?:\/\//i.test(tracking.providerTrackingUrl)
  );
  const courierDisplay =
    tracking?.courierName || tracking?.providerName || "Assigned at dispatch";
  const isEdgeOrder = tracking?.brand === "CLASSIC_EDGE_53";

  const waSupportUrl = useMemo(
    () =>
      `https://wa.me/917337220568?text=${encodeURIComponent(
        displayOrderId
          ? `Hello Classic Concepts team, I need an update on my order ${displayOrderId}.`
          : "Hello Classic Concepts team, I need help tracking my order."
      )}`,
    [displayOrderId]
  );

  async function handleCopy(kind: "LINK" | "AWB", value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(kind);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey(""), 2000);
    } catch {
      // Clipboard write unavailable
    }
  }

  async function handleRefreshStatus() {
    if (refreshing || !displayOrderId) return;
    setRefreshing(true);
    setRefreshError(null);
    try {
      const res = await fetch(
        `/api/tracking/lookup?order=${encodeURIComponent(displayOrderId)}`,
        { cache: "no-store" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setRefreshError(data.error || "Could not refresh tracking right now.");
        return;
      }
      if (data.found && data.tracking) {
        setTracking(data.tracking);
      } else {
        setTracking(null);
      }
    } catch {
      setRefreshError("Network error while checking for updates.");
    } finally {
      setRefreshing(false);
    }
  }

  const navigateToOrder = useCallback(
    (rawOrderInput: string) => {
      const cleaned = rawOrderInput.trim();
      if (!cleaned) return;
      const targetPath = isTrackingHost
        ? `/${encodeURIComponent(cleaned)}`
        : `/tracking/${encodeURIComponent(cleaned)}`;
      router.push(targetPath);
    },
    [isTrackingHost, router]
  );

  return (
    <div className="min-h-dvh bg-neutral-50 text-neutral-900 flex flex-col justify-between">
      <header className="w-full bg-white border-b border-neutral-200 sticky top-0 z-30">
        <div className="w-full px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {isEdgeOrder ? (
              <div className="flex items-center gap-3">
                <ClassicEdgeWordmark height={34} />
                <span className="hidden sm:inline-block h-5 w-px bg-neutral-200" />
                <ClassicConceptsWordmark
                  height={28}
                  variant="light"
                  className="hidden sm:block opacity-85"
                />
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <ClassicConceptsWordmark height={36} variant="light" />
                <span className="hidden sm:inline-block h-5 w-px bg-neutral-200" />
                <ClassicEdgeWordmark
                  height={26}
                  className="hidden sm:block opacity-90"
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <HeaderOrderSearchForm onSearch={navigateToOrder} />

            <Link
              href={portalHomeHref}
              className="rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 px-3 py-1.5 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Track Another</span>
            </Link>
            <a
              href={waSupportUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100/70 text-[#008069] px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <WhatsAppLogoIcon size={14} />
              <span className="hidden sm:inline">WhatsApp Support</span>
              <span className="sm:hidden">Support</span>
            </a>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full">
        {tracking ? (
          <div className="w-full">
            {/* Full-Width Order Status & Stepper Band */}
            <section className="w-full bg-white border-b border-neutral-200">
              <div className="w-full px-4 sm:px-6 lg:px-8 py-6 space-y-6">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                      <span className="inline-flex items-center gap-1.5 font-medium text-neutral-700">
                        {isEdgeOrder ? (
                          <ClassicEdgeMark size={14} />
                        ) : (
                          <ClassicConceptsMark size={14} />
                        )}
                        <span>{tracking.brandLabel}</span>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Updated {formatDateTimeIst(tracking.updatedAt)}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <h1 className="font-mono text-2xl sm:text-3xl font-semibold tracking-tight text-neutral-900 [overflow-wrap:anywhere]">
                        Order {displayOrderId}
                      </h1>
                      <span
                        className={`inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold ${getStageBadgeStyle(
                          activeStep
                        )}`}
                      >
                        {activeStage.label}
                      </span>
                    </div>

                    <p className="text-sm text-neutral-600">{activeStage.hint}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopy(
                          "LINK",
                          typeof window !== "undefined"
                            ? window.location.href
                            : tracking.publicTrackingUrl
                        )
                      }
                      className="rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 px-3 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      {copiedKey === "LINK" ? (
                        <Check className="w-3.5 h-3.5 text-[#008069]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedKey === "LINK" ? "Copied Link" : "Copy Link"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRefreshStatus()}
                      disabled={refreshing}
                      className="rounded-lg bg-[#008069] hover:bg-[#006b57] text-white px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 transition-colors"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
                      />
                      <span>{refreshing ? "Refreshing..." : "Refresh Status"}</span>
                    </button>
                  </div>
                </div>

                {refreshError && (
                  <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                    <span>{refreshError}</span>
                  </div>
                )}

                <div className="border-t border-neutral-100 pt-6">
                  <OrderTracker stages={ORDER_STAGES} activeIndex={activeStep} />
                </div>
              </div>
            </section>

            {/* Full-Width 12-Column Details Grid */}
            <div className="w-full px-4 sm:px-6 lg:px-8 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Order Details & Stage List */}
              <section className="lg:col-span-7 xl:col-span-8 bg-white border border-neutral-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-neutral-200 flex items-center justify-between gap-3">
                  <h2 className="font-display text-sm font-semibold text-neutral-900">
                    Order Details
                  </h2>
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-600">
                    {isEdgeOrder ? (
                      <ClassicEdgeMark size={14} />
                    ) : (
                      <ClassicConceptsMark size={14} />
                    )}
                    <span>{tracking.brandLabel}</span>
                  </span>
                </div>

                <dl className="divide-y divide-neutral-200 text-sm">
                  <div className="px-5 py-4 space-y-1">
                    <dt className="text-xs font-medium text-neutral-500">
                      Item / Description
                    </dt>
                    <dd className="font-semibold text-neutral-900 [overflow-wrap:anywhere]">
                      {tracking.itemname ||
                        tracking.itemsSummary ||
                        "Custom Acrylic Order"}
                    </dd>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-neutral-200">
                    <div className="px-5 py-4 space-y-1">
                      <dt className="text-xs font-medium text-neutral-500">
                        Quantity
                      </dt>
                      <dd className="font-mono font-semibold text-neutral-900 tabular-nums">
                        {tracking.qty || "1"}
                      </dd>
                    </div>

                    <div className="px-5 py-4 space-y-1">
                      <dt className="text-xs font-medium text-neutral-500">
                        Brand
                      </dt>
                      <dd className="font-semibold text-neutral-900">
                        {tracking.brandLabel}
                      </dd>
                    </div>

                    <div className="px-5 py-4 space-y-1">
                      <dt className="text-xs font-medium text-neutral-500">
                        {tracking.salesperson ? "Sales Coordinator" : "Current Stage"}
                      </dt>
                      <dd className="font-semibold text-neutral-900">
                        {tracking.salesperson || activeStage.label}
                      </dd>
                    </div>
                  </div>

                  {(tracking.dispatchdate || tracking.estimatedDelivery) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-neutral-200">
                      {tracking.dispatchdate && (
                        <div className="px-5 py-4 space-y-1">
                          <dt className="text-xs font-medium text-neutral-500">
                            Planned Dispatch Date
                          </dt>
                          <dd className="font-mono font-semibold text-neutral-900">
                            {tracking.dispatchdate}
                          </dd>
                        </div>
                      )}
                      {tracking.estimatedDelivery && (
                        <div className="px-5 py-4 space-y-1">
                          <dt className="text-xs font-medium text-neutral-500">
                            Estimated Delivery
                          </dt>
                          <dd className="font-mono font-semibold text-neutral-900">
                            {tracking.estimatedDelivery}
                          </dd>
                        </div>
                      )}
                    </div>
                  )}
                </dl>

                <div className="border-t border-neutral-200 px-5 py-4 space-y-3">
                  <h3 className="text-xs font-semibold text-neutral-900">
                    Order Stages
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2.5 text-xs">
                    {ORDER_STAGES.map((stage, idx) => {
                      const isDone = idx < activeStep;
                      const isCurrent = idx === activeStep;
                      return (
                        <div
                          key={stage.key}
                          className="flex items-start justify-between gap-3 py-1.5 border-b border-neutral-100 last:border-b-0"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div
                              className={`font-semibold ${
                                isCurrent
                                  ? "text-[#008069]"
                                  : isDone
                                  ? "text-neutral-900"
                                  : "text-neutral-500"
                              }`}
                            >
                              {idx + 1}. {stage.label}
                            </div>
                            <p className="text-neutral-500 leading-snug">
                              {stage.hint}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                              isCurrent
                                ? "bg-[#e8f5f0] text-[#008069]"
                                : isDone
                                ? "bg-neutral-100 text-neutral-700"
                                : "text-neutral-500"
                            }`}
                          >
                            {isDone ? "Done" : isCurrent ? "Current" : "Upcoming"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>

              {/* Courier, AWB & Dispatch Support Panel */}
              <aside className="lg:col-span-5 xl:col-span-4 bg-white border border-neutral-200 rounded-lg divide-y divide-neutral-200 overflow-hidden">
                <div className="px-5 py-3.5">
                  <h2 className="font-display text-sm font-semibold text-neutral-900">
                    Courier &amp; Delivery
                  </h2>
                </div>

                <div className="px-5 py-4 space-y-4 text-sm">
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-neutral-500">
                      Courier Partner
                    </div>
                    <div className="font-semibold text-neutral-900">
                      {courierDisplay}
                    </div>
                  </div>

                  {awbValue ? (
                    <div className="border-t border-neutral-100 pt-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-neutral-500">
                          AWB / Tracking Number
                        </div>
                        <div className="font-mono font-bold text-neutral-900 truncate mt-0.5">
                          {awbValue}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopy("AWB", awbValue)}
                        className="rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 px-2.5 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                      >
                        {copiedKey === "AWB" ? (
                          <Check className="w-3.5 h-3.5 text-[#008069]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedKey === "AWB" ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="border-l-2 border-amber-500 bg-amber-50/50 pl-3.5 pr-3 py-2.5 text-xs text-neutral-700 leading-relaxed">
                      Your order is currently being prepared by our workshop team.
                      Once handed over to the courier, your AWB number and live
                      carrier tracking link will appear right here.
                    </div>
                  )}

                  {hasCourierUrl && tracking.providerTrackingUrl && (
                    <a
                      href={tracking.providerTrackingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full rounded-lg bg-[#008069] hover:bg-[#006b57] text-white py-2.5 px-4 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <span>Open {tracking.providerName} Live Tracking</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                <div className="px-5 py-4 bg-neutral-50/60 space-y-2.5">
                  <div className="text-sm font-semibold text-neutral-900">
                    Need help with this order?
                  </div>
                  <p className="text-xs text-neutral-600 leading-relaxed">
                    Message our dispatch desk directly on WhatsApp with Order{" "}
                    <span className="font-mono font-semibold text-neutral-900">
                      {displayOrderId}
                    </span>{" "}
                    and our team will assist right away.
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
          </div>
        ) : (
          <div className="w-full px-4 sm:px-6 lg:px-8 py-8">
            <section className="w-full bg-white border border-neutral-200 rounded-lg p-6 sm:p-8 space-y-5">
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-amber-700">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>Shipment Not Found</span>
                </div>
                <h1 className="font-display text-xl sm:text-2xl font-bold text-neutral-900">
                  Order{" "}
                  <span className="font-mono">{requestedId || "Unknown"}</span>{" "}
                  not found
                </h1>
                <p className="text-sm text-neutral-600 leading-relaxed">
                  Please check the Order ID or AWB number on your invoice or
                  WhatsApp confirmation, or search another Order ID below.
                </p>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  navigateToOrder(searchDraft);
                }}
                className="flex flex-col sm:flex-row gap-2.5"
              >
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchDraft}
                    onChange={(e) => setSearchDraft(e.target.value)}
                    placeholder="Example: CC-2026-1089 or CE53-2026-401"
                    className="w-full rounded-lg border border-neutral-300 bg-white pl-10 pr-4 py-2.5 text-sm font-mono font-medium text-neutral-900 focus:outline-none focus:border-[#008069] focus:ring-2 focus:ring-[#008069]/15"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-lg bg-[#008069] hover:bg-[#006b57] text-white px-5 py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors shrink-0"
                >
                  <span>Check Status</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <a
                  href={waSupportUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-[#008069] px-4 py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors shrink-0"
                >
                  <WhatsAppLogoIcon size={14} />
                  <span>Ask on WhatsApp</span>
                </a>
              </form>
            </section>
          </div>
        )}
      </main>

      <footer className="w-full bg-white border-t border-neutral-200 px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-neutral-500">
        <span>Official Shipment Portal for Classic Concepts &amp; Classic Edge 53</span>
        <span>Classic Concepts Acrylic Private Limited · Hyderabad, India</span>
      </footer>
    </div>
  );
}
