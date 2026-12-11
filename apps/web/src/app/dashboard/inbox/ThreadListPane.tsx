"use client";

import React, { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AtSign,
  Check,
  CheckSquare,
  PhoneCall,
  Pin,
  UserCheck,
} from "lucide-react";
import {
  AiThinkingOrb,
  ElementErrorState,
  WhatsAppLogoIcon,
  WhatsAppMessageTicks,
  formatThreadTimeIst,
  stripWhatsAppFormatting,
} from "@cc/ui";
import { getDraftKey, useInboxStore, type InboxAudienceTab } from "@/lib/inbox-store";
import type { ConversationSummary } from "@/lib/inbox-server-data";
import {
  formatMediaPreviewLabel,
  formatWindowCountdown,
  getInitials,
} from "./inbox-helpers";

interface ThreadRowProps {
  t: ConversationSummary;
  rowIndex: number;
  active: boolean;
  bulkMode: boolean;
  isBulkChecked: boolean;
  hasThreadCallback: boolean;
  hasThreadTask: boolean;
  hasUnreadMention: boolean;
  nowMs: number;
  serverNowMs: number;
  onPrefetch: (id: string) => void;
  onSelect: (id: string) => void;
  onToggleBulk: (id: string, ev?: React.MouseEvent) => void;
  onTogglePin: (id: string, nextPinned: boolean) => void;
  onOptionKeyDown: (ev: React.KeyboardEvent<HTMLButtonElement>, rowIndex: number) => void;
}

const AVATAR_TONES = [
  "bg-[#e3f5ef] text-[#0d6b56]",
  "bg-[#e6f0fb] text-[#1d4f91]",
  "bg-[#f6ecd9] text-[#8a5a14]",
  "bg-[#e8f2ee] text-[#265c4b]",
  "bg-[#f5e9ea] text-[#8c3138]",
];

function getSoftAvatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length];
}

