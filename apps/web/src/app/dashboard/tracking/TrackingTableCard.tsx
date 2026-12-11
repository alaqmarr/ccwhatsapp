"use client";

import React, { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Copy, Edit3, ExternalLink, Search, Trash2, Truck, X } from "lucide-react";
import {
  ClassicConceptsMark,
  ClassicEdgeMark,
  ElementErrorState,
  TableRowsSkeleton,
} from "@cc/ui";
import { useIsDesktopXl } from "@/lib/use-media-query";
import {
  ORDER_TRACKING_STAGES,
  formatMsgStatusLabel,
  formatTrackingStageLabel,
  normalizeTrackingStageKey,
  trackingStageBadgeClass,
  type OrderTrackingRow,
} from "./tracking-types";

const TRACKING_GRID_CLASS =
  "grid grid-cols-[15%_15%_16%_12%_14%_13%_5%_10%] items-start";

export const TrackingTableCard = React.memo(function TrackingTableCard({
  brandFilter,
  setBrandFilter,
  stageFilter,
  setStageFilter,
  stageCounts,
  totalCount,
  query,
  setQuery,
  error,
  loading,
  refreshing,
  filteredRows,
  trackingOrigin,
  onRetry,
  onCopyLink,
  onEdit,
  onDelete,
}: {
  brandFilter: "ALL" | "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53";
  setBrandFilter: (v: "ALL" | "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53") => void;
  stageFilter: string;
  setStageFilter: (v: string) => void;
  stageCounts: Record<string, number>;
  totalCount: number;
  query: string;
  setQuery: (v: string) => void;
  error: string;
  loading: boolean;
  refreshing: boolean;
  filteredRows: OrderTrackingRow[];
  trackingOrigin: string;
  onRetry: () => void;
  onCopyLink: (publicLink: string) => void;
  onEdit: (row: OrderTrackingRow) => void;
  onDelete: (row: OrderTrackingRow) => void;
}) {
  const isDesktopXl = useIsDesktopXl();
  const scrollParentRef = useRef<HTMLDivElement | null>(null);

  const rowVirtualizer = useVirtualizer({
    count: filteredRows.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => (isDesktopXl ? 88 : 162),
    overscan: 8,
    getItemKey: (idx) => filteredRows[idx]?.id ?? idx,
  });

  return (
    <div className="rounded-2xl border border-neutral-200/85 bg-white cc-bubble-surface overflow-hidden">
      <div className="p-4 border-b border-neutral-200 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="cc-segmented flex-wrap">
            {(
              [
                { key: "ALL", label: "All Brands" },
                { key: "CLASSIC_CONCEPTS", label: "Classic Concepts" },
                { key: "CLASSIC_EDGE_53", label: "Classic Edge 53" },
              ] as const
            ).map((tb) => (
              <button
                key={tb.key}
                type="button"
                onClick={() => setBrandFilter(tb.key)}
                className={`cc-segmented-item inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] sm:min-h-0 text-xs font-semibold cursor-pointer ${
                  brandFilter === tb.key
                    ? "bg-white text-neutral-900 shadow-2xs"
                    : "text-neutral-600 hover:text-neutral-900"
                }`}
              >
                {tb.key === "CLASSIC_CONCEPTS" && (
                  <ClassicConceptsMark size={13} />
                )}
                {tb.key === "CLASSIC_EDGE_53" && <ClassicEdgeMark size={13} />}
                <span>{tb.label}</span>
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-80">
            <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search order tracking links"
              placeholder="Search order number, customer, phone, item, or AWB..."
              className="w-full rounded-xl border border-neutral-300 pl-8 pr-10 py-2 sm:py-1.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus-visible:border-[#008069]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search"
                className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] sm:min-w-7 sm:min-h-7 inline-flex items-center justify-center rounded-lg text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 6-Stage Order Filter Buttons */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setStageFilter("ALL")}
            className={`cc-press cc-btn cc-btn-sm min-h-[44px] sm:min-h-8 tabular-nums cursor-pointer ${
              stageFilter === "ALL"
                ? "bg-neutral-900 hover:bg-neutral-800 text-white"
                : "cc-btn-secondary text-neutral-700"
            }`}
          >
            <span>All ({totalCount})</span>
          </button>
          {ORDER_TRACKING_STAGES.map((st) => (
            <button
              key={st.key}
              type="button"
              onClick={() => setStageFilter(st.key)}
              title={st.hint}
              className={`cc-press cc-btn cc-btn-sm min-h-[44px] sm:min-h-8 tabular-nums cursor-pointer ${
                stageFilter === st.key
                  ? "bg-[#008069] hover:bg-[#006b57] text-white"
                  : "cc-btn-secondary text-neutral-700"
              }`}
            >
              <span>
                {st.label} ({stageCounts[st.key] ?? 0})
              </span>
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="p-6">
          <ElementErrorState
            title="Could not load tracking links"
            message={error}
            onRetry={onRetry}
            retrying={refreshing}
          />
        </div>
      ) : loading ? (
        <div className="p-4">
          <TableRowsSkeleton rows={5} cols={8} />
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="p-10 text-center space-y-2">
          <Truck className="w-8 h-8 text-neutral-400 mx-auto" />
          <p className="text-sm font-semibold text-neutral-800">
            No order tracking links found
          </p>
          <p className="text-xs text-neutral-600 max-w-md mx-auto">
            Synced orders or tracking entries added above automatically get a
            live customer{" "}
            <code className="font-mono">
              {trackingOrigin}/&#123;orderno&#125;
            </code>{" "}
            link here.
          </p>
        </div>
      ) : !isDesktopXl ? (
        <div
          ref={scrollParentRef}
          className="max-h-[70vh] overflow-y-auto scroll-contain"
        >
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const row = filteredRows[vRow.index];
              if (!row) return null;
              const displayOrderNo = row.orderno || row.orderId;
              const publicLink = `${trackingOrigin}/${encodeURIComponent(
                displayOrderNo
              )}`;
              const stageKey = normalizeTrackingStageKey(
                row.orderstatus || row.shipmentStatus
              );
              const stageLabel = formatTrackingStageLabel(stageKey);
              const phone = row.custmobile || row.customerPhone || "";
              return (
                <div
                  key={vRow.key}
                  data-index={vRow.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                >
                  <div className="p-3.5 space-y-2 text-xs border-b border-neutral-100">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-mono font-bold text-neutral-900 min-w-0">
                        {row.brand === "CLASSIC_EDGE_53" ? (
                          <ClassicEdgeMark size={13} />
                        ) : (
                          <ClassicConceptsMark size={13} />
                        )}
                        <span className="truncate">{displayOrderNo}</span>
                      </div>
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full border font-semibold text-[11px] shrink-0 ${trackingStageBadgeClass(
                          stageKey
                        )}`}
                      >
                        {stageLabel}
                      </span>
                    </div>
                    <div className="text-neutral-900 font-semibold">
                      {row.custname || row.customerName || "Direct Order"}
                      {phone && (
                        <a
                          href={`tel:${phone}`}
                          className="ml-2 font-mono font-normal text-[#008069] hover:underline"
                        >
                          {phone}
                        </a>
                      )}
                    </div>
                    <div className="text-neutral-600 truncate">
                      {row.itemname || row.itemsSummary || "Acrylic Order"} • Qty{" "}
                      {row.qty || "1"} • ₹{row.ordamt || "0"}
                    </div>
                    {(row.courierName || row.awbNo || row.awbNumber) && (
                      <div className="text-[11px] text-neutral-500">
                        {row.courierName || row.providerName}
                        {row.awbNo || row.awbNumber
                          ? ` • AWB ${row.awbNo || row.awbNumber}`
                          : ""}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => onCopyLink(publicLink)}
                        className="cc-press cc-btn cc-btn-sm min-h-[44px] sm:min-h-8 bg-[#e8f5f0] hover:bg-[#d8efe6] text-[#008069] border border-emerald-200 cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                        <span>Copy Link</span>
                      </button>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onEdit(row)}
                          className="cc-press cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(row)}
                          className="cc-press min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg border border-red-200 bg-red-50 text-red-600 hover:bg-red-100 cursor-pointer"
                          aria-label={`Delete tracking record for ${displayOrderNo}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div
          ref={scrollParentRef}
          className="overflow-auto max-h-[68vh] min-h-[300px]"
        >
          <div className="min-w-[940px]">
            <div
              className={`${TRACKING_GRID_CLASS} sticky top-0 z-10 bg-neutral-50 border-b border-neutral-200 text-neutral-600 text-xs font-semibold`}
            >
              <div className="px-3.5 py-3">Order No &amp; Link</div>
              <div className="px-3.5 py-3">Customer</div>
              <div className="px-3.5 py-3">Item &amp; Qty</div>
              <div className="px-3.5 py-3">Amounts (₹)</div>
              <div className="px-3.5 py-3">Order &amp; Msg Status</div>
              <div className="px-3.5 py-3">Courier &amp; AWB</div>
              <div className="px-3.5 py-3 text-right">Clicks</div>
              <div className="px-3.5 py-3 text-right">Actions</div>
            </div>

            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const row = filteredRows[vRow.index];
                if (!row) return null;
                const displayOrderNo = row.orderno || row.orderId;
                const publicLink = `${trackingOrigin}/${encodeURIComponent(
                  displayOrderNo
                )}`;
                const stageKey = normalizeTrackingStageKey(
                  row.orderstatus || row.shipmentStatus
                );
                const stageLabel = formatTrackingStageLabel(stageKey);
                return (
                  <div
                    key={vRow.key}
                    data-index={vRow.index}
                    ref={rowVirtualizer.measureElement}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${vRow.start}px)`,
                    }}
                  >
                    <div
                      className={`${TRACKING_GRID_CLASS} text-xs border-b border-neutral-100 hover:bg-neutral-50/75 transition-colors`}
                    >
                      <div className="px-3.5 py-3 min-w-0">
                        <div className="flex items-center gap-1.5 font-mono font-bold text-neutral-900">
                          {row.brand === "CLASSIC_EDGE_53" ? (
                            <ClassicEdgeMark size={13} />
                          ) : (
                            <ClassicConceptsMark size={13} />
                          )}
                          <span className="truncate">{displayOrderNo}</span>
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="font-mono text-[11px] text-[#008069] truncate max-w-[180px]">
                            {publicLink}
                          </span>
                        </div>
                        {row.externalOrderId !== null &&
                          row.externalOrderId !== undefined && (
                            <div className="text-[11px] font-mono text-neutral-500">
                              ID #{row.externalOrderId}
                            </div>
                          )}
                      </div>
                      <div className="px-3.5 py-3 min-w-0">
                        <div className="font-semibold text-neutral-900 truncate">
                          {row.custname || row.customerName || "Direct Order"}
                        </div>
                        {(row.custmobile || row.customerPhone) && (
                          <div className="font-mono text-[11px] text-neutral-500 truncate">
                            {row.custmobile || row.customerPhone}
                          </div>
                        )}
                        {row.salesperson && (
                          <div className="text-[11px] text-neutral-500 truncate">
                            By {row.salesperson}
                          </div>
                        )}
                      </div>
                      <div className="px-3.5 py-3 min-w-0">
                        <div
                          className="text-neutral-900 font-medium truncate"
                          title={row.itemname || row.itemsSummary}
                        >
                          {row.itemname || row.itemsSummary || "Acrylic Order"}
                        </div>
                        <div className="text-[11px] text-neutral-500 tabular-nums">
                          Qty: {row.qty || "1"}
                        </div>
                      </div>
                      <div className="px-3.5 py-3 font-mono text-[11.5px] tabular-nums min-w-0">
                        <div className="font-semibold text-neutral-900">
                          ₹{row.ordamt || "0"}
                        </div>
                        <div className="text-[11px] text-neutral-500 truncate">
                          Paid ₹{row.paidamt || "0"} | Due ₹{row.dueamt || "0"}
                        </div>
                      </div>
                      <div className="px-3.5 py-3 space-y-1 min-w-0">
                        <div>
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-full border font-semibold text-[11px] ${trackingStageBadgeClass(
                              stageKey
                            )}`}
                          >
                            {stageLabel}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-500">
                          <span>
                            Message:{" "}
                            {formatMsgStatusLabel(row.msgstatus || "pending")}
                          </span>
                          {row.dispatchdate && (
                            <span className="font-mono">
                              • {row.dispatchdate}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="px-3.5 py-3 min-w-0">
                        <div className="font-semibold text-neutral-900 truncate">
                          {row.courierName || row.providerName}
                        </div>
                        {(row.awbNo || row.awbNumber) && (
                          <div className="font-mono text-[11px] text-neutral-600 truncate">
                            AWB: {row.awbNo || row.awbNumber}
                          </div>
                        )}
                        {row.providerTrackingUrl && (
                          <a
                            href={row.providerTrackingUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-blue-700 hover:underline mt-0.5"
                          >
                            <span>Courier URL</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        )}
                      </div>
                      <div className="px-3.5 py-3 text-right font-mono font-semibold text-neutral-800 tabular-nums">
                        {row.lookupsCount}
                      </div>
                      <div className="px-3.5 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => onCopyLink(publicLink)}
                            title="Copy tracking link"
                            aria-label={`Copy tracking link for ${displayOrderNo}`}
                            className="cc-press min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg hover:bg-neutral-100 text-neutral-600 hover:text-neutral-900 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <a
                            href={`/tracking/${encodeURIComponent(displayOrderNo)}`}
                            target="_blank"
                            rel="noreferrer"
                            title="Open dynamic tracking page"
                            aria-label={`Open dynamic tracking page for ${displayOrderNo}`}
                            className="cc-press min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg hover:bg-neutral-100 text-[#008069]"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => onEdit(row)}
                            title="Edit order tracking"
                            aria-label={`Edit tracking for ${displayOrderNo}`}
                            className="cc-press min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg hover:bg-neutral-100 text-neutral-600 hover:text-neutral-900 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDelete(row)}
                            title="Delete tracking record"
                            aria-label={`Delete tracking record for ${displayOrderNo}`}
                            className="cc-press min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg hover:bg-red-50 text-neutral-500 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
