"use client";

import React from "react";
import type {
  UtmAnalyticsPayload,
  UtmBreakdownItem,
} from "@/lib/loaders/utm-analytics/types";

function BreakdownCard({
  title,
  subtitle,
  items,
  barColor,
}: {
  title: string;
  subtitle: string;
  items: UtmBreakdownItem[];
  barColor: string;
}) {
  return (
    <section className="bg-white rounded-xl border border-neutral-200 p-5 space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-neutral-900">{title}</h2>
        <p className="text-xs text-neutral-500">{subtitle}</p>
      </div>

      {items.length === 0 ? (
        <p className="text-xs text-neutral-500 py-6 text-center">
          No data captured yet.
        </p>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div key={item.label} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-neutral-800">{item.label}</span>
                <span className="text-neutral-600 tabular-nums">
                  {item.events.toLocaleString("en-IN")} ({item.sharePct}%)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-neutral-100 overflow-hidden">
                <div
                  style={{ width: `${Math.min(100, Math.max(2, item.sharePct))}%` }}
                  className={`h-full rounded-full ${barColor}`}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function UtmAudienceTech({ data }: { data: UtmAnalyticsPayload }) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <BreakdownCard
          title="Devices"
          subtitle="Mobile phones vs desktops and tablets"
          items={data.byDevice}
          barColor="bg-[#008069]"
        />
        <BreakdownCard
          title="Browsers & In-App Viewers"
          subtitle="Includes WhatsApp, Instagram, and Facebook in-app browsers"
          items={data.byBrowser}
          barColor="bg-sky-600"
        />
        <BreakdownCard
          title="Operating Systems"
          subtitle="Android, iOS, Windows, macOS"
          items={data.byOs}
          barColor="bg-amber-600"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white rounded-xl border border-neutral-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-neutral-200">
            <h2 className="text-sm font-semibold text-neutral-900">
              Referring Websites
            </h2>
            <p className="text-xs text-neutral-500">
              Websites, search engines, and social apps sending visitors.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-600 font-medium">
                  <th className="py-2.5 px-4">Referrer Domain</th>
                  <th className="py-2.5 px-4 text-right">Events</th>
                  <th className="py-2.5 px-4 text-right">Unique Visitors</th>
                  <th className="py-2.5 px-4 text-right">Conversions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {data.byReferrer.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-6 px-4 text-center text-neutral-500">
                      No referrer data recorded yet.
                    </td>
                  </tr>
                ) : (
                  data.byReferrer.map((ref) => (
                    <tr key={ref.domain} className="hover:bg-neutral-50">
                      <td className="py-2.5 px-4 font-medium text-neutral-900">
                        {ref.domain}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums">
                        {ref.events.toLocaleString("en-IN")}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums">
                        {ref.uniqueVisitors.toLocaleString("en-IN")}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums font-medium text-emerald-700">
                        {ref.conversions.toLocaleString("en-IN")}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="bg-white rounded-xl border border-neutral-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-neutral-200">
            <h2 className="text-sm font-semibold text-neutral-900">
              Visitor Locations
            </h2>
            <p className="text-xs text-neutral-500">
              City, state/region, and country when forwarded by CDN/proxy headers.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-600 font-medium">
                  <th className="py-2.5 px-4">City / Region</th>
                  <th className="py-2.5 px-4">Country</th>
                  <th className="py-2.5 px-4 text-right">Events</th>
                  <th className="py-2.5 px-4 text-right">Visitors</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {data.byLocation.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-6 px-4 text-center text-neutral-500">
                      No location data recorded yet.
                    </td>
                  </tr>
                ) : (
                  data.byLocation.map((loc) => (
                    <tr
                      key={`${loc.city}-${loc.region}-${loc.country}`}
                      className="hover:bg-neutral-50"
                    >
                      <td className="py-2.5 px-4 font-medium text-neutral-900">
                        {loc.city}
                        {loc.region ? `, ${loc.region}` : ""}
                      </td>
                      <td className="py-2.5 px-4 text-neutral-600">{loc.country}</td>
                      <td className="py-2.5 px-4 text-right tabular-nums">
                        {loc.events.toLocaleString("en-IN")}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums">
                        {loc.uniqueVisitors.toLocaleString("en-IN")}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