const ThreadRow = React.memo(function ThreadRow({
  t,
  rowIndex,
  active,
  bulkMode,
  isBulkChecked,
  hasThreadCallback,
  hasThreadTask,
  hasUnreadMention,
  nowMs,
  serverNowMs,
  onPrefetch,
  onSelect,
  onToggleBulk,
  onTogglePin,
  onOptionKeyDown,
}: ThreadRowProps) {
  const draftText = useInboxStore((s) =>
    (
      s.draftsByKey[getDraftKey(t.id, "REPLY")] ||
      s.draftsByKey[getDraftKey(t.id, "NOTE")] ||
      ""
    ).trim()
  );
  const isAcrio = t.assignedStaffId === "ACRIO";
  const isActiveAcrio = isAcrio && t.status !== "RESOLVED";
  const isPinned = Boolean(t.pinnedAt);
  const effectiveNow = nowMs || serverNowMs;
  const windowInfo =
    t.status !== "RESOLVED" && !t.isInternalTeamChat
      ? formatWindowCountdown(t.windowExpiresAt || null, effectiveNow)
      : null;
  const showWindowSoon =
    Boolean(windowInfo?.open) &&
    windowInfo?.remainingMinutes !== null &&
    windowInfo!.remainingMinutes <= 180;
  const assigneeShort = t.assignedStaffName
    ? t.assignedStaffName.split(" ")[0]
    : t.assignedTeamName || "";

  return (
    <div className="px-2 py-0.5">
      <div
        onMouseEnter={() => onPrefetch(t.id)}
        onPointerDown={() => onPrefetch(t.id)}
        className={`group/row relative w-full text-left px-2.5 py-2.5 rounded-xl flex items-center gap-3 transition-colors duration-150 ${
          active
            ? "bg-[#eff2f5] shadow-[inset_0_0_0_1px_rgba(17,27,33,0.06)]"
            : t.unreadCount > 0
            ? "bg-[#f5fbf7] hover:bg-[#edf8f1]"
            : "bg-white hover:bg-[#f6f8f9]"
        }`}
      >
        <button
          type="button"
          role="option"
          aria-selected={active}
          data-thread-index={rowIndex}
          onClick={() => (bulkMode ? onToggleBulk(t.id) : onSelect(t.id))}
          onKeyDown={(ev) => onOptionKeyDown(ev, rowIndex)}
          aria-label={`Open chat with ${t.customerName}`}
          className="absolute inset-0 z-0 rounded-xl cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
        />

      {bulkMode && (
        <button
          type="button"
          onClick={(ev) => {
            ev.stopPropagation();
            onToggleBulk(t.id, ev);
          }}
          aria-label={isBulkChecked ? `Unselect ${t.customerName}` : `Select ${t.customerName}`}
          className={`relative z-10 w-4 h-4 rounded border flex items-center justify-center shrink-0 cursor-pointer ${
            isBulkChecked
              ? "bg-[#008069] border-[#008069] text-white"
              : "bg-white border-neutral-400"
          }`}
        >
          {isBulkChecked && <Check className="w-3 h-3" />}
        </button>
      )}

      <div
        className={`relative z-10 pointer-events-none w-11 h-11 rounded-full shrink-0 flex items-center justify-center text-xs font-semibold ${
          t.status === "RESOLVED"
            ? "bg-neutral-200/80 text-neutral-600"
            : isActiveAcrio
            ? "bg-[#e8f5f0] border border-[#008069]/20 text-[#008069]"
            : getSoftAvatarTone(t.customerName || t.id)
        }`}
      >
        {isActiveAcrio ? (
          <AiThinkingOrb
            state="breathing"
            size={32}
            theme="light"
            paused
            label="Handled by ACRIO AI"
          />
        ) : (
          getInitials(t.customerName)
        )}
        {t.unreadCount > 0 && (
          <span className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-[#008069] ring-2 ring-white" />
        )}
      </div>

      <div className="relative z-10 flex-1 min-w-0 pointer-events-none">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`text-[14px] leading-[20px] tracking-normal text-[#111b21] truncate ${
                t.unreadCount > 0 ? "font-semibold" : "font-medium"
              }`}
            >
              {t.customerName}
            </span>
            {t.isInternalTeamChat && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-[#f0f2f5] text-[#54656f] border border-[#dfe3e7] font-medium shrink-0">
                {t.internalTeamRole || "Staff"}
              </span>
            )}
          </div>
          <span
            suppressHydrationWarning
            className={`text-[12px] leading-[16px] tracking-[0.01em] tabular-nums shrink-0 ${
              t.unreadCount > 0
                ? "text-[#008069] font-medium"
                : "text-[#667781] font-normal"
            }`}
          >
            {formatThreadTimeIst(t.lastMessageAt, nowMs || serverNowMs)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 mt-0.5 min-w-0">
          <p
            className={`text-[13px] leading-[18px] tracking-normal truncate flex items-center gap-1 min-w-0 flex-1 ${
              t.unreadCount > 0 ? "text-[#111b21] font-medium" : "text-[#54656f] font-normal"
            }`}
          >
            {draftText ? (
              <>
                <span className="font-semibold text-rose-700 shrink-0">Draft:</span>
                <span className="truncate">{draftText}</span>
              </>
            ) : (
              <>
                {t.lastMessageDirection === "OUTBOUND" && (
                  <WhatsAppMessageTicks
                    status={t.lastMessageStatus || "SENT"}
                    showLabel={false}
                    size={13}
                  />
                )}
                <span className="truncate">
                  {formatMediaPreviewLabel(stripWhatsAppFormatting(t.lastMessagePreview)) ||
                    t.customerPhone}
                </span>
              </>
            )}
          </p>
          <div className="pointer-events-auto flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                onTogglePin(t.id, !isPinned);
              }}
              title={isPinned ? "Unpin chat" : "Pin chat"}
              aria-label={isPinned ? `Unpin chat with ${t.customerName}` : `Pin chat with ${t.customerName}`}
              className={`w-11 h-11 [@media(hover:hover)]:w-7 [@media(hover:hover)]:h-7 rounded-full flex items-center justify-center transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069] ${
                isPinned
                  ? "text-[#008069] bg-[#e8f5f0] opacity-100"
                  : "text-[#667781] hover:bg-neutral-200/70 opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
              }`}
            >
              <Pin className="w-3.5 h-3.5 [@media(hover:hover)]:w-3 [@media(hover:hover)]:h-3" />
            </button>
            {t.unreadCount > 0 && (
              <span
                title={`${t.unreadCount} unread message${t.unreadCount === 1 ? "" : "s"} from customer`}
                className="min-w-[20px] h-[20px] px-1.5 rounded-full bg-[#008069] text-white text-[11px] font-bold tabular-nums flex items-center justify-center shrink-0 shadow-2xs"
              >
                {t.unreadCount > 99 ? "99+" : t.unreadCount}
              </span>
            )}
          </div>
        </div>

        {(hasThreadCallback ||
          hasThreadTask ||
          hasUnreadMention ||
          showWindowSoon ||
          t.status === "RESOLVED" ||
          isAcrio ||
          assigneeShort) && (
          <div className="flex items-center flex-wrap gap-1.5 mt-1 min-w-0">
            {hasThreadCallback && (
              <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 font-medium inline-flex items-center gap-0.5 shrink-0">
                <PhoneCall className="w-2.5 h-2.5" />
                <span>Callback</span>
              </span>
            )}
            {hasThreadTask && (
              <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-[#e8f5f0] text-[#008069] border border-emerald-200 font-medium inline-flex items-center gap-0.5 shrink-0">
                <CheckSquare className="w-2.5 h-2.5" />
                <span>Task</span>
              </span>
            )}
            {hasUnreadMention && (
              <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-medium inline-flex items-center gap-0.5 shrink-0">
                <AtSign className="w-2.5 h-2.5" />
                <span>Mention</span>
              </span>
            )}
            {showWindowSoon && windowInfo && (
              <span
                suppressHydrationWarning
                className={`text-[11px] px-1.5 py-0.5 rounded-full font-semibold shrink-0 ${
                  (windowInfo.remainingMinutes ?? 999) <= 45
                    ? "bg-rose-100 text-rose-800"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                Closes {windowInfo.shortLabel}
              </span>
            )}
            {t.status === "RESOLVED" ? (
              <span className="text-[11px] text-[#667781] font-medium">
                Done
              </span>
            ) : isAcrio ? (
              <span className="text-[11px] text-[#008069] font-medium">
                Auto-reply (ACRIO)
              </span>
            ) : assigneeShort ? (
              <span className="text-[11px] text-[#667781] truncate">
                {assigneeShort}
              </span>
            ) : null}
          </div>
        )}
      </div>
      </div>
    </div>
  );
});

export function ThreadListPane({
  audienceTab = "CUSTOMERS",
  canUseChatFilters = true,
  filteredThreads,
  selectedId,
  bulkMode,
  selectedThreadIds,
  callbackConvIds,
  taskConvIds = [],
  unreadMentionConvIds,
  nowMs,
  serverNowMs,
  threadsError,
  refreshingThreads,
  isMyLeadsSelected,
  myLeadsCount,
  myLeadsPendingCount,
  myLeadsPreview,
  myLeadsLatestAt,
  onSelectMyLeads,
  onRetryRefresh,
  onPrefetch,
  onSelect,
  onToggleBulk,
  onTogglePin,
  onSelectQuickFilter,
}: {
  audienceTab?: InboxAudienceTab;
  canUseChatFilters?: boolean;
  filteredThreads: ConversationSummary[];
  selectedId: string | null;
  bulkMode: boolean;
  selectedThreadIds: string[];
  callbackConvIds: string[];
  taskConvIds?: string[];
  unreadMentionConvIds: string[];
  nowMs: number;
  serverNowMs: number;
  threadsError: string;
  refreshingThreads: boolean;
  isMyLeadsSelected: boolean;
  myLeadsCount: number;
  myLeadsPendingCount: number;
  myLeadsPreview: string;
  myLeadsLatestAt: string | null;
  onSelectMyLeads: () => void;
  onRetryRefresh: () => void;
  onPrefetch: (id: string) => void;
  onSelect: (id: string) => void;
  onToggleBulk: (id: string, ev?: React.MouseEvent) => void;
  onTogglePin: (id: string, nextPinned: boolean) => void;
  onSelectQuickFilter?: (nextFilter: import("@/lib/inbox-store").InboxQuickFilter) => void;
}) {
  const quickFilter = useInboxStore((s) => s.quickFilter);
  const setQuickFilter = useInboxStore((s) => s.setQuickFilter);
  const teamFilter = useInboxStore((s) => s.teamFilter);
  const setTeamFilter = useInboxStore((s) => s.setTeamFilter);
  const staffFilter = useInboxStore((s) => s.staffFilter);
  const setStaffFilter = useInboxStore((s) => s.setStaffFilter);
  const searchQuery = useInboxStore((s) => s.searchQuery);
  const setSearchQuery = useInboxStore((s) => s.setSearchQuery);
  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  const myLeadsOptionRef = useRef<HTMLButtonElement | null>(null);
  const defaultQuickFilter =
    audienceTab === "STAFF_ADMIN" || canUseChatFilters ? "ALL" : "MINE";
  const hasActiveFilters =
    quickFilter !== defaultQuickFilter ||
    teamFilter !== "ALL" ||
    staffFilter !== "ALL" ||
    searchQuery.trim() !== "";
  const selectedThreadIdSet = React.useMemo(
    () => new Set(selectedThreadIds),
    [selectedThreadIds]
  );
  const callbackSet = React.useMemo(
    () => new Set(callbackConvIds),
    [callbackConvIds]
  );
  const taskSet = React.useMemo(
    () => new Set(taskConvIds),
    [taskConvIds]
  );
  const mentionSet = React.useMemo(
    () => new Set(unreadMentionConvIds),
    [unreadMentionConvIds]
  );

  const rowVirtualizer = useVirtualizer({
    count: filteredThreads.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 86,
    overscan: 8,
    getItemKey: (idx) => filteredThreads[idx]?.id ?? idx,
  });

  const focusThreadOption = React.useCallback(
    (nextIndex: number) => {
      if (nextIndex < 0) {
        if (audienceTab === "CUSTOMERS" && myLeadsOptionRef.current) {
          myLeadsOptionRef.current.focus();
          myLeadsOptionRef.current.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (nextIndex >= filteredThreads.length) return;
      rowVirtualizer.scrollToIndex(nextIndex, { align: "auto" });
      window.requestAnimationFrame(() => {
        const el = scrollParentRef.current?.querySelector<HTMLButtonElement>(
          `[data-thread-index="${nextIndex}"]`
        );
        if (el) {
          el.focus();
          el.scrollIntoView({ block: "nearest" });
        }
      });
    },
    [audienceTab, filteredThreads.length, rowVirtualizer]
  );

  const handleOptionKeyDown = React.useCallback(
    (ev: React.KeyboardEvent<HTMLButtonElement>, rowIndex: number) => {
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        focusThreadOption(rowIndex + 1);
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        focusThreadOption(rowIndex - 1);
      }
    },
    [focusThreadOption]
  );

  return (
    <div
      ref={scrollParentRef}
      className="flex-1 overflow-y-auto min-h-0 scroll-contain"
    >
      {threadsError && (
        <div className="p-3">
          <ElementErrorState
            compact
            title="Could not refresh chats"
            message={threadsError}
            onRetry={onRetryRefresh}
            retrying={refreshingThreads}
          />
        </div>
      )}
      {(audienceTab === "CUSTOMERS" || filteredThreads.length > 0) && (
        <div role="listbox" aria-label="Conversations">
          {audienceTab === "CUSTOMERS" && (
            <button
              ref={myLeadsOptionRef}
              type="button"
              role="option"
              aria-selected={isMyLeadsSelected}
              onClick={onSelectMyLeads}
              onKeyDown={(ev) => {
                if (ev.key === "ArrowDown") {
                  ev.preventDefault();
                  focusThreadOption(0);
                }
              }}
              className={`w-full text-left px-3 py-2.5 flex items-start gap-3 transition-colors cursor-pointer border-b border-[#d1d7db] border-l-[3.5px] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#008069] ${
                isMyLeadsSelected
                  ? "bg-[#e8f5f0] border-l-[#008069]"
                  : "bg-[#f6fbf9] hover:bg-[#edf7f2] border-l-[#008069]"
              }`}
            >
              <div className="w-11 h-11 rounded-full shrink-0 flex items-center justify-center bg-[#008069] text-white relative">
                <UserCheck className="w-5 h-5" />
                <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-white text-[#008069] border border-emerald-200 flex items-center justify-center ring-1 ring-white">
                  <Pin className="w-2.5 h-2.5" />
                </span>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[14px] font-semibold tracking-[-0.015em] text-[#111b21] truncate">
                      MY LEADS
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#e8f5f0] text-[#008069] text-[11px] font-semibold border border-emerald-200 shrink-0">
                      Pinned
                    </span>
                  </div>
                  {myLeadsLatestAt && (
                    <span
                      suppressHydrationWarning
                      className="text-[11px] tabular-nums shrink-0 text-[#008069] font-semibold"
                    >
                      {formatThreadTimeIst(myLeadsLatestAt, nowMs || serverNowMs)}
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 mt-0.5">
                  <p className="text-[12.5px] leading-snug text-[#54656f] truncate min-w-0">
                    {myLeadsPreview ||
                      (myLeadsCount > 0
                        ? `${myLeadsCount} assigned ${myLeadsCount === 1 ? "lead" : "leads"} ready`
                        : "Tap to view your assigned leads")}
                  </p>
                  {(myLeadsPendingCount > 0 || myLeadsCount > 0) && (
                    <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#008069] text-white text-[11px] font-bold tabular-nums flex items-center justify-center shrink-0">
                      {myLeadsPendingCount > 0 ? myLeadsPendingCount : myLeadsCount}
                    </span>
                  )}
                </div>
              </div>
            </button>
          )}

          {filteredThreads.length > 0 && (
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const t = filteredThreads[virtualRow.index];
                if (!t) return null;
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
                  >
                    <ThreadRow
                      t={t}
                      rowIndex={virtualRow.index}
                      active={t.id === selectedId}
                      bulkMode={bulkMode}
                      isBulkChecked={selectedThreadIdSet.has(t.id)}
                      hasThreadCallback={callbackSet.has(t.id)}
                      hasThreadTask={taskSet.has(t.id)}
                      hasUnreadMention={mentionSet.has(t.id)}
                      nowMs={nowMs}
                      serverNowMs={serverNowMs}
                      onPrefetch={onPrefetch}
                      onSelect={onSelect}
                      onToggleBulk={onToggleBulk}
                      onTogglePin={onTogglePin}
                      onOptionKeyDown={handleOptionKeyDown}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {filteredThreads.length === 0 && (
        <div className="p-6 text-center text-xs text-[#667781] space-y-2.5">
          <p>
            {audienceTab === "STAFF_ADMIN"
              ? "No staff or admin chats match."
              : "No customer chats match this filter."}
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setTeamFilter("ALL");
                setStaffFilter("ALL");
                setSearchQuery("");
                const resetFilter = canUseChatFilters ? "ALL" : "MINE";
                if (onSelectQuickFilter) {
                  onSelectQuickFilter(resetFilter);
                } else {
                  setQuickFilter(resetFilter);
                }
              }}
              className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
            >
              Clear filters
            </button>
          )}
        </div>
      )}
    </div>
  );
}
