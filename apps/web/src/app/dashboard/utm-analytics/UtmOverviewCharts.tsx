"use client";

import React, { useMemo } from "react";
import type { UtmAnalyticsPayload } from "@/lib/loaders/utm-analytics/types";

export const UtmOverviewCharts = React.memo(function UtmOverviewCharts({
  data,
  onSelectChannel,
}: {
  data: UtmAnalyticsPayload;
  onSelectChannel: (channel: string) => void;
}) {
  const maxDailyTotal = useMemo(() => {
    if (data.dailySeries.length === 0) return 1;
    return Math.max(
      1,
      ...data.dailySeries.map((d) => d.ccEvents + d.ce53Events + d.otherEvents)
    );
  }, [data.dailySeries]);

  const maxHourly = useMemo(() => {
    if (data.hourlyIst.length === 0) return 1;
    return Math.max(1, ...data.hourlyIst.map((h) => h.events));
  }, [data.hourlyIst]);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <section className="xl:col-span-7 bg-white rounded-xl border border-neutral-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">
                Daily Campaign Traffic by Brand (IST)
              </h2>
              <p className="text-xs text-neutral-500">
                Combined Classic Concepts, Classic Edge 53, and shortlink events per day.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#008069]" />
                <span>Classic Concepts</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-sky-600" />
                <span>Classic Edge 53</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-neutral-400" />
                <span>Other</span>
              </span>
            </div>
          </div>

          <div className="h-52 flex items-end gap-1.5 pt-4 pb-1 border-b border-neutral-200 overflow-x-auto">
            {data.dailySeries.map((day) => {
              const total = day.ccEvents + day.ce53Events + day.otherEvents;
              const ccPct = Math.round((day.ccEvents / maxDailyTotal) * 100);
              const cePct = Math.round((day.ce53Events / maxDailyTotal) * 100);
              const othPct = Math.round((day.otherEvents / maxDailyTotal) * 100);
              return (
                <div
                  key={day.date}
                  title={`${day.label}: ${day.ccEvents} CC, ${day.ce53Events} CE53, ${day.conversions} conversions`}
                  className="flex-1 min-w-[24px] h-full flex flex-col justify-end items-center"
                >
                  {total > 0 && (
                    <span className="text-[11px] text-neutral-500 tabular-nums mb-0.5">
                      {total}
                    </span>
                  )}
                  <div className="w-full max-w-[18px] h-[145px] flex flex-col justify-end rounded-t overflow-hidden bg-neutral-100">
                    <div
                      style={{ height: `${othPct}%` }}
                      className="w-full bg-neutral-400 transition-opacity"
                    />
                    <div
                      style={{ height: `${cePct}%` }}
                      className="w-full bg-sky-600 transition-opacity"
                    />
                    <div
                      style={{ height: `${ccPct}%` }}
                      className="w-full bg-[#008069] transition-opacity"
                    />
                  </div>
                  <span className="text-[11px] text-neutral-500 mt-1.5 truncate max-w-full">
                    {day.label}
                  </span>
                </div>
              );
            })}
          </div>
        </section>

        <section className="xl:col-span-5 bg-white rounded-xl border border-neutral-200 p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">
              Channel Mix
            </h2>
            <p className="text-xs text-neutral-500">
              Click any channel to filter all UTM reports to that source group.
            </p>
          </div>

          {data.byChannel.length === 0 ? (
            <div className="py-10 text-center text-xs text-neutral-500">
              No tracked traffic recorded yet for this filter.
            </div>
          ) : (
            <div className="space-y-3">
              {data.byChannel.map((ch) => (
                <button
                  key={ch.channel}
                  type="button"
                  onClick={() => onSelectChannel(ch.channel)}
                  className="w-full text-left group cursor-pointer space-y-1"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-neutral-800 group-hover:text-[#008069] transition-colors">
                      {ch.channel}
                    </span>
                    <span className="text-neutral-600 tabular-nums">
                      {ch.events.toLocaleString("en-IN")} events ({ch.sharePct}%)
                      {ch.conversions > 0 && ` / ${ch.conversions} leads`}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-neutral-100 overflow-hidden">
                    <div
                      style={{ width: `${Math.min(100, Math.max(2, ch.sharePct))}%` }}
                      className="h-full rounded-full bg-[#008069] transition-opacity"
                    />
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="bg-white rounded-xl border border-neutral-200 p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-neutral-900">
            Peak Click & Visit Hours (India Standard Time)
          </h2>
          <p className="text-xs text-neutral-500">
            Best times of day to schedule WhatsApp broadcasts, status updates, and ads.
          </p>
        </div>

        <div className="grid grid-cols-6 sm:grid-cols-8 lg:grid-cols-12 gap-2">
          {data.hourlyIst.map((hr) => {
            const ratio = hr.events / maxHourly;
            const tone =
              hr.events === 0
                ? "bg-neutral-50 border-neutral-200 text-neutral-500"
                : ratio >= 0.65
                ? "bg-[#008069] border-[#006b57] text-white"
                : ratio >= 0.3
                ? "bg-emerald-100 border-emerald-200 text-emerald-900"
                : "bg-emerald-50 border-emerald-100 text-emerald-800";

            return (
              <div
                key={hr.hour}
                title={`${hr.label}: ${hr.events} events, ${hr.conversions} conversions`}
                className={`rounded-lg border p-2 text-center ${tone}`}
              >
                <div className="text-[11px] font-medium">{hr.label}</div>
                <div className="text-sm font-semibold tabular-nums mt-0.5">
                  {hr.events}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
});
