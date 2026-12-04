"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
  Truck,
  User,
} from "lucide-react";
import {
  ClassicConceptsMark,
  ClassicConceptsWordmark,
  ClassicEdgeMark,
  ClassicEdgeWordmark,
  ECOSYSTEM_TRACKING_WALLPAPER_STYLE,
  WhatsAppLogoIcon,
  formatDateTimeIst,
} from "@cc/ui";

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
    hint: "Order received by Classic Concepts / Classic Edge 53 desk.",
  },
  {
    key: "new",
    label: "New",
    hint: "Order confirmed and queued for workshop scheduling.",
  },
  {
    key: "under cutting",
    label: "Under Cutting",
    hint: "Your order is in precision fabrication at our facility.",
  },
  {
    key: "ready to ship",
    label: "Ready to Ship",
    hint: "Fabrication and quality checks are complete; packing for dispatch.",
  },
  {
    key: "shipped",
    label: "Shipped",
    hint: "Handed over to the courier partner and moving toward you.",
  },
  {
    key: "delivered",
    label: "Delivered",
    hint: "Shipment marked delivered at the destination address.",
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
  return "bg-slate-100 text-slate-800 border-slate-200";
}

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

  const waSupportUrl = `https://wa.me/917337220568?text=${encodeURIComponent(
    displayOrderId
      ? `Hello Classic Concepts team, I need an update on my order ${displayOrderId}.`
      : "Hello Classic Concepts team, I need help tracking my order."
  )}`;

  async function handleCopy(kind: "LINK" | "AWB", value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(kind);
      setTimeout(() => setCopiedKey(""), 2000);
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

  function handleSearchAnother(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = searchDraft.trim();
    if (!cleaned) return;
    const targetPath = isTrackingHost
      ? `/${encodeURIComponent(cleaned)}`
      : `/tracking/${encodeURIComponent(cleaned)}`;
    router.push(targetPath);
  }

  return (
    <div
      style={ECOSYSTEM_TRACKING_WALLPAPER_STYLE}
      className="min-h-dvh text-[#111b21] flex flex-col justify-between cc-page-in"
    >
      <header className="bg-white/95 backdrop-blur-xs border-b border-[#d1d7db]/85 sticky top-0 z-30">
        <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {isEdgeOrder ? (
              <div className="flex items-center gap-3">
                <ClassicEdgeWordmark height={34} />
                <span className="hidden sm:inline-block h-5 w-px bg-slate-200" />
                <ClassicConceptsWordmark
                  height={28}
                  variant="light"
                  className="hidden sm:block opacity-85"
                />
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <ClassicConceptsWordmark height={36} variant="light" />
                <span className="hidden sm:inline-block h-5 w-px bg-slate-200" />
                <ClassicEdgeWordmark
                  height={26}
                  className="hidden sm:block opacity-90"
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              href={portalHomeHref}
              className="cc-btn cc-btn-sm cc-btn-secondary"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Track Another Order</span>
            </Link>
            <a
              href={waSupportUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="cc-btn cc-btn-sm bg-[#e8f5f0] hover:bg-[#d7efe6] text-[#008069] border border-[#a7dfd0]"
            >
              <WhatsAppLogoIcon size={14} />
              <span className="hidden sm:inline">WhatsApp Support</span>
              <span className="sm:hidden">Support</span>
            </a>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
        {tracking ? (
          <div className="space-y-5">
            {/* Hero Order Summary & 6-Stage Progress */}
            <section className="bg-white rounded-2xl border border-[#d1d7db]/85 p-5 sm:p-7 cc-bubble-surface space-y-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-5">
                <div className="space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-800">
                      {isEdgeOrder ? (
                        <ClassicEdgeMark size={15} />
                      ) : (
                        <ClassicConceptsMark size={15} />
                      )}
                      <span>{tracking.brandLabel}</span>
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-semibold ${getStageBadgeStyle(
                        activeStep
                      )}`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{activeStage.label}</span>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-baseline gap-2.5">
                    <span className="text-xs font-medium text-[#54656f]">
                      Order ID
                    </span>
                    <h1 className="font-mono text-xl sm:text-2xl font-bold tracking-tight text-[#111b21] [overflow-wrap:anywhere]">
                      {displayOrderId}
                    </h1>
                  </div>
                  <p className="text-sm text-[#54656f]">{activeStage.hint}</p>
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
                    className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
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
                    className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
                    />
                    <span>{refreshing ? "Refreshing..." : "Refresh Status"}</span>
                  </button>
                </div>
              </div>

              {refreshError && (
                <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                  <span>{refreshError}</span>
                </div>
              )}

              {/* GPU-Composited 6-Stage Milestone Bar */}
              <div className="space-y-3">
                <div className="cc-progress-rail">
                  <div
                    className="cc-progress-fill"
                    style={{
                      transform: `scaleX(${(activeStep + 1) / ORDER_STAGES.length})`,
                    }}
                  />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                  {ORDER_STAGES.map((st, idx) => {
                    const isCompleted = idx < activeStep;
                    const isCurrent = idx === activeStep;
                    return (
                      <div
                        key={st.key}
                        className={`rounded-xl border px-3 py-2.5 transition-colors ${
                          isCurrent
                            ? "border-[#008069] bg-[#e8f5f0]/75"
                            : isCompleted
                            ? "border-emerald-200 bg-emerald-50/40"
                            : "border-slate-200/80 bg-slate-50/70"
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`w-4 h-4 rounded-full text-[10px] font-bold inline-flex items-center justify-center shrink-0 ${
                              isCurrent
                                ? "bg-[#008069] text-white"
                                : isCompleted
                                ? "bg-emerald-600 text-white"
                                : "bg-slate-200 text-slate-600"
                            }`}
                          >
                            {isCompleted ? (
                              <Check className="w-2.5 h-2.5" />
                            ) : (
                              idx + 1
                            )}
                          </span>
                          <span
                            className={`text-xs font-semibold truncate ${
                              isCurrent || isCompleted
                                ? "text-[#111b21]"
                                : "text-slate-400"
                            }`}
                          >
                            {st.label}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Order Info & Courier Section */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Order Summary Card */}
              <section className="lg:col-span-7 bg-white rounded-2xl border border-[#d1d7db]/85 p-5 sm:p-6 cc-bubble-surface space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <h2 className="font-display text-base font-semibold text-[#111b21] flex items-center gap-2">
                    <Package className="w-4 h-4 text-[#008069]" />
                    <span>Order Summary</span>
                  </h2>
                  <span className="text-xs text-[#54656f]">
                    Updated {formatDateTimeIst(tracking.updatedAt)}
                  </span>
                </div>

                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-sm">
                  <div className="sm:col-span-2 rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1">
                    <dt className="text-xs font-medium text-[#54656f]">
                      Product / Description
                    </dt>
                    <dd className="font-semibold text-[#111b21] [overflow-wrap:anywhere]">
                      {tracking.itemname ||
                        tracking.itemsSummary ||
                        "Custom Acrylic Order"}
                    </dd>
                  </div>

                  <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1">
                    <dt className="text-xs font-medium text-[#54656f]">
                      Quantity
                    </dt>
                    <dd className="font-mono font-semibold text-[#111b21] tabular-nums">
                      {tracking.qty || "1"}
                    </dd>
                  </div>

                  <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1">
                    <dt className="text-xs font-medium text-[#54656f]">Brand</dt>
                    <dd className="font-semibold text-[#111b21] flex items-center gap-1.5">
                      {isEdgeOrder ? (
                        <ClassicEdgeMark size={15} />
                      ) : (
                        <ClassicConceptsMark size={15} />
                      )}
                      <span>{tracking.brandLabel}</span>
                    </dd>
                  </div>

                  {tracking.dispatchdate && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1">
                      <dt className="text-xs font-medium text-[#54656f] flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5" />
                        <span>Planned Dispatch Date</span>
                      </dt>
                      <dd className="font-mono font-semibold text-[#111b21]">
                        {tracking.dispatchdate}
                      </dd>
                    </div>
                  )}

                  {tracking.estimatedDelivery && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1">
                      <dt className="text-xs font-medium text-[#54656f] flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5" />
                        <span>Estimated Delivery</span>
                      </dt>
                      <dd className="font-mono font-semibold text-[#111b21]">
                        {tracking.estimatedDelivery}
                      </dd>
                    </div>
                  )}

                  {tracking.salesperson && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1">
                      <dt className="text-xs font-medium text-[#54656f] flex items-center gap-1.5">
                        <User className="w-3.5 h-3.5" />
                        <span>Sales Coordinator</span>
                      </dt>
                      <dd className="font-semibold text-[#111b21]">
                        {tracking.salesperson}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>

              {/* Courier & Delivery Details Card */}
              <div className="lg:col-span-5 space-y-4">
                <section className="bg-white rounded-2xl border border-[#d1d7db]/85 p-5 sm:p-6 cc-bubble-surface space-y-4">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                    <h2 className="font-display text-base font-semibold text-[#111b21] flex items-center gap-2">
                      <Truck className="w-4 h-4 text-[#008069]" />
                      <span>Courier &amp; Delivery</span>
                    </h2>
                  </div>

                  <div className="space-y-3 text-sm">
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1">
                      <div className="text-xs font-medium text-[#54656f]">
                        Courier Partner
                      </div>
                      <div className="font-semibold text-[#111b21]">
                        {courierDisplay}
                      </div>
                    </div>

                    {awbValue ? (
                      <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-[#54656f]">
                            AWB / Tracking Number
                          </div>
                          <div className="font-mono font-bold text-[#111b21] truncate mt-0.5">
                            {awbValue}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopy("AWB", awbValue)}
                          className="cc-btn cc-btn-sm cc-btn-secondary shrink-0 cursor-pointer"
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
                      <div className="rounded-xl bg-amber-50/75 border border-amber-200 p-3.5 flex items-start gap-2.5 text-xs text-amber-950">
                        <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                        <p className="leading-relaxed">
                          Your order is currently being prepared by our workshop
                          team. Once handed over to the courier, your AWB number
                          and live carrier tracking link will appear right here on
                          this page.
                        </p>
                      </div>
                    )}

                    {hasCourierUrl && tracking.providerTrackingUrl && (
                      <a
                        href={tracking.providerTrackingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="cc-btn cc-btn-primary w-full justify-center py-2.5"
                      >
                        <span>Open {tracking.providerName} Live Tracking</span>
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    )}
                  </div>
                </section>

                <section className="bg-white rounded-2xl border border-[#d1d7db]/85 p-5 cc-bubble-surface space-y-3">
                  <div className="text-sm font-semibold text-[#111b21]">
                    Need dispatch help?
                  </div>
                  <p className="text-xs text-[#54656f] leading-relaxed">
                    Message our dispatch desk directly on WhatsApp with Order{" "}
                    <span className="font-mono font-semibold text-[#111b21]">
                      {displayOrderId}
                    </span>{" "}
                    and our team will assist right away.
                  </p>
                  <a
                    href={waSupportUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cc-btn cc-btn-sm cc-btn-secondary w-full justify-center text-[#008069]"
                  >
                    <WhatsAppLogoIcon size={14} />
                    <span>Message Dispatch Desk on WhatsApp</span>
                  </a>
                </section>
              </div>
            </div>
          </div>
        ) : (
          <div className="max-w-xl mx-auto">
            <section className="bg-white rounded-2xl border border-[#d1d7db]/85 p-6 sm:p-8 cc-bubble-surface space-y-5 text-center">
              <div className="mx-auto w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center">
                <AlertCircle className="w-6 h-6" />
              </div>

              <div className="space-y-1.5">
                <h1 className="font-display text-xl sm:text-2xl font-bold text-[#111b21]">
                  Order{" "}
                  <span className="font-mono">{requestedId || "Unknown"}</span>{" "}
                  not found
                </h1>
                <p className="text-sm text-[#54656f] leading-relaxed">
                  Please check the Order ID or AWB number on your invoice or
                  WhatsApp message, or try searching another Order ID below.
                </p>
              </div>

              <form onSubmit={handleSearchAnother} className="space-y-3 text-left">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchDraft}
                    onChange={(e) => setSearchDraft(e.target.value)}
                    placeholder="Example: CC-2026-1089 or CE53-2026-401"
                    className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-4 py-2.5 text-sm font-mono font-medium text-[#111b21] focus:outline-none focus:border-[#008069] focus:ring-2 focus:ring-[#008069]/15"
                  />
                </div>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="submit"
                    className="flex-1 cc-btn cc-btn-primary justify-center cursor-pointer"
                  >
                    <span>Look Up Order</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <a
                    href={waSupportUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 cc-btn cc-btn-secondary justify-center text-[#008069]"
                  >
                    <WhatsAppLogoIcon size={14} />
                    <span>Ask Dispatch Desk</span>
                  </a>
                </div>
              </form>
            </section>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-center gap-3 text-xs text-[#3b4a54] pt-6">
          <span className="inline-flex items-center gap-1.5 bg-white/85 backdrop-blur-xs border border-[#d1d7db]/80 px-3.5 py-1.5 rounded-full shadow-2xs">
            <ShieldCheck className="w-4 h-4 text-[#008069]" />
            <span>
              Official Shipment Portal for Classic Concepts &amp; Classic Edge 53
            </span>
          </span>
        </div>
      </main>

      <footer className="py-4 px-4 text-center text-xs text-slate-500 border-t border-[#d1d7db]/85 bg-white/95">
        Classic Concepts Acrylic Private Limited · Classic Edge 53 · Hyderabad,
        India
      </footer>
    </div>
  );
}
