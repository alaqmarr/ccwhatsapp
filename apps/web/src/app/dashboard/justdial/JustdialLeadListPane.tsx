"use client";

import React, { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Building2, MapPin, PhoneIncoming } from "lucide-react";
import type { JustdialLeadRecord, JustdialLeadStatus } from "@cc/database";
import { formatDateTimeIst } from "@cc/ui";

export function getJustdialStatusBadgeClass(status: JustdialLeadStatus): string {
  switch (status) {
    case "New":
      return "bg-amber-100 text-amber-900 border border-amber-200";
    case "Contacted":
      return "bg-sky-100 text-sky-900 border border-sky-200";
    case "Quoted":
      return "bg-teal-100 text-teal-900 border border-teal-200";
    case "Converted":
      return "bg-emerald-100 text-emerald-900 border border-emerald-200";
    case "Closed":
      return "bg-neutral-200 text-neutral-700 border border-neutral-300";
  }
}

export interface JustdialLeadListPaneProps {
  leads: JustdialLeadRecord[];
  selectedLeadId: string | null;
  todayCount: number;
  mobileShowDetail: boolean;
  isDev: boolean;
  onSelectLead: (leadId: string) => void;
}

const JustdialLeadRow = React.memo(function JustdialLeadRow({
  lead,
  isSelected,
  onSelectLead,
}: {
  lead: JustdialLeadRecord;
  isSelected: boolean;
  onSelectLead: (leadId: string) => void;
}) {
  const displayName =
    [lead.prefix, lead.name].filter(Boolean).join(" ").trim() ||
    lead.company ||
    lead.mobile ||
    lead.leadid;
  const isDnd = lead.dncmobile === 1 || lead.dncphone === 1;

  return (
    <button
      type="button"
      aria-current={isSelected ? "true" : undefined}
      onClick={() => onSelectLead(lead.id)}
      className={`w-full text-left p-4 transition-colors block cursor-pointer border-b border-neutral-100 ${
        isSelected
          ? "bg-emerald-50/70 border-l-4 border-l-[#008069]"
          : "hover:bg-neutral-50"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
        <span className="text-sm font-bold text-neutral-900 truncate">
          {displayName}
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          {isDnd && (
            <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200 text-[11px] font-bold">
              DND
            </span>
          )}
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${getJustdialStatusBadgeClass(
              lead.status
            )}`}
          >
            {lead.status}
          </span>
        </div>
      </div>

      {lead.category && (
        <div className="text-xs font-semibold text-[#008069] truncate">
          {lead.category}
        </div>
      )}

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-neutral-600">
        {(lead.mobile || lead.phone) && (
          <span className="font-mono">{lead.mobile || lead.phone}</span>
        )}
        {lead.company && (
          <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
            <Building2 className="w-3 h-3 shrink-0 text-neutral-500" />
            <span className="truncate">{lead.company}</span>
          </span>
        )}
        {(lead.area || lead.city) && (
          <span className="inline-flex items-center gap-1 truncate">
            <MapPin className="w-3 h-3 shrink-0 text-neutral-500" />
            <span>{[lead.area, lead.city].filter(Boolean).join(", ")}</span>
          </span>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500">
        <span className="font-mono">{lead.leadid}</span>
        <div className="flex items-center gap-2">
          {(lead.assignedStaffName || lead.claimedByName) && (
            <span className="px-2 py-0.5 rounded-full bg-neutral-100 text-neutral-700 font-medium">
              {lead.assignedStaffName || lead.claimedByName}
            </span>
          )}
          <span>{formatDateTimeIst(lead.receivedAt)}</span>
        </div>
      </div>
    </button>
  );
});

export const JustdialLeadListPane = React.memo(function JustdialLeadListPane({
  leads,
  selectedLeadId,
  todayCount,
  mobileShowDetail,
  isDev,
  onSelectLead,
}: JustdialLeadListPaneProps) {
  const scrollParentRef = useRef<HTMLDivElement | null>(null);

  const rowVirtualizer = useVirtualizer({
    count: leads.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 116,
    overscan: 6,
  });

  return (
    <div
      className={`${
        mobileShowDetail ? "hidden lg:block" : "block"
      } lg:col-span-5 bg-white rounded-2xl border border-neutral-200 cc-bubble-surface overflow-hidden`}
    >
      <div className="px-4 py-3 border-b border-neutral-200 bg-neutral-50/80 flex items-center justify-between">
        <span className="text-xs font-bold text-neutral-700">
          Showing {leads.length} Justdial Lead{leads.length === 1 ? "" : "s"}
        </span>
        <span className="text-[11px] font-medium text-neutral-600">
          Today: {todayCount}
        </span>
      </div>

      {leads.length === 0 ? (
        <div className="p-10 text-center text-neutral-600 space-y-2">
          <PhoneIncoming className="w-8 h-8 mx-auto text-neutral-500" />
          <div className="text-sm font-semibold text-neutral-800">
            No matching Justdial leads
          </div>
          {isDev ? (
            <p className="text-xs text-neutral-600">
              New caller enquiries sent by Justdial to{" "}
              <code className="font-mono">api.ccapl.cc/v1/justdial/leads</code>{" "}
              will appear here immediately.
            </p>
          ) : (
            <p className="text-xs text-neutral-600">
              New caller enquiries from Justdial will appear here immediately.
            </p>
          )}
        </div>
      ) : (
        <div
          ref={scrollParentRef}
          className="max-h-[72dvh] overflow-y-auto scroll-contain"
        >
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const lead = leads[virtualRow.index];
              if (!lead) return null;
              return (
                <div
                  key={lead.id}
                  data-index={virtualRow.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <JustdialLeadRow
                    lead={lead}
                    isSelected={selectedLeadId === lead.id}
                    onSelectLead={onSelectLead}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});
