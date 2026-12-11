"use client";

import React, { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Check,
  CheckCircle2,
  Contact2,
  Copy,
  XCircle,
} from "lucide-react";
import { TableRowsSkeleton, WhatsAppLogoIcon } from "@cc/ui";
import { useIsDesktopXl } from "@/lib/use-media-query";
import {
  formatDateShort,
  sourceLabel,
  stageMeta,
  type ContactItem,
} from "@/app/dashboard/contacts/types";

const GRID_COLUMNS_CLASS =
  "grid grid-cols-[40px_minmax(160px,1.4fr)_minmax(165px,1.15fr)_minmax(145px,1.15fr)_110px_110px_110px_145px] items-start";
const EMPTY_CONTACTS: ContactItem[] = [];

export const VirtualizedContactList = React.memo(function VirtualizedContactList({
  loading,
  contacts,
  selectedIds,
  allSelected,
  groupMap,
  openingChatPhone,
  onToggleSelectAll,
  onToggleRow,
  onOpenContact360,
  onOpenChat,
  onQuickToggleOptIn,
  onResetFilters,
  onOpenAddModal,
}: {
  loading: boolean;
  contacts: ContactItem[] | null;
  selectedIds: string[];
  allSelected: boolean;
  groupMap: Map<string, string>;
  openingChatPhone: string;
  onToggleSelectAll: () => void;
  onToggleRow: (id: string) => void;
  onOpenContact360: (id: string) => void;
  onOpenChat: (c: {
    phone: string;
    name: string;
    conversationId?: string | null;
  }) => void;
  onQuickToggleOptIn: (c: ContactItem) => void;
  onResetFilters: () => void;
  onOpenAddModal: () => void;
}) {
  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copiedPhone, setCopiedPhone] = useState<string>("");
  const isDesktopXl = useIsDesktopXl();

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const handleCopyPhone = (phone: string) => {
    void navigator.clipboard?.writeText(phone);
    setCopiedPhone(phone);
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => {
      setCopiedPhone("");
      copiedTimerRef.current = null;
    }, 1500);
  };

  const list = contacts ?? EMPTY_CONTACTS;
  const selectedSet = React.useMemo(() => new Set(selectedIds), [selectedIds]);
  const [mobileVisibleCount, setMobileVisibleCount] = useState(40);

  useEffect(() => {
    setMobileVisibleCount(40);
  }, [contacts]);

  const mobileVisibleList = React.useMemo(
    () => list.slice(0, mobileVisibleCount),
    [list, mobileVisibleCount]
  );

  const rowVirtualizer = useVirtualizer({
    count: list.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 88,
    overscan: 10,
    getItemKey: (idx) => list[idx]?.id ?? idx,
  });

  if (loading && !contacts) {
    return (
      <div className="p-4">
        <TableRowsSkeleton rows={8} columns={6} />
      </div>
    );
  }

  if (contacts && contacts.length === 0) {
    return (
      <div className="p-12 text-center space-y-3">
        <div className="mx-auto w-12 h-12 rounded-full bg-emerald-50 text-[#008069] flex items-center justify-center">
          <Contact2 className="w-6 h-6" />
        </div>
        <h2 className="font-display text-lg font-bold text-neutral-900">
          No matching contacts found
        </h2>
        <p className="text-xs text-neutral-600 max-w-md mx-auto">
          Try clearing a filter, add a contact manually, upload a CSV sheet, or sync existing chats and website enquiries.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={onResetFilters}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer"
          >
            <span>Reset Filters</span>
          </button>
          <button
            type="button"
            onClick={onOpenAddModal}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer"
          >
            <span>Add First Contact</span>
          </button>
        </div>
      </div>
    );
  }

  if (!contacts) {
    return null;
  }

  return !isDesktopXl ? (
    <div className="divide-y divide-neutral-200/80 max-h-[68vh] overflow-y-auto">
        {mobileVisibleList.map((c) => {
          const st = stageMeta(c.stage);
          const checked = selectedSet.has(c.id);
          return (
            <div
              key={c.id}
              className={`p-3.5 space-y-2 text-[13px] ${
                checked ? "bg-emerald-50/40" : "bg-white"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <label className="min-h-[44px] min-w-[44px] -ml-2 -mt-2 inline-flex items-center justify-center shrink-0 cursor-pointer">
                    <input
                      type="checkbox"
                      aria-label={`Select ${c.name || c.phone}`}
                      checked={checked}
                      onChange={() => onToggleRow(c.id)}
                      className="rounded border-neutral-300 accent-[#008069] cursor-pointer"
                    />
                  </label>
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenContact360(c.id)}
                      className="font-bold text-neutral-900 text-left truncate block max-w-full hover:text-[#008069] cursor-pointer"
                    >
                      {c.name || c.phone}
                    </button>
                    <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-xs text-neutral-600">
                      <a
                        href={`tel:${c.phone}`}
                        className="font-mono text-[#008069] hover:underline"
                      >
                        {c.phone}
                      </a>
                      <button
                        type="button"
                        onClick={() => handleCopyPhone(c.phone)}
                        aria-label={`Copy ${c.phone}`}
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-neutral-500 hover:text-neutral-800 hover:bg-neutral-100 cursor-pointer"
                      >
                        {copiedPhone === c.phone ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border shrink-0 ${st.badge}`}>
                  {st.label}
                </span>
              </div>

              {(c.companyName || c.city) && (
                <div className="text-xs text-neutral-600 pl-9 truncate">
                  {[c.companyName, c.city].filter(Boolean).join(" • ")}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pl-9 pt-0.5">
                <button
                  type="button"
                  onClick={() => onQuickToggleOptIn(c)}
                  className={`inline-flex items-center gap-1 min-h-[44px] px-3 py-1.5 rounded-md text-[11px] font-semibold border cursor-pointer ${
                    c.optInMarketing
                      ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                      : "bg-neutral-100 text-neutral-700 border-neutral-200"
                  }`}
                >
                  {c.optInMarketing ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5" />
                  )}
                  <span>{c.optInMarketing ? "Opted in" : "Opted out"}</span>
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={openingChatPhone === c.phone}
                    onClick={() => onOpenChat(c)}
                    className="cc-btn cc-btn-sm min-h-[44px] px-3 bg-[#e7fce3] text-[#008069] hover:bg-[#d3f8cc] cursor-pointer disabled:opacity-60"
                  >
                    <WhatsAppLogoIcon size={13} />
                    <span>Chat</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenContact360(c.id)}
                    className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] px-3 cursor-pointer"
                  >
                    Details
                  </button>
                </div>
              </div>
            </div>
          );
        })}
        {list.length > mobileVisibleCount && (
          <div className="p-3 bg-white text-center">
            <button
              type="button"
              onClick={() => setMobileVisibleCount((prev) => prev + 40)}
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] w-full cursor-pointer"
            >
              Show more contacts ({mobileVisibleCount} of {list.length})
            </button>
          </div>
        )}
    </div>
  ) : (
    <div
      ref={scrollParentRef}
      className="overflow-auto max-h-[68vh] min-h-[320px]"
    >
      <div className="min-w-[960px]">
        <div
          className={`${GRID_COLUMNS_CLASS} sticky top-0 z-10 bg-neutral-50/95 backdrop-blur-xs border-b border-neutral-200 text-xs font-semibold text-neutral-600`}
        >
          <div className="py-3 pl-4 pr-2">
            <input
              type="checkbox"
              aria-label="Select all visible contacts"
              checked={allSelected}
              onChange={onToggleSelectAll}
              className="rounded border-neutral-300 accent-[#008069] cursor-pointer"
            />
          </div>
          <div className="py-3 px-3">Contact &amp; Stage</div>
          <div className="py-3 px-3">WhatsApp Number</div>
          <div className="py-3 px-3">Company &amp; City</div>
          <div className="py-3 px-3">Broadcast Status</div>
          <div className="py-3 px-3 text-right">Orders &amp; Value</div>
          <div className="py-3 px-3">Source &amp; Activity</div>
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
            const c = list[virtualRow.index];
            if (!c) return null;
            const st = stageMeta(c.stage);
            const checked = selectedSet.has(c.id);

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
                className={`${GRID_COLUMNS_CLASS} border-b border-neutral-200/80 text-[13px] transition-colors ${
                  checked ? "bg-emerald-50/40" : "bg-white hover:bg-neutral-50/80"
                }`}
              >
                <div className="py-3 pl-4 pr-2 pt-4">
                  <input
                    type="checkbox"
                    aria-label={`Select ${c.name || c.phone}`}
                    checked={checked}
                    onChange={() => onToggleRow(c.id)}
                    className="rounded border-neutral-300 accent-[#008069] cursor-pointer"
                  />
                </div>

                <div className="py-3 px-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => onOpenContact360(c.id)}
                    className="text-left group cursor-pointer max-w-full"
                  >
                    <div className="font-semibold text-neutral-900 group-hover:text-[#008069] flex items-center gap-1.5">
                      <span className="truncate">{c.name}</span>
                      {c.unreadCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-[#008069] text-white text-[11px] font-semibold shrink-0">
                          {c.unreadCount} new
                        </span>
                      )}
                    </div>
                  </button>

                  <div className="flex flex-wrap items-center gap-1 mt-1">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-semibold border ${st.badge}`}
                    >
                      {st.label}
                    </span>
                    {c.groups.slice(0, 2).map((gid) =>
                      groupMap.get(gid) ? (
                        <span
                          key={gid}
                          className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-700 text-[11px] font-medium"
                        >
                          {groupMap.get(gid)}
                        </span>
                      ) : null
                    )}
                    {c.tags.slice(0, 3).map((t) => (
                      <span
                        key={t}
                        className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 text-[11px] font-medium"
                      >
                        #{t}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="py-3 px-3 min-w-0">
                  <div className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-neutral-800">
                    <span>{c.phone}</span>
                    <button
                      type="button"
                      onClick={() => handleCopyPhone(c.phone)}
                      aria-label={`Copy ${c.phone}`}
                      title="Copy phone number"
                      className="min-h-[44px] min-w-[44px] xl:min-h-[32px] xl:min-w-[32px] inline-flex items-center justify-center rounded hover:bg-neutral-200/70 text-neutral-500 hover:text-neutral-800 cursor-pointer"
                    >
                      {copiedPhone === c.phone ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                  {c.email && (
                    <div className="text-[11.5px] text-neutral-600 truncate max-w-[175px] mt-0.5">
                      {c.email}
                    </div>
                  )}
                  {c.windowOpen && (
                    <div className="text-[11px] font-semibold text-[#008069] mt-0.5">
                      24h Chat Window Open
                    </div>
                  )}
                </div>

                <div className="py-3 px-3 min-w-0">
                  <div className="font-medium text-neutral-800 truncate">
                    {c.companyName || (
                      <span className="text-neutral-500 font-normal">
                        Individual / Unspecified
                      </span>
                    )}
                  </div>
                  <div className="text-[11.5px] text-neutral-600 flex flex-wrap items-center gap-1 mt-0.5">
                    <span>{c.organizationType}</span>
                    {c.city && <span>• {c.city}</span>}
                  </div>
                  {c.gstNumber && (
                    <div className="font-mono text-[11px] text-neutral-600 mt-0.5">
                      GST: {c.gstNumber}
                    </div>
                  )}
                </div>

                <div className="py-3 px-3">
                  <button
                    type="button"
                    onClick={() => onQuickToggleOptIn(c)}
                    title="Click to toggle broadcast opt-in"
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold border cursor-pointer transition-colors ${
                      c.optInMarketing
                        ? "bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100"
                        : "bg-red-50 text-red-700 border-red-200 hover:bg-red-100"
                    }`}
                  >
                    {c.optInMarketing ? (
                      <>
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Opted In</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="w-3 h-3" />
                        <span>Opted Out</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="py-3 px-3 text-right">
                  <div className="font-semibold text-neutral-900">
                    ₹{c.lifetimeValueInr.toLocaleString("en-IN")}
                  </div>
                  <div className="text-[11.5px] text-neutral-600">
                    {c.totalOrdersCount} orders • {c.totalMessagesCount} msgs
                  </div>
                </div>

                <div className="py-3 px-3">
                  <div className="text-xs font-medium text-neutral-700">
                    {sourceLabel(c.source)}
                  </div>
                  <div className="text-[11px] text-neutral-600 mt-0.5">
                    {formatDateShort(c.lastContactedAt)}
                  </div>
                </div>

                <div className="py-3 pl-3 pr-4 text-right">
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={openingChatPhone === c.phone}
                      onClick={() => onOpenChat(c)}
                      className="cc-btn cc-btn-sm bg-[#e7fce3] hover:bg-[#d3f8cc] text-[#008069] cursor-pointer disabled:opacity-60"
                    >
                      <WhatsAppLogoIcon size={13} />
                      <span>Chat</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenContact360(c.id)}
                      className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
                    >
                      View / Edit
                    </button>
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
