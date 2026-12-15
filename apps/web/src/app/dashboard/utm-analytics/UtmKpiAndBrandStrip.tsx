"use client";

import React, { useMemo } from "react";
import {
  Activity,
  Bot,
  Eye,
  Link2,
  MousePointerClick,
  Target,
  Users,
} from "lucide-react";
import type { UtmAnalyticsPayload, UtmBrandFilter } from "@/lib/loaders/utm-analytics/types";

function DeltaTag({ delta }: { delta: number | null }) {
  if (delta === null) return null;
  const positive = delta >= 0;
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium tabular-nums ${
        positive
          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
          : "bg-rose-50 text-rose-700 border border-rose-200"
      }`}
    >
      {positive ? `+${delta}%` : `${delta}%`} vs prev
    </span>
  );
}

export const UtmKpiAndBrandStrip = React.memo(function UtmKpiAndBrandStrip({
  data,
  onSelectBrand,
}: {
  data: UtmAnalyticsPayload;
  onSelectBrand: (brand: UtmBrandFilter) => void;
}) {
  const { summary, brandComparison } = data;

  const kpis = useMemo(
    () => [
      {
        label: "Tracked Visits & Clicks",
        value: summary.totalEvents.toLocaleString("en-IN"),
        sub: `${summary.activeCampaigns} active campaigns`,
        delta: summary.eventsDeltaPct,
        icon: Activity,
        tone: "text-[#008069] bg-emerald-50 border-emerald-200",
      },
      {
        label: "Unique Visitors",
        value: summary.uniqueVisitors.toLocaleString("en-IN"),
        sub:
          data.range === "all"
            ? "Deduplicated across all time"
            : data.range === "24h"
            ? "Deduplicated across last 24 hours"
            : `Deduplicated across ${data.range.replace("d", " days")}`,
        delta: summary.visitorsDeltaPct,
        icon: Users,
        tone: "text-sky-700 bg-sky-50 border-sky-200",
      },
      {
        label: "Shortlink Clicks (ccapl.cc)",
        value: summary.shortlinkClicks.toLocaleString("en-IN"),
        sub: "Tracked 6-char redirects",
        delta: null,
        icon: Link2,
        tone: "text-teal-700 bg-teal-50 border-teal-200",
      },
      {
        label: "Product & Site Views",
        value: summary.websiteVisits.toLocaleString("en-IN"),
        sub: `${summary.productViews.toLocaleString("en-IN")} product detail views`,
        delta: null,
        icon: Eye,
        tone: "text-amber-700 bg-amber-50 border-amber-200",
      },
      {
        label: "Lead Conversions",
        value: summary.conversions.toLocaleString("en-IN"),
        sub: `${summary.conversionRatePct}% conversion rate`,
        delta: summary.conversionsDeltaPct,
        icon: Target,
        tone: "text-emerald-700 bg-emerald-50 border-emerald-200",
      },
      {
        label: "Filtered Link Previews / Bots",
        value: summary.botPreviewHits.toLocaleString("en-IN"),
        sub: data.includeBots
          ? "Included in active totals"
          : "Hidden from human totals",
        delta: null,
        icon: Bot,
        tone: "text-neutral-700 bg-neutral-100 border-neutral-200",
      },
    ],
    [data.includeBots, data.range, summary]
  );

  const cc = useMemo(
    () => brandComparison.find((b) => b.brand === "CLASSIC_CONCEPTS"),
    [brandComparison]
  );
  const ce = useMemo(
    () => brandComparison.find((b) => b.brand === "CLASSIC_EDGE_53"),
    [brandComparison]
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        {kpis.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.label}
              className="bg-white rounded-xl border border-neutral-200 p-4 flex flex-col justify-between gap-3"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-neutral-600 leading-snug">
                  {item.label}
                </span>
                <span
                  className={`w-8 h-8 rounded-lg border inline-flex items-center justify-center shrink-0 ${item.tone}`}
                >
                  <Icon className="w-4 h-4" />
                </span>
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-2xl font-semibold text-neutral-900 tabular-nums">
                    {item.value}
                  </span>
                  <DeltaTag delta={item.delta} />
                </div>
                <p className="text-xs text-neutral-500">{item.sub}</p>
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {cc && (
          <button
            type="button"
            onClick={() =>
              onSelectBrand(
                data.brandFilter === "CLASSIC_CONCEPTS"
                  ? "ALL"
                  : "CLASSIC_CONCEPTS"
              )
            }
            className={`text-left bg-white rounded-xl border p-4 transition-colors cursor-pointer ${
              data.brandFilter === "CLASSIC_CONCEPTS"
                ? "border-[#008069] ring-1 ring-[#008069]"
                : "border-neutral-200 hover:border-neutral-300"
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/classic-concepts-icon.png"
                  alt="Classic Concepts"
                  width={40}
                  height={40}
                  loading="lazy"
                  decoding="async"
                  className="w-10 h-10 rounded-lg border border-neutral-200 object-contain bg-white p-1 shrink-0"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-neutral-900 truncate">
                      Classic Concepts (CC)
                    </h3>
                    <span className="text-xs font-medium px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 tabular-nums">
                      {cc.sharePct}% share
                    </span>
                  </div>
                  <p className="text-xs text-neutral-500">{cc.domain}</p>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-xl font-semibold text-neutral-900 tabular-nums">
                  {cc.events.toLocaleString("en-IN")}
                </div>
                <div className="text-xs text-neutral-500">Total events</div>
              </div>
            </div>

            <div className="mt-3 h-2 w-full rounded-full bg-neutral-100 overflow-hidden">
              <div
                style={{ width: `${Math.min(100, Math.max(0, cc.sharePct))}%` }}
                className="h-full bg-[#008069] rounded-full transition-opacity"
              />
            </div>

            <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-neutral-100 text-xs">
              <div>
                <span className="text-neutral-500 block">Shortlinks</span>
                <span className="font-semibold text-neutral-900 tabular-nums">
                  {cc.shortlinkClicks.toLocaleString("en-IN")}
                </span>
              </div>
              <div>
                <span className="text-neutral-500 block">Product Views</span>
                <span className="font-semibold text-neutral-900 tabular-nums">
                  {cc.productViews.toLocaleString("en-IN")}
                </span>
              </div>
              <div>
                <span className="text-neutral-500 block">Unique Visitors</span>
                <span className="font-semibold text-neutral-900 tabular-nums">
                  {cc.uniqueVisitors.toLocaleString("en-IN")}
                </span>
              </div>
              <div>
                <span className="text-neutral-500 block">Conversions</span>
                <span className="font-semibold text-emerald-700 tabular-nums">
                  {cc.conversions.toLocaleString("en-IN")} ({cc.conversionRatePct}%)
                </span>
              </div>
            </div>

            {(cc.topCampaign || cc.topProduct) && (
              <div className="mt-2.5 flex flex-wrap gap-2 text-xs text-neutral-600">
                {cc.topCampaign && (
                  <span className="px-2 py-0.5 rounded bg-neutral-50 border border-neutral-200">
                    Top campaign: <strong>{cc.topCampaign}</strong>
                  </span>
                )}
                {cc.topProduct && (
                  <span className="px-2 py-0.5 rounded bg-neutral-50 border border-neutral-200 truncate max-w-[260px]">
                    Top item: <strong>{cc.topProduct}</strong>
                  </span>
                )}
              </div>
            )}
          </button>
        )}

        {ce && (
          <button
            type="button"
            onClick={() =>
              onSelectBrand(
                data.brandFilter === "CLASSIC_EDGE_53"
                  ? "ALL"
                  : "CLASSIC_EDGE_53"
              )
            }
            className={`text-left bg-white rounded-xl border p-4 transition-colors cursor-pointer ${
              data.brandFilter === "CLASSIC_EDGE_53"
                ? "border-sky-600 ring-1 ring-sky-600"
                : "border-neutral-200 hover:border-neutral-300"
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/classic-edge-icon.png"
                  alt="Classic Edge 53"
                  width={40}
                  height={40}
                  loading="lazy"
                  decoding="async"
                  className="w-10 h-10 rounded-lg border border-neutral-200 object-contain bg-white p-1 shrink-0"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-neutral-900 truncate">
                      Classic Edge 53 (CE53)
                    </h3>
                    <span className="text-xs font-medium px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 tabular-nums">
                      {ce.sharePct}% share
                    </span>
                  </div>
                  <p className="text-xs text-neutral-500">{ce.domain}</p>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-xl font-semibold text-neutral-900 tabular-nums">
                  {ce.events.toLocaleString("en-IN")}
                </div>
                <div className="text-xs text-neutral-500">Total events</div>
              </div>
            </div>

            <div className="mt-3 h-2 w-full rounded-full bg-neutral-100 overflow-hidden">
              <div
                style={{ width: `${Math.min(100, Math.max(0, ce.sharePct))}%` }}
                className="h-full bg-sky-600 rounded-full transition-opacity"
              />
            </div>

            <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-neutral-100 text-xs">
              <div>
                <span className="text-neutral-500 block">Shortlinks</span>
                <span className="font-semibold text-neutral-900 tabular-nums">
                  {ce.shortlinkClicks.toLocaleString("en-IN")}
                </span>
              </div>
              <div>
                <span className="text-neutral-500 block">Machine Views</span>
                <span className="font-semibold text-neutral-900 tabular-nums">
                  {ce.productViews.toLocaleString("en-IN")}
                </span>
              </div>
              <div>
                <span className="text-neutral-500 block">Unique Visitors</span>
                <span className="font-semibold text-neutral-900 tabular-nums">
                  {ce.uniqueVisitors.toLocaleString("en-IN")}
                </span>
              </div>
              <div>
                <span className="text-neutral-500 block">Conversions</span>
                <span className="font-semibold text-sky-700 tabular-nums">
                  {ce.conversions.toLocaleString("en-IN")} ({ce.conversionRatePct}%)
                </span>
              </div>
            </div>

            {(ce.topCampaign || ce.topProduct) && (
              <div className="mt-2.5 flex flex-wrap gap-2 text-xs text-neutral-600">
                {ce.topCampaign && (
                  <span className="px-2 py-0.5 rounded bg-neutral-50 border border-neutral-200">
                    Top campaign: <strong>{ce.topCampaign}</strong>
                  </span>
                )}
                {ce.topProduct && (
                  <span className="px-2 py-0.5 rounded bg-neutral-50 border border-neutral-200 truncate max-w-[260px]">
                    Top item: <strong>{ce.topProduct}</strong>
                  </span>
                )}
              </div>
            )}
          </button>
        )}
      </div>
    </div>
  );
});
