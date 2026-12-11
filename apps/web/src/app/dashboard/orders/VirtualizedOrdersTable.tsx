"use client";

import React, { useRef } from "react";
import Link from "next/link";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Check,
  ClipboardList,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Plus,
} from "lucide-react";
import { Badge } from "@astryxdesign/core/Badge";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { WhatsAppLogoIcon, formatDateTimeShortIst } from "@cc/ui";
import {
  formatMsgStatusLabel,
  formatOrderSourceLabel,
  formatOrderStageLabel,
  msgStatusBadgeVariant,
  orderStageBadgeVariant,
  type OrderItemRow,
  type QuotationItemRow,
} from "./orders-types";

const ORDER_GRID_CLASS =
  "grid grid-cols-[128px_minmax(150px,1.2fr)_minmax(170px,1.4fr)_122px_minmax(145px,1.1fr)_120px_102px_215px] items-start";

const QUOTATION_GRID_CLASS =
  "grid grid-cols-[minmax(155px,1.15fr)_minmax(215px,1.8fr)_minmax(155px,1.15fr)_110px_150px_185px] items-start";

export const VirtualizedOrdersDesktopTable = React.memo(
  function VirtualizedOrdersDesktopTable({
  orders,
  canDownloadPdf,
  onOpenAddOrder,
  onOpenDetails,
  onOpenTemplate,
}: {
  orders: OrderItemRow[];
  canDownloadPdf: boolean;
  onOpenAddOrder: () => void;
  onOpenDetails: (order: OrderItemRow) => void;
  onOpenTemplate: (order: OrderItemRow) => void;
}) {
  const scrollParentRef = useRef<HTMLDivElement | null>(null);

  const rowVirtualizer = useVirtualizer({
    count: orders.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 86,
    overscan: 10,
    getItemKey: (idx) => orders[idx]?.id ?? idx,
  });

  if (orders.length === 0) {
    return (
      <div className="hidden xl:block p-6">
        <EmptyState
          title="No orders yet"
          description="Synced customer orders and tracking updates will appear here right away."
          icon={<ClipboardList className="w-8 h-8 text-neutral-500" />}
          actions={
            <div className="flex flex-wrap items-center justify-center gap-2">
              {canDownloadPdf && (
                <a
                  href="/downloads/Classic-Concepts-Orders-Quotations-API-Guide.pdf"
                  download="Classic-Concepts-Orders-Quotations-API-Guide.pdf"
                  className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-8"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Setup PDF</span>
                </a>
              )}
              <button
                type="button"
                onClick={onOpenAddOrder}
                className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Order</span>
              </button>
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div
      ref={scrollParentRef}
      className="hidden xl:block overflow-auto max-h-[68vh] min-h-[300px]"
    >
      <div className="min-w-[1150px]">
        <div
          className={`${ORDER_GRID_CLASS} sticky top-0 z-10 bg-neutral-50/95 backdrop-blur-xs border-b border-neutral-200 text-xs font-semibold text-neutral-600`}
        >
          <div className="py-3 pl-4 pr-3">Order No</div>
          <div className="py-3 px-3">Customer</div>
          <div className="py-3 px-3">Item &amp; Qty</div>
          <div className="py-3 px-3">Amounts (₹)</div>
          <div className="py-3 px-3">Dispatch &amp; Courier</div>
          <div className="py-3 px-3">Order Status</div>
          <div className="py-3 px-3">Msg Status</div>
          <div className="py-3 pl-3 pr-4 text-right">Actions</div>
        </div>

        <div
          style={{
            height: `${rowVirtualizer.getTotalSize()}px`,
            width: "100%",
            position: "relative",
          }}
        >
          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
            const o = orders[virtualRow.index];
            if (!o) return null;
            return (
              <div
                key={virtualRow.key}
                data-index={virtualRow.index}
                ref={rowVirtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualRow.start}px)`,
                }}
                className={`${ORDER_GRID_CLASS} border-b border-neutral-200/80 text-xs bg-white hover:bg-neutral-50/80 transition-colors`}
              >
                <div className="py-3 pl-4 pr-3 min-w-0 space-y-0.5">
                  <div className="font-mono font-bold text-neutral-900 truncate" title={o.orderno}>
                    {o.orderno}
                  </div>
                  <div className="text-[11px] text-neutral-500 font-mono truncate">
                    {o.externalOrderId !== null ? `ID #${o.externalOrderId}` : formatOrderSourceLabel(o.source)}
                  </div>
                </div>

                <div className="py-3 px-3 min-w-0 space-y-0.5">
                  <div className="font-semibold text-neutral-900 truncate" title={o.custname}>
                    {o.custname}
                  </div>
                  <div className="font-mono text-[11px] text-neutral-500 tabular-nums truncate">
                    {o.custmobile}
                  </div>
                  {o.salesperson && (
                    <div className="text-[11px] text-neutral-500 truncate">
                      By {o.salesperson}
                    </div>
                  )}
                </div>

                <div className="py-3 px-3 min-w-0 space-y-0.5">
                  <div className="text-neutral-900 font-medium [overflow-wrap:anywhere]" title={o.itemname}>
                    {o.itemname}
                  </div>
                  <div className="text-[11px] text-neutral-500 tabular-nums">
                    Qty: {o.qty}
                  </div>
                </div>

                <div className="py-3 px-3 font-mono text-[11.5px] tabular-nums space-y-0.5">
                  <div className="font-bold text-neutral-900">₹{o.ordamt}</div>
                  <div className="text-emerald-700">Paid: ₹{o.paidamt}</div>
                  <div className={Number(o.dueamt) > 0 ? "text-amber-700 font-semibold" : "text-neutral-500"}>
                    Due: ₹{o.dueamt}
                  </div>
                </div>

                <div className="py-3 px-3 min-w-0 space-y-0.5">
                  <div className="text-neutral-800 font-medium truncate" title={o.courierName || "Courier not set"}>
                    {o.courierName || "Courier not set"}
                  </div>
                  {o.awbNo && (
                    <div className="font-mono text-[11px] text-[#008069] truncate" title={o.awbNo}>
                      AWB: {o.awbNo}
                    </div>
                  )}
                  {o.dispatchdate && (
                    <div className="text-[11px] text-neutral-500 font-mono tabular-nums">
                      {o.dispatchdate}
                    </div>
                  )}
                </div>

                <div className="py-3 px-3">
                  <Badge
                    variant={orderStageBadgeVariant(o.orderstatus)}
                    label={formatOrderStageLabel(o.orderstatus)}
                  />
                </div>

                <div className="py-3 px-3">
                  <Badge
                    variant={msgStatusBadgeVariant(o.msgstatus)}
                    label={formatMsgStatusLabel(o.msgstatus)}
                  />
                </div>

                <div className="py-3 pl-3 pr-4">
                  <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onOpenDetails(o)}
                      className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
                    >
                      Details
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenTemplate(o)}
                      className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer"
                    >
                      <WhatsAppLogoIcon className="w-3 h-3" />
                      <span>Template</span>
                    </button>
                    {o.conversationId && (
                      <Link
                        href={`/dashboard/inbox?chat=${encodeURIComponent(o.conversationId)}`}
                        title="Open WhatsApp Chat"
                        aria-label={`Open WhatsApp chat for ${o.custname}`}
                        className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg border border-neutral-200 bg-white hover:bg-[#e8f5f0] text-[#008069] shrink-0"
                      >
                        <WhatsAppLogoIcon className="w-3.5 h-3.5" />
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});

export const VirtualizedQuotationsDesktopTable = React.memo(
  function VirtualizedQuotationsDesktopTable({
  quotations,
  copiedKey,
  onCopy,
  onOpenTemplate,
}: {
  quotations: QuotationItemRow[];
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
  onOpenTemplate: (qt: QuotationItemRow) => void;
}) {
  const scrollParentRef = useRef<HTMLDivElement | null>(null);

  const rowVirtualizer = useVirtualizer({
    count: quotations.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 78,
    overscan: 10,
    getItemKey: (idx) => quotations[idx]?.id ?? idx,
  });

  if (quotations.length === 0) {
    return (
      <div className="hidden xl:block p-6">
        <EmptyState
          title="No quotations received yet"
          description="Quotations synced from your billing desk will appear here ready to send on WhatsApp."
          icon={<FileSpreadsheet className="w-8 h-8 text-neutral-500" />}
        />
      </div>
    );
  }

  return (
    <div
      ref={scrollParentRef}
      className="hidden xl:block overflow-auto max-h-[68vh] min-h-[280px]"
    >
      <div className="min-w-[980px]">
        <div
          className={`${QUOTATION_GRID_CLASS} sticky top-0 z-10 bg-neutral-50/95 backdrop-blur-xs border-b border-neutral-200 text-xs font-semibold text-neutral-600`}
        >
          <div className="py-3 pl-4 pr-3">Customer</div>
          <div className="py-3 px-3">Quotation Link</div>
          <div className="py-3 px-3">Quotation Info</div>
          <div className="py-3 px-3">Msg Status</div>
          <div className="py-3 px-3">Received</div>
          <div className="py-3 pl-3 pr-4 text-right">Actions</div>
        </div>

        <div
          style={{
            height: `${rowVirtualizer.getTotalSize()}px`,
            width: "100%",
            position: "relative",
          }}
        >
          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
            const qt = quotations[virtualRow.index];
            if (!qt) return null;
            return (
              <div
                key={virtualRow.key}
                data-index={virtualRow.index}
                ref={rowVirtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualRow.start}px)`,
                }}
                className={`${QUOTATION_GRID_CLASS} border-b border-neutral-200/80 text-xs bg-white hover:bg-neutral-50/80 transition-colors`}
              >
                <div className="py-3 pl-4 pr-3 min-w-0 space-y-0.5">
                  <div className="font-semibold text-neutral-900 truncate" title={qt.custname}>
                    {qt.custname}
                  </div>
                  <div className="font-mono text-[11px] text-neutral-500 tabular-nums truncate">
                    {qt.custmobile}
                  </div>
                </div>

                <div className="py-3 px-3 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <a
                      href={qt.quotationLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[11.5px] text-[#008069] hover:underline truncate min-w-0"
                    >
                      <FileText className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{qt.quotationLink}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                    <button
                      type="button"
                      onClick={() => onCopy(qt.id, qt.quotationLink)}
                      title="Copy quotation link"
                      aria-label="Copy quotation link"
                      className="min-w-8 min-h-8 inline-flex items-center justify-center rounded hover:bg-neutral-100 text-neutral-500 hover:text-neutral-900 cursor-pointer shrink-0"
                    >
                      {copiedKey === qt.id ? (
                        <Check className="w-3 h-3 text-[#008069]" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="py-3 px-3 min-w-0 space-y-0.5">
                  {qt.quotationNo && (
                    <div className="font-mono font-semibold text-neutral-800 truncate">
                      {qt.quotationNo}
                    </div>
                  )}
                  {qt.amount && (
                    <div className="text-[11px] font-mono text-neutral-700 tabular-nums">
                      ₹{qt.amount}
                    </div>
                  )}
                  {qt.notes && (
                    <div className="text-[11px] text-neutral-500 truncate" title={qt.notes}>
                      {qt.notes}
                    </div>
                  )}
                </div>

                <div className="py-3 px-3">
                  <Badge
                    variant={msgStatusBadgeVariant(qt.msgstatus)}
                    label={formatMsgStatusLabel(qt.msgstatus)}
                  />
                </div>

                <div className="py-3 px-3">
                  <span className="text-[11px] text-neutral-500 tabular-nums whitespace-nowrap">
                    {formatDateTimeShortIst(qt.createdAt)}
                  </span>
                </div>

                <div className="py-3 pl-3 pr-4">
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenTemplate(qt)}
                      className="cc-btn cc-btn-sm cc-btn-primary text-[11px] cursor-pointer"
                    >
                      <WhatsAppLogoIcon className="w-3 h-3" />
                      <span>Template</span>
                    </button>
                    {qt.conversationId && (
                      <Link
                        href={`/dashboard/inbox?chat=${encodeURIComponent(qt.conversationId)}`}
                        title="Open WhatsApp Chat"
                        aria-label={`Open WhatsApp chat for ${qt.custname}`}
                        className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg border border-neutral-200 bg-white hover:bg-[#e7fce3] text-[#008069] shrink-0"
                      >
                        <WhatsAppLogoIcon className="w-3.5 h-3.5" />
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});
