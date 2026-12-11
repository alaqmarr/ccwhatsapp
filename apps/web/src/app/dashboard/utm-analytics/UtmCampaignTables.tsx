"use client";

import React from "react";
import type { UtmAnalyticsPayload } from "@/lib/loaders/utm-analytics/types";

function BrandPill({ brand }: { brand: string }) {
  if (brand === "CLASSIC_EDGE_53") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-sky-50 text-sky-700 border border-sky-200">
        Classic Edge 53
      </span>
    );
  }
  if (brand === "CLASSIC_CONCEPTS") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
        Classic Concepts
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-neutral-100 text-neutral-700 border border-neutral-200">
      {brand === "CCAPL" ? "ccapl.cc" : "Other"}
    </span>
  );
}

export const UtmCampaignTables = React.memo(function UtmCampaignTables({
  data,
  onSelectCampaign,
  onSelectSourceMedium,
}: {
  data: UtmAnalyticsPayload;
  onSelectCampaign: (campaign: string) => void;
  onSelectSourceMedium: (source: string, medium: string) => void;
}) {
  return (
    <div className="space-y-6">
      <section className="bg-white rounded-xl border border-neutral-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">
              Campaign Performance (utm_campaign)
            </h2>
            <p className="text-xs text-neutral-500">
              Click any campaign name to filter all charts and events by that campaign.
            </p>
          </div>
          <span className="text-xs text-neutral-500 tabular-nums">
            {data.byCampaign.length} campaigns
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-600 font-medium">
                <th className="py-2.5 px-4">Campaign</th>
                <th className="py-2.5 px-4">Brand</th>
                <th className="py-2.5 px-4">Source / Medium</th>
                <th className="py-2.5 px-4 text-right">Shortlink Clicks</th>
                <th className="py-2.5 px-4 text-right">Site Visits</th>
                <th className="py-2.5 px-4 text-right">Unique Visitors</th>
                <th className="py-2.5 px-4 text-right">Conversions</th>
                <th className="py-2.5 px-4 text-right">Conv. Rate</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {data.byCampaign.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 px-4 text-center text-neutral-500">
                    No campaign records match your current filter.
                  </td>
                </tr>
              ) : (
                data.byCampaign.map((row) => (
                  <tr
                    key={`${row.campaign}-${row.source}-${row.medium}-${row.brand}`}
                    className="hover:bg-neutral-50 transition-colors"
                  >
                    <td className="py-2.5 px-4 font-medium text-neutral-900">
                      <button
                        type="button"
                        onClick={() => onSelectCampaign(row.campaign)}
                        className="text-left text-[#008069] hover:underline font-medium cursor-pointer"
                      >
                        {row.campaign}
                      </button>
                    </td>
                    <td className="py-2.5 px-4">
                      <BrandPill brand={row.brand} />
                    </td>
                    <td className="py-2.5 px-4 text-neutral-700">
                      {row.source} / {row.medium}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-medium text-neutral-900">
                      {row.shortlinkClicks.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-neutral-700">
                      {row.websiteVisits.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-neutral-700">
                      {row.uniqueVisitors.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-semibold text-emerald-700">
                      {row.conversions.toLocaleString("en-IN")}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-neutral-700">
                      {row.conversionRatePct}%
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <section className="xl:col-span-7 bg-white rounded-xl border border-neutral-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-neutral-200">
            <h2 className="text-sm font-semibold text-neutral-900">
              Source &amp; Medium Attribution (CC vs CE53)
            </h2>
            <p className="text-xs text-neutral-500">
              See which platforms drive traffic and leads to Classic Concepts vs Classic Edge 53.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-600 font-medium">
                  <th className="py-2.5 px-4">Source / Medium</th>
                  <th className="py-2.5 px-4">Channel</th>
                  <th className="py-2.5 px-4 text-right">CC</th>
                  <th className="py-2.5 px-4 text-right">CE53</th>
                  <th className="py-2.5 px-4 text-right">Visitors</th>
                  <th className="py-2.5 px-4 text-right">Leads</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {data.bySourceMedium.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 px-4 text-center text-neutral-500">
                      No source/medium data yet.
                    </td>
                  </tr>
                ) : (
                  data.bySourceMedium.map((row) => (
                    <tr
                      key={`${row.source}-${row.medium}-${row.channel}`}
                      className="hover:bg-neutral-50 transition-colors"
                    >
                      <td className="py-2.5 px-4 font-medium">
                        <button
                          type="button"
                          onClick={() => onSelectSourceMedium(row.source, row.medium)}
                          className="text-left text-[#008069] hover:underline cursor-pointer"
                        >
                          {row.source} / {row.medium}
                        </button>
                      </td>
                      <td className="py-2.5 px-4 text-neutral-600">{row.channel}</td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-emerald-700 font-medium">
                        {row.ccEvents.toLocaleString("en-IN")}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-sky-700 font-medium">
                        {row.ce53Events.toLocaleString("en-IN")}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-neutral-800">
                        {row.uniqueVisitors.toLocaleString("en-IN")}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums font-semibold text-neutral-900">
                        {row.conversions.toLocaleString("en-IN")}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="xl:col-span-5 space-y-6">
          <div className="bg-white rounded-xl border border-neutral-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-200">
              <h2 className="text-sm font-semibold text-neutral-900">
                Ad Creative &amp; Keywords (utm_content / utm_term)
              </h2>
              <p className="text-xs text-neutral-500">
                Tracks individual buttons, ad creatives, and search terms.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-600 font-medium">
                    <th className="py-2.5 px-4">Content</th>
                    <th className="py-2.5 px-4">Term</th>
                    <th className="py-2.5 px-4 text-right">Events</th>
                    <th className="py-2.5 px-4 text-right">Leads</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {data.byContentTerm.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 px-4 text-center text-neutral-500">
                        No utm_content or utm_term parameters recorded yet.
                      </td>
                    </tr>
                  ) : (
                    data.byContentTerm.slice(0, 20).map((row) => (
                      <tr
                        key={`${row.content}-${row.term}-${row.campaign}`}
                        className="hover:bg-neutral-50"
                      >
                        <td className="py-2 px-4 font-medium text-neutral-900">
                          {row.content}
                        </td>
                        <td className="py-2 px-4 text-neutral-600">{row.term}</td>
                        <td className="py-2 px-4 text-right tabular-nums">
                          {row.events.toLocaleString("en-IN")}
                        </td>
                        <td className="py-2 px-4 text-right tabular-nums font-medium text-emerald-700">
                          {row.conversions.toLocaleString("en-IN")}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-neutral-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-200">
              <h2 className="text-sm font-semibold text-neutral-900">
                Ad Click IDs Captured (gclid, fbclid, wbraid)
              </h2>
              <p className="text-xs text-neutral-500">
                Automatic capture for Google Ads and Meta Ads click parameters.
              </p>
            </div>
            <div className="p-4">
              {data.byClickId.length === 0 ? (
                <p className="text-xs text-neutral-500 text-center py-3">
                  No paid ad click IDs recorded in this period.
                </p>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {data.byClickId.map((cid) => (
                    <div
                      key={cid.clickIdType}
                      className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-xs"
                    >
                      <div className="font-semibold text-neutral-900 uppercase">
                        {cid.clickIdType}
                      </div>
                      <div className="mt-1 text-neutral-600 tabular-nums">
                        {cid.events.toLocaleString("en-IN")} clicks /{" "}
                        <span className="text-emerald-700 font-medium">
                          {cid.conversions} leads
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
});
