"use client";

import React from "react";
import { Search, X } from "lucide-react";
import { ClassicConceptsMark, ClassicEdgeMark } from "@cc/ui";
import type { EnquiriesStats } from "./enquiries-types";

export const EnquiriesKpiAndFilters = React.memo(function EnquiriesKpiAndFilters({
  stats,
  brandFilter,
  setBrandFilter,
  statusFilter,
  setStatusFilter,
  searchQuery,
  setSearchQuery,
}: {
  stats: EnquiriesStats;
  brandFilter: "ALL" | "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53";
  setBrandFilter: (v: "ALL" | "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53") => void;
  statusFilter: "ALL" | "New" | "Replied";
  setStatusFilter: (v: "ALL" | "New" | "Replied") => void;
  searchQuery: string;
  setSearchQuery: (v: string) => void;
}) {
  const cards = [
    {
      id: "ALL",
      label: "All Enquiries",
      value: stats.total,
      active: brandFilter === "ALL" && statusFilter === "ALL",
      onClick: () => {
        setBrandFilter("ALL");
        setStatusFilter("ALL");
      },
    },
    {
      id: "NEW",
      label: "New",
      value: stats.newCount,
      active: statusFilter === "New",
      onClick: () => setStatusFilter(statusFilter === "New" ? "ALL" : "New"),
    },
    {
      id: "REPLIED",
      label: "Replied",
      value: stats.repliedCount,
      active: statusFilter === "Replied",
      onClick: () =>
        setStatusFilter(statusFilter === "Replied" ? "ALL" : "Replied"),
    },
    {
      id: "CC",
      label: "Classic Concepts",
      value: stats.ccCount,
      active: brandFilter === "CLASSIC_CONCEPTS",
      onClick: () =>
        setBrandFilter(
          brandFilter === "CLASSIC_CONCEPTS" ? "ALL" : "CLASSIC_CONCEPTS"
        ),
    },
    {
      id: "CE53",
      label: "Classic Edge 53",
      value: stats.ce53Count,
      active: brandFilter === "CLASSIC_EDGE_53",
      onClick: () =>
        setBrandFilter(
          brandFilter === "CLASSIC_EDGE_53" ? "ALL" : "CLASSIC_EDGE_53"
        ),
    },
  ];

  const hasActiveFilter = brandFilter !== "ALL" || statusFilter !== "ALL";

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {cards.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={c.active}
            onClick={c.onClick}
            className={`cc-card-surface cc-press text-left p-3.5 rounded-xl cursor-pointer transition-colors ${
              c.active
                ? "bg-[#e8f5f0] text-[#008069] ring-1 ring-[#008069]"
                : "bg-white text-neutral-800 hover:bg-neutral-50/70"
            }`}
          >
            <div className="flex items-center gap-1.5 text-xs font-medium text-neutral-600 truncate">
              {c.id === "CC" && <ClassicConceptsMark size={14} />}
              {c.id === "CE53" && <ClassicEdgeMark size={14} />}
              <span className="truncate">{c.label}</span>
            </div>
            <div className="metric-value text-2xl font-bold mt-1 tabular-nums">
              {c.value}
            </div>
          </button>
        ))}
      </div>

      <div className="bg-white rounded-xl border border-neutral-200 px-3.5 py-2.5 shadow-2xs flex flex-wrap items-center justify-between gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            aria-label="Search website enquiries"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by customer name, phone, product, or message..."
            className="w-full min-h-[44px] sm:min-h-0 pl-9 pr-11 sm:pr-9 py-1.5 rounded-full bg-[#f0f2f5] text-xs sm:text-[13px] text-neutral-900 placeholder:text-neutral-500 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069] transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear enquiry search"
              className="absolute right-0.5 sm:right-2 top-1/2 -translate-y-1/2 w-11 h-11 sm:w-7 sm:h-7 flex items-center justify-center rounded-full text-neutral-500 hover:text-neutral-800 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {hasActiveFilter && (
          <button
            type="button"
            onClick={() => {
              setBrandFilter("ALL");
              setStatusFilter("ALL");
            }}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer"
          >
            <span>Reset filter</span>
          </button>
        )}
      </div>
    </div>
  );
});
