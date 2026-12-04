"use client";

import React from "react";
import { Copy, Edit3, ExternalLink, Search, Trash2, Truck } from "lucide-react";
import {
  ClassicConceptsMark,
  ClassicEdgeMark,
  ElementErrorState,
  TableRowsSkeleton,
} from "@cc/ui";
import {
  ORDER_TRACKING_STAGES,
  normalizeTrackingStageKey,
  trackingStageBadgeClass,
  type OrderTrackingRow,
} from "./tracking-types";

export function TrackingTableCard({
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
                className={`cc-segmented-item inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                  brandFilter === tb.key
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {tb.key === "CLASSIC_CONCEPTS" && <ClassicConceptsMark size={13} />}
                {tb.key === "CLASSIC_EDGE_53" && <ClassicEdgeMark size={13} />}
                <span>{tb.label}</span>
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-80">
            <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search order number, customer, phone, item, or AWB..."
              className="w-full rounded-xl border border-neutral-300 pl-8 pr-3 py-1.5 text-xs"
            />
          </div>
        </div>

        {/* 6-Stage Order Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setStageFilter("ALL")}
            className={`cc-press cc-pill cc-pill-sm text-xs font-semibold tabular-nums cursor-pointer ${
              stageFilter === "ALL"
                ? "bg-slate-900 text-white"
                : "bg-white border border-neutral-200 text-slate-700 hover:bg-neutral-50"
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
              className={`cc-press cc-pill cc-pill-sm text-xs font-semibold tabular-nums cursor-pointer ${
                stageFilter === st.key
                  ? "bg-[#008069] text-white"
                  : "bg-white border border-neutral-200 text-slate-700 hover:bg-neutral-50"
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
          <Truck className="w-8 h-8 text-neutral-300 mx-auto" />
          <p className="text-sm font-semibold text-neutral-800">
            No order tracking links found
          </p>
          <p className="text-xs text-neutral-500 max-w-md mx-auto">
            Synced orders or tracking entries added above automatically get a live customer{" "}
            <code className="font-mono">{trackingOrigin}/&#123;orderno&#125;</code> link here.
          </p>
        </div>
      ) : (
        <>
          <div className="md:hidden divide-y divide-neutral-100">
            {filteredRows.map((row) => {
              const displayOrderNo = row.orderno || row.orderId;
              const publicLink = `${trackingOrigin}/${encodeURIComponent(displayOrderNo)}`;
              const stageKey = normalizeTrackingStageKey(row.orderstatus || row.shipmentStatus);
              const phone = row.custmobile || row.customerPhone || "";
              return (
                <div key={row.id} className="p-3.5 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-mono font-bold text-slate-900 min-w-0">
                      {row.brand === "CLASSIC_EDGE_53" ? (
                        <ClassicEdgeMark size={13} />
                      ) : (
                        <ClassicConceptsMark size={13} />
                      )}
                      <span className="truncate">{displayOrderNo}</span>
                    </div>
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full border font-semibold text-[10.5px] capitalize shrink-0 ${trackingStageBadgeClass(
                        stageKey
                      )}`}
                    >
                      {stageKey}
                    </span>
                  </div>
                  <div className="text-slate-900 font-semibold">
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
                  <div className="text-slate-600 truncate">
                    {row.itemname || row.itemsSummary || "Acrylic Order"} • Qty {row.qty || "1"} • ₹{row.ordamt || "0"}
                  </div>
                  {(row.courierName || row.awbNo || row.awbNumber) && (
                    <div className="text-[11px] text-slate-500">
                      {row.courierName || row.providerName}
                      {(row.awbNo || row.awbNumber) ? ` • AWB ${row.awbNo || row.awbNumber}` : ""}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onCopyLink(publicLink)}
                      className="cc-press inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#e8f5f0] text-[#008069] text-[11px] font-semibold cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Copy Link</span>
                    </button>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onEdit(row)}
                        className="cc-press inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-neutral-200 bg-white text-[11px] font-semibold text-slate-700 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDelete(row)}
                        className="cc-press p-1.5 rounded-lg border border-red-200 bg-red-50 text-red-600 cursor-pointer"
                        aria-label="Delete tracking record"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="hidden md:block overflow-x-auto">
          <table className="w-full table-fixed text-left text-xs min-w-[1060px]">
            <colgroup>
              <col className="w-[14%]" />
              <col className="w-[15%]" />
              <col className="w-[17%]" />
              <col className="w-[11%]" />
              <col className="w-[14%]" />
              <col className="w-[13%]" />
              <col className="w-[6%]" />
              <col className="w-[10%]" />
            </colgroup>
            <thead className="bg-slate-50 border-b border-neutral-200 text-[#54656f] text-xs">
              <tr>
                <th className="px-4 py-3 font-semibold">Order No &amp; Link</th>
                <th className="px-4 py-3 font-semibold">Customer</th>
                <th className="px-4 py-3 font-semibold">Item &amp; Qty</th>
                <th className="px-4 py-3 font-semibold">Amounts (₹)</th>
                <th className="px-4 py-3 font-semibold">Order &amp; Msg Status</th>
                <th className="px-4 py-3 font-semibold">Courier &amp; AWB</th>
                <th className="px-4 py-3 font-semibold text-right">Clicks</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {filteredRows.map((row) => {
                const displayOrderNo = row.orderno || row.orderId;
                const publicLink = `${trackingOrigin}/${encodeURIComponent(displayOrderNo)}`;
                const stageKey = normalizeTrackingStageKey(row.orderstatus || row.shipmentStatus);
                return (
                  <tr key={row.id} className="hover:bg-slate-50/75 transition-colors align-top">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5 font-mono font-bold text-slate-900">
                        {row.brand === "CLASSIC_EDGE_53" ? (
                          <ClassicEdgeMark size={13} />
                        ) : (
                          <ClassicConceptsMark size={13} />
                        )}
                        <span>{displayOrderNo}</span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono text-[11px] text-[#008069] truncate max-w-[200px]">
                          {publicLink}
                        </span>
                      </div>
                      {row.externalOrderId !== null && row.externalOrderId !== undefined && (
                        <div className="text-[10.5px] font-mono text-slate-400">
                          ID #{row.externalOrderId}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">
                        {row.custname || row.customerName || "Direct Order"}
                      </div>
                      {(row.custmobile || row.customerPhone) && (
                        <div className="font-mono text-[11px] text-slate-500">
                          {row.custmobile || row.customerPhone}
                        </div>
                      )}
                      {row.salesperson && (
                        <div className="text-[10.5px] text-slate-500">
                          By {row.salesperson}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 max-w-[220px]">
                      <div
                        className="text-slate-900 font-medium truncate"
                        title={row.itemname || row.itemsSummary}
                      >
                        {row.itemname || row.itemsSummary || "Acrylic Order"}
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        Qty: {row.qty || "1"}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11.5px] tabular-nums">
                      <div className="font-semibold text-slate-900">
                        ₹{row.ordamt || "0"}
                      </div>
                      <div className="text-[10.5px] text-slate-500">
                        Paid ₹{row.paidamt || "0"} | Due ₹{row.dueamt || "0"}
                      </div>
                    </td>
                    <td className="px-4 py-3 space-y-1">
                      <div>
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full border font-semibold text-[11px] capitalize ${trackingStageBadgeClass(
                            stageKey
                          )}`}
                        >
                          {stageKey}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-500">
                        <span className="capitalize">Msg: {row.msgstatus || "pending"}</span>
                        {row.dispatchdate && (
                          <span className="font-mono">• {row.dispatchdate}</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">
                        {row.courierName || row.providerName}
                      </div>
                      {(row.awbNo || row.awbNumber) && (
                        <div className="font-mono text-[11px] text-slate-600">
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
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-slate-800 tabular-nums">
                      {row.lookupsCount}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => onCopyLink(publicLink)}
                          title="Copy track.ccapl.cc link"
                          className="cc-press p-1.5 rounded-lg hover:bg-neutral-100 text-neutral-600 hover:text-neutral-900 cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <a
                          href={`/tracking/${encodeURIComponent(displayOrderNo)}`}
                          target="_blank"
                          rel="noreferrer"
                          title="Open dynamic tracking page"
                          className="cc-press p-1.5 rounded-lg hover:bg-neutral-100 text-[#008069]"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={() => onEdit(row)}
                          title="Edit order tracking"
                          className="cc-press p-1.5 rounded-lg hover:bg-neutral-100 text-neutral-600 hover:text-neutral-900 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(row)}
                          title="Delete tracking record"
                          className="cc-press p-1.5 rounded-lg hover:bg-red-50 text-neutral-500 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}
