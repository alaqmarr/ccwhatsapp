"use client";

import React from "react";
import { Search, X } from "lucide-react";

export const AiLogsFiltersBar = React.memo(function AiLogsFiltersBar({
  viewMode,
  setViewMode,
  entriesCount,
  searchQuery,
  setSearchQuery,
  websiteFilter,
  setWebsiteFilter,
  outcomeFilter,
  setOutcomeFilter,
  cacheFilter,
  setCacheFilter,
}: {
  viewMode: "structured" | "raw";
  setViewMode: (v: "structured" | "raw") => void;
  entriesCount: number;
  searchQuery: string;
  setSearchQuery: (v: string) => void;
  websiteFilter: string;
  setWebsiteFilter: (v: string) => void;
  outcomeFilter: string;
  setOutcomeFilter: (v: string) => void;
  cacheFilter: string;
  setCacheFilter: (v: string) => void;
}) {
  return (
    <div className="bg-white rounded-xl border border-neutral-200 p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Log view mode"
          className="inline-flex rounded-lg bg-neutral-100 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "structured"}
            onClick={() => setViewMode("structured")}
            className={`min-h-11 sm:min-h-8 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
              viewMode === "structured"
                ? "bg-white text-neutral-900 shadow-2xs"
                : "text-neutral-600 hover:text-neutral-900"
            }`}
          >
            Structured Flight Explorer ({entriesCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "raw"}
            onClick={() => setViewMode("raw")}
            className={`min-h-11 sm:min-h-8 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
              viewMode === "raw"
                ? "bg-white text-neutral-900 shadow-2xs"
                : "text-neutral-600 hover:text-neutral-900"
            }`}
          >
            Raw ai.logs File Viewer
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 flex-1 justify-end w-full">
          <div className="relative min-w-0 w-full sm:min-w-[220px] sm:flex-1">
            <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="Search AI logs"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search question, product, SKU, step, response..."
              className="w-full pl-8 pr-12 sm:pr-8 py-1.5 min-h-11 sm:min-h-8 text-xs rounded-lg border border-neutral-200 text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear log search"
                className="absolute right-0.5 sm:right-1.5 top-1/2 -translate-y-1/2 min-h-11 min-w-11 sm:min-h-6 sm:min-w-6 flex items-center justify-center rounded text-neutral-500 hover:text-neutral-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <select
            aria-label="Filter by website"
            value={websiteFilter}
            onChange={(e) => setWebsiteFilter(e.target.value)}
            className="px-2.5 py-1.5 min-h-11 sm:min-h-8 text-xs rounded-lg border border-neutral-200 bg-white font-medium text-neutral-700 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          >
            <option value="ALL">All Websites</option>
            <option value="WHATSAPP_HUB">WhatsApp Hub (ACRIO)</option>
            <option value="CLASSIC_CONCEPTS">Classic Concepts (.in)</option>
            <option value="CLASSIC_EDGE_53">Classic Edge 53 (.com)</option>
          </select>

          <select
            aria-label="Filter by outcome"
            value={outcomeFilter}
            onChange={(e) => setOutcomeFilter(e.target.value)}
            className="px-2.5 py-1.5 min-h-11 sm:min-h-8 text-xs rounded-lg border border-neutral-200 bg-white font-medium text-neutral-700 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          >
            <option value="ALL">All Outcomes</option>
            <option value="LIVE_AI">Live Claude Haiku 5.5</option>
            <option value="RESPONSE_CACHE">Response Cache Hit</option>
            <option value="LOCAL_FALLBACK">Local Catalog / Fallback</option>
            <option value="HUMAN_HANDOFF">Human Handoff</option>
            <option value="ORDER_LOOKUP">Live Order Lookup</option>
            <option value="ERROR">Errors</option>
          </select>

          <select
            aria-label="Filter by cache state"
            value={cacheFilter}
            onChange={(e) => setCacheFilter(e.target.value)}
            className="px-2.5 py-1.5 min-h-11 sm:min-h-8 text-xs rounded-lg border border-neutral-200 bg-white font-medium text-neutral-700 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          >
            <option value="ALL">All Cache States</option>
            <option value="HIT">Cache HIT</option>
            <option value="MISS">Cache MISS</option>
          </select>
        </div>
      </div>
    </div>
  );
});
