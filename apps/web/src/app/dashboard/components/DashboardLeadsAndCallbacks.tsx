"use client";

import React from "react";
import Link from "next/link";
import { Badge } from "@astryxdesign/core/Badge";
import { Flame, PhoneCall } from "lucide-react";
import { Panel } from "./DashboardPrimitives";
import { ago, heatStyle, type CallReq, type Lead, type LeadTabKey } from "./types";

function formatHeatLabel(heat: string): string {
  switch (heat) {
    case "HOT":
      return "Hot";
    case "WARM":
      return "Warm";
    case "NEW":
      return "New";
    default:
      return heat;
  }
}

export const DashboardLeadsAndCallbacks = React.memo(function DashboardLeadsAndCallbacks({
  callRequests,
  busyCb,
  onMarkCallbackDone,
  leads,
  leadTab,
  onChangeLeadTab,
  tabCounts,
}: {
  callRequests: CallReq[];
  busyCb: string | null;
  onMarkCallbackDone: (id: string) => void;
  leads: Lead[];
  leadTab: LeadTabKey;
  onChangeLeadTab: (tab: LeadTabKey) => void;
  tabCounts: Record<LeadTabKey, number>;
}) {
  return (
    <>
      {/* Call request leads: only expanded when pending callbacks exist */}
      {callRequests.length > 0 && (
        <Panel
          title={`Pending callback requests (${callRequests.length})`}
          icon={<PhoneCall className="w-4 h-4 text-amber-700" />}
        >
          <div className="divide-y divide-neutral-100">
            {callRequests.map((c) => (
              <div key={c.id} className="px-3.5 sm:px-4 py-2.5 flex flex-wrap items-center gap-2.5 sm:gap-3 min-w-0">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-neutral-900">
                    <span className="truncate">{c.customerName || c.customerPhone}</span>
                    {c.assignedStaffName && (
                      <Badge
                        variant="teal"
                        label={`Assigned to: ${c.assignedStaffName}`}
                      />
                    )}
                    {c.ageSeconds > 7200 && (
                      <Badge variant="error" label="Overdue" />
                    )}
                  </div>
                  <div className="text-xs text-neutral-600 mt-0.5">
                    <a href={`tel:${c.customerPhone}`} className="text-[#008069] font-medium hover:underline">
                      {c.customerPhone}
                    </a>
                    {" • "}Wants a call: <strong>{c.slot}</strong>
                  </div>
                  <div className="text-[11px] text-neutral-600 truncate">
                    About: {c.topic || "General enquiry"} • Asked {ago(c.createdAt)} • Assigned to: {c.assignedStaffName || c.ownerName}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Link
                    href={`/dashboard/inbox?chat=${encodeURIComponent(c.conversationId)}`}
                    className="cc-press cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8"
                  >
                    <span>Open chat</span>
                  </Link>
                  <button
                    type="button"
                    disabled={busyCb === c.id}
                    onClick={() => onMarkCallbackDone(c.id)}
                    className="cc-press cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 disabled:opacity-50 cursor-pointer"
                  >
                    <span>Mark called</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </Panel>
      )}

      {/* Open leads & recent chats */}
      <Panel
        title="Customer chats & open leads"
        icon={<Flame className="w-4 h-4 text-rose-600" />}
        right={
          <div
            role="tablist"
            aria-label="Filter customer chats"
            className="cc-segmented flex-nowrap sm:flex-wrap overflow-x-auto cc-no-scrollbar max-w-full text-[11px]"
          >
            {(
              [
                ["MINE", `Mine (${tabCounts.MINE})`],
                ["WAITING", `Needs reply (${tabCounts.WAITING})`],
                ["HOT", `Hot (${tabCounts.HOT})`],
                ["ALL", `Open (${tabCounts.ALL})`],
                ["RECENT", `Recent (${tabCounts.RECENT})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={leadTab === key}
                onClick={() => onChangeLeadTab(key)}
                className={`cc-segmented-item min-h-11 sm:min-h-0 inline-flex items-center px-2.5 py-1 font-semibold tabular-nums whitespace-nowrap shrink-0 cursor-pointer ${
                  leadTab === key
                    ? "bg-white text-neutral-900 shadow-2xs"
                    : "text-neutral-600 hover:text-neutral-900"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        }
      >
        {leads.length === 0 ? (
          <div className="p-4 flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-600">
            <span>No chats in this filter right now.</span>
            {tabCounts.RECENT > 0 && leadTab !== "RECENT" && (
              <button
                type="button"
                onClick={() => onChangeLeadTab("RECENT")}
                className="text-[#008069] font-semibold hover:underline cursor-pointer"
              >
                View {tabCounts.RECENT} recent customer chats →
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-neutral-100 max-h-80 overflow-y-auto">
            {leads.map((l) => (
              <Link
                key={l.id}
                href={`/dashboard/inbox?chat=${encodeURIComponent(l.id)}`}
                className="px-3.5 sm:px-4 py-2.5 flex items-start gap-2.5 sm:gap-3 hover:bg-neutral-50 min-w-0 w-full overflow-hidden"
              >
                <span
                  className={`mt-0.5 px-1.5 py-0.5 rounded text-[11px] font-bold shrink-0 ${
                    l.status === "RESOLVED" ? "bg-neutral-100 text-neutral-600" : heatStyle[l.heat]
                  }`}
                >
                  {l.status === "RESOLVED" ? "Done" : formatHeatLabel(l.heat)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                    <span className="truncate">{l.customerName}</span>
                    {l.hasCallback && <PhoneCall className="w-3.5 h-3.5 text-amber-600 shrink-0" />}
                    {l.unread > 0 && (
                      <span className="px-1.5 rounded-full bg-[#008069] text-white text-[11px] font-bold tabular-nums">
                        {l.unread}
                      </span>
                    )}
                  </span>
                  <span className="block text-[11px] text-neutral-600 truncate">
                    {l.category} • Owner: {l.isAcrio ? "ACRIO" : l.owner}
                  </span>
                  <span className="block text-xs text-neutral-600 truncate">{l.lastMessage}</span>
                </span>
                <span className="text-right shrink-0">
                  <span className="text-[11px] text-neutral-500 tabular-nums">
                    {ago(l.lastMessageAt)}
                  </span>
                </span>
              </Link>
            ))}
          </div>
        )}
      </Panel>
    </>
  );
});
