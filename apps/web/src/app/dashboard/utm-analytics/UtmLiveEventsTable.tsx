"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { formatDateTimeIst } from "@cc/ui";
import type { UtmEventItem } from "@/lib/loaders/utm-analytics/types";

const EVENT_LABELS: Record<string, string> = {
  SHORTLINK_CLICK: "Shortlink Click",
  PAGE_VIEW: "Page View",
  PRODUCT_VIEW: "Product View",
  WHATSAPP_CLICK: "WhatsApp Click",
  CALL_CLICK: "Call Click",
  ENQUIRY_SUBMIT: "Enquiry Submit",
  QUOTE_CLICK: "Quote Click",
  CUSTOM: "Custom Event",
};

export function UtmLiveEventsTable({ events }: { events: UtmEventItem[] }) {
  const [expandedId, setExpandedId] = useState<string>("");

  return (
    <section className="bg-white rounded-xl border border-neutral-200 overflow-hidden">
      <div className="px-5 py-4 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-neutral-900">
            Live UTM &amp; Link Event Stream
          </h2>
          <p className="text-xs text-neutral-500">
            Latest 150 matching visits and clicks across Classic Concepts, Classic Edge 53, and ccapl.cc. Click a row for full URL and click IDs.
          </p>
        </div>
        <span className="text-xs text-neutral-500 tabular-nums">
          {events.length} events shown
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-600 font-medium">
              <th className="py-2.5 px-3 w-8" />
              <th className="py-2.5 px-3">Time (IST)</th>
              <th className="py-2.5 px-3">Brand</th>
              <th className="py-2.5 px-3">Event</th>
              <th className="py-2.5 px-3">UTM Source / Medium / Campaign</th>
              <th className="py-2.5 px-3">Page / Shortlink</th>
              <th className="py-2.5 px-3">Device &amp; Browser</th>
              <th className="py-2.5 px-3">Location / Referrer</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {events.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-10 px-4 text-center text-neutral-500">
                  No matching UTM events found yet.
                </td>
              </tr>
            ) : (
              events.map((ev) => {
                const isOpen = expandedId === ev.id;
                const extraEntries = Object.entries(ev.extraParams || {});
                return (
                  <React.Fragment key={ev.id}>
                    <tr
                      onClick={() => setExpandedId(isOpen ? "" : ev.id)}
                      className="hover:bg-neutral-50 cursor-pointer transition-colors"
                    >
                      <td className="py-2.5 px-3 text-neutral-500">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          aria-label={isOpen ? "Collapse event details" : "Expand event details"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedId(isOpen ? "" : ev.id);
                          }}
                          className="min-h-11 min-w-11 sm:min-h-7 sm:min-w-7 inline-flex items-center justify-center rounded hover:bg-neutral-100 text-neutral-500 cursor-pointer"
                        >
                          {isOpen ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </button>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-neutral-700 tabular-nums">
                        {formatDateTimeIst(ev.occurredAt)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {ev.brand === "CLASSIC_EDGE_53" ? (
                          <span className="px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 font-medium">
                            CE53
                          </span>
                        ) : ev.brand === "CLASSIC_CONCEPTS" ? (
                          <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                            CC
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded bg-neutral-100 text-neutral-700 border border-neutral-200 font-medium">
                            {ev.brand === "CCAPL" ? "ccapl.cc" : "Other"}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded bg-neutral-100 text-neutral-800 border border-neutral-200 font-medium">
                          {EVENT_LABELS[ev.eventType] || ev.eventType}
                        </span>
                        {ev.isBot && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[11px]">
                            Bot
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 max-w-[280px]">
                        <div className="flex flex-wrap gap-1">
                          {ev.utmSource && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                              src: {ev.utmSource}
                            </span>
                          )}
                          {ev.utmMedium && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200">
                              med: {ev.utmMedium}
                            </span>
                          )}
                          {ev.utmCampaign && (
                            <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-800 border border-neutral-200">
                              cmp: {ev.utmCampaign}
                            </span>
                          )}
                          {!ev.utmSource && !ev.utmMedium && !ev.utmCampaign && (
                            <span className="text-neutral-500">{ev.channelGroup}</span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 max-w-[240px]">
                        <div className="font-medium text-neutral-900 truncate">
                          {ev.shortCode ? `ccapl.cc/${ev.shortCode}` : ev.pathname}
                        </div>
                        {ev.productSlug && (
                          <div className="text-[11px] text-neutral-500 truncate">
                            {ev.productSlug}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-neutral-700">
                        <div>
                          {ev.deviceType} / {ev.osName}
                        </div>
                        <div className="text-[11px] text-neutral-500">
                          {ev.browserName}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 max-w-[180px] text-neutral-700">
                        <div className="truncate">
                          {ev.cityName
                            ? `${ev.cityName}${ev.countryCode ? `, ${ev.countryCode}` : ""}`
                            : ev.countryCode || "Location unknown"}
                        </div>
                        <div className="text-[11px] text-neutral-500 truncate">
                          {ev.referrerDomain || "Direct"}
                        </div>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-neutral-50/70">
                        <td colSpan={8} className="px-6 py-4 text-xs space-y-2">
                          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                            <div>
                              <span className="text-neutral-500 block">Full URL</span>
                              <span className="text-neutral-900 break-all font-mono text-[11px]">
                                {ev.fullUrl}
                              </span>
                            </div>
                            <div>
                              <span className="text-neutral-500 block">
                                Additional UTM Fields
                              </span>
                              <div className="text-neutral-800 space-y-0.5">
                                <div>Content: {ev.utmContent || "None"}</div>
                                <div>Term: {ev.utmTerm || "None"}</div>
                                <div>UTM ID: {ev.utmId || "None"}</div>
                              </div>
                            </div>
                            <div>
                              <span className="text-neutral-500 block">
                                Ad Click ID &amp; Visitor
                              </span>
                              <div className="text-neutral-800 space-y-0.5">
                                <div>
                                  Click ID:{" "}
                                  {ev.clickIdType
                                    ? `${ev.clickIdType} = ${ev.clickIdValue}`
                                    : "None"}
                                </div>
                                <div>
                                  Visitor:{" "}
                                  {ev.isBot
                                    ? ev.botName || "Bot / Preview"
                                    : ev.isUniqueVisitor
                                    ? "New Unique Visitor"
                                    : "Returning Visitor"}
                                </div>
                              </div>
                            </div>
                            <div>
                              <span className="text-neutral-500 block">
                                Extra Query Params &amp; Label
                              </span>
                              <div className="text-neutral-800 space-y-0.5">
                                <div>Label: {ev.eventLabel || ev.pageTitle || "None"}</div>
                                <div>
                                  Params:{" "}
                                  {extraEntries.length > 0
                                    ? extraEntries.map(([k, v]) => `${k}=${v}`).join(", ")
                                    : "None"}
                                </div>
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
