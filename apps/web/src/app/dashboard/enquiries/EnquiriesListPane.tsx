"use client";

import React, { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { CheckCircle2, Clock, Mail } from "lucide-react";
import {
  CardListSkeleton,
  ClassicConceptsMark,
  ClassicEdgeMark,
  formatDateTimeIst,
} from "@cc/ui";
import type { EcosystemEnquiry } from "./enquiries-types";

export const EnquiriesListPane = React.memo(function EnquiriesListPane({
  loading,
  filteredEnquiries,
  selectedEnquiryId,
  mobileHidden = false,
  onSelectEnquiry,
}: {
  loading: boolean;
  filteredEnquiries: EcosystemEnquiry[];
  selectedEnquiryId: string | null;
  mobileHidden?: boolean;
  onSelectEnquiry: (id: string) => void;
}) {
  const scrollParentRef = useRef<HTMLDivElement | null>(null);

  const rowVirtualizer = useVirtualizer({
    count: filteredEnquiries.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 128,
    overscan: 8,
    getItemKey: (idx) => filteredEnquiries[idx]?.id ?? idx,
  });

  return (
    <div
      className={`${
        mobileHidden ? "hidden lg:block" : "block"
      } lg:col-span-5 bg-white rounded-2xl border border-neutral-200/80 cc-bubble-surface overflow-hidden`}
    >
      <div className="px-4 py-3 border-b border-neutral-200 bg-neutral-50/75 flex items-center justify-between">
        <span className="text-xs font-bold text-neutral-700">
          Showing {filteredEnquiries.length} Enquir
          {filteredEnquiries.length === 1 ? "y" : "ies"}
        </span>
      </div>

      {loading ? (
        <div className="p-3">
          <CardListSkeleton items={5} compact />
        </div>
      ) : filteredEnquiries.length === 0 ? (
        <div className="p-10 text-center text-neutral-600 space-y-2">
          <Mail className="w-8 h-8 mx-auto text-neutral-500" />
          <div className="text-sm font-semibold text-neutral-800">
            No matching website enquiries
          </div>
          <p className="text-xs text-neutral-600">
            New enquiries submitted on classicconcepts.in or classicedge53.com appear here automatically.
          </p>
        </div>
      ) : (
        <div ref={scrollParentRef} className="max-h-[72dvh] overflow-y-auto scroll-contain">
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const enq = filteredEnquiries[virtualRow.index];
              if (!enq) return null;
              const isSelected = selectedEnquiryId === enq.id;
              const isEdge = enq.brand === "CLASSIC_EDGE_53";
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
                  className="border-b border-neutral-100 last:border-b-0"
                >
                  <button
                    type="button"
                    aria-current={isSelected ? "true" : undefined}
                    onClick={() => onSelectEnquiry(enq.id)}
                    className={`w-full text-left p-4 transition-colors block cursor-pointer ${
                      isSelected
                        ? "bg-emerald-50/70 border-l-4 border-l-[#008069]"
                        : "hover:bg-neutral-50"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 mb-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            isEdge
                              ? "bg-neutral-900 text-white"
                              : "bg-sky-50 text-sky-800 border border-sky-200"
                          }`}
                        >
                          {isEdge ? (
                            <ClassicEdgeMark size={13} />
                          ) : (
                            <ClassicConceptsMark size={13} />
                          )}
                          <span>{isEdge ? "Classic Edge 53" : "Classic Concepts"}</span>
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                            enq.status === "Replied"
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {enq.status === "Replied" ? (
                            <CheckCircle2 className="w-3 h-3" />
                          ) : (
                            <Clock className="w-3 h-3" />
                          )}
                          <span>{enq.status}</span>
                        </span>
                        {enq.claimedByName && enq.status !== "Replied" && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 text-[11px] font-semibold">
                            <span>Claimed: {enq.claimedByName.split(" ")[0]}</span>
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-neutral-500 shrink-0">
                        {formatDateTimeIst(enq.createdAt)}
                      </span>
                    </div>

                    <div className="font-bold text-sm text-neutral-900 truncate">
                      {enq.customerName}
                    </div>
                    <div className="text-[11.5px] text-neutral-600 truncate mt-0.5">
                      {enq.customerEmail || "No email"}{" "}
                      {enq.customerPhone ? `• ${enq.customerPhone}` : ""}
                    </div>
                    {enq.productName && (
                      <div className="text-[11px] font-semibold text-[#008069] mt-1 truncate">
                        Product / Machine: {enq.productName}
                      </div>
                    )}
                    <p className="text-xs text-neutral-600 line-clamp-2 mt-1.5 leading-relaxed">
                      {enq.message}
                    </p>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});
