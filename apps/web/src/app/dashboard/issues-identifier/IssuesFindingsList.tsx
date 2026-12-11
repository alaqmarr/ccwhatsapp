"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Info,
  Link2,
  Loader2,
  Search,
  Wrench,
  X,
} from "lucide-react";
import {
  categoryLabel,
  severityBadgeStyle,
  siteBadgeStyle,
  type EcosystemDetectedIssue,
} from "./issues-types";
import type { IssuesAutoFixType } from "./IssuesSystemHealthPanel";

const FINDINGS_PAGE_SIZE = 40;

export const IssuesFindingsList = React.memo(function IssuesFindingsList({
  severityFilter,
  setSeverityFilter,
  categoryFilter,
  setCategoryFilter,
  siteFilter,
  setSiteFilter,
  searchQuery,
  setSearchQuery,
  loading,
  filteredIssues,
  fixing,
  onAutoFix,
}: {
  severityFilter: string;
  setSeverityFilter: (v: string) => void;
  categoryFilter: string;
  setCategoryFilter: (v: string) => void;
  siteFilter: string;
  setSiteFilter: (v: string) => void;
  searchQuery: string;
  setSearchQuery: (v: string) => void;
  loading: boolean;
  filteredIssues: EcosystemDetectedIssue[];
  fixing: string | null;
  onAutoFix: (fixType: IssuesAutoFixType) => void;
}) {
  const [visibleCount, setVisibleCount] = useState(FINDINGS_PAGE_SIZE);

  useEffect(() => {
    setVisibleCount(FINDINGS_PAGE_SIZE);
  }, [severityFilter, categoryFilter, siteFilter, searchQuery]);

  const visibleIssues = useMemo(
    () => filteredIssues.slice(0, visibleCount),
    [filteredIssues, visibleCount]
  );
  const remainingCount = Math.max(0, filteredIssues.length - visibleIssues.length);

  return (
    <div className="bg-white border border-neutral-200 rounded-xl shadow-2xs overflow-hidden">
      <div className="p-4 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-3 bg-neutral-50/60">
        <div className="flex flex-wrap items-center gap-2">
          {(["ALL", "CRITICAL", "WARNING", "INFO"] as const).map((sev) => (
            <button
              key={sev}
              type="button"
              aria-pressed={severityFilter === sev}
              onClick={() => setSeverityFilter(sev)}
              className={`min-h-11 sm:min-h-8 px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                severityFilter === sev
                  ? "bg-neutral-900 text-white border-neutral-900"
                  : "bg-white text-neutral-600 border-neutral-200 hover:bg-neutral-100"
              }`}
            >
              {sev === "ALL" ? "All Severities" : sev}
            </button>
          ))}

          <select
            aria-label="Filter findings by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="min-h-11 sm:min-h-8 px-2.5 py-1 rounded-lg border border-neutral-200 bg-white text-xs font-semibold text-neutral-700 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          >
            <option value="ALL">All Categories</option>
            <option value="SHORTLINKS_AND_CROSS_SITE">
              Links &amp; Cross-Site
            </option>
            <option value="PRODUCT_MEDIA_AND_R2">Media &amp; R2 Storage</option>
            <option value="PRICING_AND_SPECS">Pricing, SKUs &amp; Specs</option>
            <option value="AI_LOGS_AND_BRIDGES">AI Logs &amp; Bridges</option>
            <option value="TEMPLATES_AND_CONTENT">
              Templates &amp; Content
            </option>
          </select>

          <select
            aria-label="Filter findings by site"
            value={siteFilter}
            onChange={(e) => setSiteFilter(e.target.value)}
            className="min-h-11 sm:min-h-8 px-2.5 py-1 rounded-lg border border-neutral-200 bg-white text-xs font-semibold text-neutral-700 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          >
            <option value="ALL">All Sites</option>
            <option value="CLASSIC_CONCEPTS">classicconcepts.in</option>
            <option value="CLASSIC_EDGE_53">classicedge.in</option>
            <option value="SHORTLINK_ROUTER">ccapl.cc Shortlinks</option>
            <option value="WHATSAPP_HUB">chat.ccapl.cc Hub</option>
          </select>
        </div>

        <div className="relative min-w-0 w-full sm:min-w-[240px] sm:flex-1 sm:max-w-sm">
          <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            aria-label="Filter findings by SKU, product name, slug, or URL"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by SKU, product name, slug, or URL..."
            className="w-full pl-8 pr-12 sm:pr-8 py-1.5 min-h-11 sm:min-h-8 rounded-lg border border-neutral-200 bg-white text-xs text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear findings filter"
              className="absolute right-0.5 sm:right-1.5 top-1/2 -translate-y-1/2 min-h-11 min-w-11 sm:min-h-6 sm:min-w-6 flex items-center justify-center rounded text-neutral-500 hover:text-neutral-800 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="p-12 text-center text-xs text-neutral-500 flex flex-col items-center gap-2">
          <Loader2 className="w-6 h-6 animate-spin text-[#008069]" />
          <span>
            Scanning Classic Concepts, Classic Edge 53, ccapl.cc shortlinks, and
            R2 media...
          </span>
        </div>
      ) : filteredIssues.length === 0 ? (
        <div className="p-12 text-center space-y-2">
          <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
          <div className="text-sm font-bold text-neutral-800">
            No matching issues or discrepancies found
          </div>
          <p className="text-xs text-neutral-500">
            All filtered checks passed across the ecosystem.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-neutral-100">
          {visibleIssues.map((iss) => (
            <div
              key={iss.id}
              className="p-4 hover:bg-neutral-50/80 transition-colors flex flex-col lg:flex-row lg:items-start justify-between gap-3"
            >
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-extrabold uppercase border ${severityBadgeStyle(
                      iss.severity
                    )}`}
                  >
                    {iss.severity}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-bold border ${siteBadgeStyle(
                      iss.site
                    )}`}
                  >
                    {iss.site}
                  </span>
                  <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-neutral-100 text-neutral-700">
                    {categoryLabel(iss.category)}
                  </span>
                  {iss.skuOrCode && (
                    <span className="font-mono text-[11px] font-bold text-neutral-700 bg-neutral-100 px-1.5 py-0.5 rounded">
                      {iss.skuOrCode}
                    </span>
                  )}
                </div>

                <div className="text-sm font-bold text-neutral-900">
                  {iss.title}
                </div>
                <p className="text-xs text-neutral-600 leading-relaxed break-words">
                  {iss.detail}
                </p>
                <div className="text-[11px] text-[#008069] font-medium flex items-center gap-1">
                  <Info className="w-3.5 h-3.5 shrink-0" />
                  <span>Recommended Fix: {iss.suggestion}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                {iss.sourceUrl && (
                  <a
                    href={iss.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>Open Page</span>
                  </a>
                )}
                {iss.adminEditUrl && (
                  <a
                    href={iss.adminEditUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cc-btn cc-btn-sm min-h-11 sm:min-h-8 bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>Edit in Admin</span>
                  </a>
                )}
                {iss.targetUrl && (
                  <a
                    href={iss.targetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cc-btn cc-btn-sm min-h-11 sm:min-h-8 bg-neutral-100 hover:bg-neutral-200 text-neutral-700 font-mono"
                  >
                    <Link2 className="w-3 h-3" />
                    <span>Target Link</span>
                  </a>
                )}
                {iss.autoFixAction && (
                  <button
                    type="button"
                    disabled={Boolean(fixing)}
                    onClick={() => onAutoFix(iss.autoFixAction!)}
                    className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 cursor-pointer"
                  >
                    <Wrench className="w-3 h-3" />
                    <span>Auto-Fix</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {remainingCount > 0 && !loading && (
        <div className="px-4 py-3 border-t border-neutral-200 bg-neutral-50 flex items-center justify-between gap-3 text-xs text-neutral-600">
          <span>
            Showing {visibleIssues.length} of {filteredIssues.length} findings
          </span>
          <button
            type="button"
            onClick={() => setVisibleCount((c) => c + FINDINGS_PAGE_SIZE)}
            className="min-h-11 sm:min-h-8 px-3 py-1.5 rounded-md border border-neutral-300 bg-white hover:bg-neutral-100 font-medium text-neutral-800 cursor-pointer"
          >
            Load {Math.min(FINDINGS_PAGE_SIZE, remainingCount)} More ({remainingCount} remaining)
          </button>
        </div>
      )}
    </div>
  );
});
