"use client";

import React, { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { formatDateTimeIst } from "@cc/ui";
import type { UtmAnalyticsPayload } from "@/lib/loaders/utm-analytics/types";

function BrandTag({ brand }: { brand: string }) {
  if (brand === "CLASSIC_EDGE_53") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-sky-50 text-sky-700 border border-sky-200">
        CE53
      </span>
    );
  }
  if (brand === "CLASSIC_CONCEPTS") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
        CC
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-neutral-100 text-neutral-700 border border-neutral-200">
      Other
    </span>
  );
}

export function UtmProductsAndLinks({ data }: { data: UtmAnalyticsPayload }) {
  const [copiedCode, setCopiedCode] = useState<string>("");
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyShortUrl = async (code: string) => {
    const url = `https://ccapl.cc/${code}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(code);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedCode(""), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-white rounded-xl border border-neutral-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">
              Top Products &amp; Pages Across CC and CE53
            </h2>
            <p className="text-xs text-neutral-500">
              Combines shortlink interest, website product page views, and WhatsApp/enquiry conversions.
            </p>
          </div>
          <span className="text-xs text-neutral-500 tabular-nums">
            {data.byProduct.length} tracked pages
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-600 font-medium">
                <th className="py-2.5 px-4">Product / Page</th>
                <th className="py-2.5 px-4">Brand</th>
                <th className="py-2.5 px-4">Category</th>
                <th className="py-2.5 px-4 text-right">Shortlink Clicks</th>
                <th className="py-2.5 px-4 text-right">Product Views</th>
                <th className="py-2.5 px-4 text-right">Total Events</th>
                <th className="py-2.5 px-4 text-right">Visitors</th>
                <th className="py-2.5 px-4 text-right">Conversions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {data.byProduct.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 px-4 text-center text-neutral-500">
                    No product or page traffic recorded yet.
                  </td>
                </tr>
              ) : (
                data.byProduct.map((item) => (
                  <tr
                    key={`${item.brand}-${item.productSlug}-${item.pathname}`}
                    className="hover:bg-neutral-50 transition-colors"
                  >
                    <td className="py-2.5 px-4 max-w-[320px]">
                      <div className="font-medium text-neutral-900 truncate">
                        {item.sampleTitle}
                      </div>
                      <div className="text-[11px] text-neutral-500 truncate">
                        {item.pathname}
                      </div>
                    </td>
                    <td className="py-2.5 px-4">
                      <BrandTag brand={item.brand} />
                    </td>
                    <td className="py-2.5 px-4 text-neutral-600">
                      {item.productCategory}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-neutral-800">
                      {item.shortlinkClicks.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-neutral-800">
                      {item.productViews.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-medium text-neutral-900">
                      {item.events.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-neutral-700">
                      {item.uniqueVisitors.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-semibold text-emerald-700">
                      {item.conversions.toLocaleString("en-IN")} ({item.conversionRatePct}%)
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="bg-white rounded-xl border border-neutral-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">
              ccapl.cc Shortlink Leaderboard
            </h2>
            <p className="text-xs text-neutral-500">
              Separates real customer clicks from WhatsApp or social link-preview bots.
            </p>
          </div>
          <span className="text-xs text-neutral-500 tabular-nums">
            Showing top {data.byShortLink.length} links
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-600 font-medium">
                <th className="py-2.5 px-4">Short Link</th>
                <th className="py-2.5 px-4">Title &amp; Target</th>
                <th className="py-2.5 px-4">Brand</th>
                <th className="py-2.5 px-4">Campaign</th>
                <th className="py-2.5 px-4 text-right">Human Clicks (Period)</th>
                <th className="py-2.5 px-4 text-right">Preview Bots</th>
                <th className="py-2.5 px-4 text-right">All-Time Total</th>
                <th className="py-2.5 px-4">Last Clicked (IST)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {data.byShortLink.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 px-4 text-center text-neutral-500">
                    No short links match this filter.
                  </td>
                </tr>
              ) : (
                data.byShortLink.map((lnk) => (
                  <tr key={lnk.code} className="hover:bg-neutral-50 transition-colors">
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span className="font-mono font-semibold text-[#008069]">
                          ccapl.cc/{lnk.code}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyShortUrl(lnk.code)}
                          aria-label={`Copy short link ccapl.cc/${lnk.code}`}
                          title="Copy short link"
                          className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center p-1 rounded hover:bg-neutral-200/70 text-neutral-500 cursor-pointer"
                        >
                          {copiedCode === lnk.code ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="py-2.5 px-4 max-w-[320px]">
                      <div className="font-medium text-neutral-900 truncate">
                        {lnk.title}
                      </div>
                      <a
                        href={lnk.targetUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-neutral-500 hover:text-[#008069] truncate max-w-full"
                      >
                        <span className="truncate">{lnk.targetUrl}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    </td>
                    <td className="py-2.5 px-4">
                      <BrandTag brand={lnk.brand} />
                    </td>
                    <td className="py-2.5 px-4 text-neutral-600">
                      {lnk.utmCampaign || "None"}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-semibold text-neutral-900">
                      {lnk.periodHumanClicks.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-neutral-500">
                      {lnk.periodBotHits.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-neutral-700">
                      {lnk.totalAllTimeClicks.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-neutral-600 whitespace-nowrap">
                      {lnk.lastClickedAt ? formatDateTimeIst(lnk.lastClickedAt) : "Never"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
