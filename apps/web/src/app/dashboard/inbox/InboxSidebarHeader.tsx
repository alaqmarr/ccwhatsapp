"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  CheckSquare,
  MoreVertical,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import { WhatsAppLogoIcon } from "@cc/ui";
import type { StaffOption, TeamOption } from "@/lib/inbox-server-data";
import { type InboxQuickFilter, useInboxStore } from "@/lib/inbox-store";

const STAFF_PILLS_FULL = [
  { key: "ALL", label: "All" },
  { key: "UNREAD", label: "Unread" },
  { key: "ACTIVE", label: "Open" },
  { key: "RESOLVED", label: "Done" },
] as const;

const CUSTOMER_PILLS_FULL = [
  { key: "ALL", label: "All" },
  { key: "MINE", label: "Mine" },
  { key: "NEEDS_REPLY", label: "Needs Reply" },
  { key: "UNREAD", label: "Unread" },
  { key: "EXPIRING_SOON", label: "Expiring" },
  { key: "ACTIVE", label: "Open" },
  { key: "RESOLVED", label: "Done" },
] as const;

const STAFF_PILLS_BASIC = [
  { key: "ALL", label: "All" },
  { key: "UNREAD", label: "Unread" },
] as const;

const CUSTOMER_PILLS_BASIC = [
  { key: "MINE", label: "Mine" },
  { key: "NEEDS_REPLY", label: "Needs Reply" },
  { key: "UNREAD", label: "Unread" },
  { key: "EXPIRING_SOON", label: "Expiring" },
] as const;

export const InboxSidebarHeader = React.memo(function InboxSidebarHeader({
  customerThreadsCount,
  customerUnreadCount,
  staffAdminCount,
  staffAdminUnreadCount,
  waitingThreadsCount,
  acrioThreadsCount,
  leadAssignedCount,
  refreshingThreads,
  isAdminOrSuperadmin,
  canUseChatFilters,
  staffList,
  teams,
  onRefreshThreads,
  onOpenNewChat,
  onSelectQuickFilter,
}: {
  customerThreadsCount: number;
  customerUnreadCount: number;
  staffAdminCount: number;
  staffAdminUnreadCount: number;
  waitingThreadsCount: number;
  acrioThreadsCount: number;
  leadAssignedCount: number;
  refreshingThreads: boolean;
  isAdminOrSuperadmin: boolean;
  canUseChatFilters: boolean;
  staffList: StaffOption[];
  teams: TeamOption[];
  onRefreshThreads: () => void;
  onOpenNewChat: () => void;
  onSelectQuickFilter?: (nextFilter: InboxQuickFilter) => void;
}) {
  const audienceTab = useInboxStore((s) => s.audienceTab);
  const setAudienceTab = useInboxStore((s) => s.setAudienceTab);
  const quickFilter = useInboxStore((s) => s.quickFilter);
  const setQuickFilter = useInboxStore((s) => s.setQuickFilter);
  const teamFilter = useInboxStore((s) => s.teamFilter);
  const setTeamFilter = useInboxStore((s) => s.setTeamFilter);
  const staffFilter = useInboxStore((s) => s.staffFilter);
  const setStaffFilter = useInboxStore((s) => s.setStaffFilter);
  const searchQuery = useInboxStore((s) => s.searchQuery);
  const setSearchQuery = useInboxStore((s) => s.setSearchQuery);
  const bulkMode = useInboxStore((s) => s.bulkMode);
  const setBulkMode = useInboxStore((s) => s.setBulkMode);
  const setSelectedThreadIds = useInboxStore((s) => s.setSelectedThreadIds);

  const applyQuickFilter = (next: InboxQuickFilter) => {
    if (onSelectQuickFilter) {
      onSelectQuickFilter(next);
    } else {
      setQuickFilter(next);
    }
  };

  const [showFiltersPanel, setShowFiltersPanel] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const activeFilterButtonRef = useRef<HTMLButtonElement | null>(null);

  const hasExtraFilterActive =
    staffFilter !== "ALL" ||
    teamFilter !== "ALL" ||
    quickFilter === "ACRIO" ||
    quickFilter === "LEAD_ASSIGNED" ||
    quickFilter === "WAITING";

  useEffect(() => {
    const el = activeFilterButtonRef.current;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
    }
  }, [quickFilter]);

  useEffect(() => {
    if (!showMenu && !showFiltersPanel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowMenu(false);
        setShowFiltersPanel(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showMenu, showFiltersPanel]);

  return (
    <>
      <div className="h-12 lg:h-[60px] px-3 lg:px-3.5 bg-white lg:bg-[#f0f2f5] border-b border-[#d1d7db] flex items-center justify-between gap-2 shrink-0">
        <h1 className="font-display text-base lg:text-[19px] font-semibold tracking-[-0.025em] text-[#111b21] truncate">
          Chats
        </h1>

        <div className="flex items-center gap-1 shrink-0 relative">
          <button
            type="button"
            onClick={onOpenNewChat}
            title="Start a new WhatsApp chat"
            className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-8 cursor-pointer whitespace-nowrap"
          >
            <WhatsAppLogoIcon className="w-3.5 h-3.5" />
            <span>New</span>
          </button>

          {canUseChatFilters && (
            <button
              type="button"
              onClick={() => setShowFiltersPanel((v) => !v)}
              title="Filter by staff, team, or status"
              aria-label="Filter chats"
              aria-expanded={showFiltersPanel}
              className={`cc-press min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:w-9 sm:h-9 rounded-full inline-flex items-center justify-center cursor-pointer relative transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35 ${
                showFiltersPanel || hasExtraFilterActive
                  ? "bg-[#e8f5f0] text-[#008069]"
                  : "hover:bg-[#e9edef] text-[#54656f]"
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              {hasExtraFilterActive && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#008069]" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowMenu((v) => !v)}
            title="More options"
            aria-label="More chat list options"
            aria-expanded={showMenu}
            className="cc-press min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:w-9 sm:h-9 rounded-full inline-flex items-center justify-center hover:bg-[#e9edef] text-[#54656f] cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {showMenu && (
            <>
              <div
                aria-hidden="true"
                className="fixed inset-0 z-30"
                onClick={() => setShowMenu(false)}
              />
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Chat list options"
                style={{ ["--transform-origin" as string]: "top right" }}
                className="cc-popover-in absolute right-0 top-full mt-1.5 w-56 max-w-[calc(100vw-1rem)] rounded-2xl bg-white border border-neutral-200/80 shadow-xl p-1.5 z-40 text-xs space-y-0.5"
              >
                <div className="flex items-center justify-between px-2.5 py-1 border-b border-neutral-100 mb-0.5">
                  <span className="text-[11px] font-semibold text-neutral-600">
                    Chat list options
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowMenu(false)}
                    aria-label="Close chat list options"
                    className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1 rounded-md text-neutral-500 hover:bg-neutral-100 inline-flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowMenu(false);
                    onRefreshThreads();
                  }}
                  className="cc-press w-full text-left px-2.5 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-[#54656f] ${
                      refreshingThreads ? "animate-spin" : ""
                    }`}
                  />
                  <span>Refresh chats</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowMenu(false);
                    setBulkMode((prev) => !prev);
                    setSelectedThreadIds([]);
                  }}
                  className="cc-press w-full text-left px-2.5 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21] cursor-pointer"
                >
                  <CheckSquare className="w-3.5 h-3.5 text-[#54656f]" />
                  <span>{bulkMode ? "Exit multi-select" : "Select multiple chats"}</span>
                </button>
                <Link
                  href="/dashboard/teams"
                  onClick={() => setShowMenu(false)}
                  className="cc-press w-full text-left px-2.5 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21]"
                >
                  <Users className="w-3.5 h-3.5 text-[#54656f]" />
                  <span>Teams</span>
                </Link>
                <Link
                  href="/dashboard/analytics"
                  onClick={() => setShowMenu(false)}
                  className="cc-press w-full text-left px-2.5 py-2 rounded-[10px] hover:bg-[#f0f2f5] flex items-center gap-2.5 text-[#111b21]"
                >
                  <BarChart3 className="w-3.5 h-3.5 text-[#54656f]" />
                  <span>Reports</span>
                </Link>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="px-3 py-2 bg-white border-b border-[#e9edef] space-y-2 shrink-0 relative">
        {refreshingThreads && (
          <div
            aria-hidden="true"
            className="cc-progress-indeterminate absolute top-0 left-0 right-0"
          />
        )}

        {(canUseChatFilters || isAdminOrSuperadmin || staffAdminCount > 0) && (
          <div
            role="tablist"
            aria-label="Chat inbox views"
            className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#f0f2f5] border border-[#e3e7eb]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={audienceTab === "CUSTOMERS"}
              onClick={() => {
                setAudienceTab("CUSTOMERS");
                if (!canUseChatFilters && quickFilter !== "MINE") {
                  setQuickFilter("MINE");
                }
              }}
              className={`cc-press flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer min-w-0 ${
                audienceTab === "CUSTOMERS"
                  ? "bg-white text-[#111b21] shadow-2xs"
                  : "text-[#54656f] hover:text-[#111b21]"
              }`}
            >
              <span className="truncate">Customers</span>
              {customerUnreadCount > 0 ? (
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#008069] text-white text-[11px] font-bold tabular-nums inline-flex items-center justify-center shrink-0">
                  {customerUnreadCount > 99 ? "99+" : customerUnreadCount}
                </span>
              ) : (
                <span className="text-[11px] font-medium tabular-nums text-[#667781] shrink-0">
                  ({customerThreadsCount})
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={audienceTab === "STAFF_ADMIN"}
              onClick={() => {
                setAudienceTab("STAFF_ADMIN");
                if (!["ALL", "UNREAD", "ACTIVE", "RESOLVED"].includes(quickFilter)) {
                  setQuickFilter("ALL");
                }
              }}
              className={`cc-press flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer min-w-0 ${
                audienceTab === "STAFF_ADMIN"
                  ? "bg-white text-[#111b21] shadow-2xs"
                  : "text-[#54656f] hover:text-[#111b21]"
              }`}
            >
              <span className="truncate">Staff &amp; Admin</span>
              {staffAdminUnreadCount > 0 ? (
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#008069] text-white text-[11px] font-bold tabular-nums inline-flex items-center justify-center shrink-0">
                  {staffAdminUnreadCount > 99 ? "99+" : staffAdminUnreadCount}
                </span>
              ) : (
                <span className="text-[11px] font-medium tabular-nums text-[#667781] shrink-0">
                  ({staffAdminCount})
                </span>
              )}
            </button>
          </div>
        )}

        <div className="relative">
          <Search className="w-4 h-4 text-[#54656f] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search chats by name, phone, or message"
            placeholder="Search name, phone, or message"
            className="w-full pl-9 pr-10 sm:pr-8 py-2 rounded-full bg-[#f0f2f5] text-[13px] text-[#111b21] placeholder:text-[#667781] focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#008069]/35 transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-0.5 sm:right-2 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1 rounded-full text-[#667781] hover:bg-neutral-200/70 inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto cc-no-scrollbar -mx-3 px-3 sm:mx-0 sm:px-0 pb-0.5">
          {(canUseChatFilters
            ? audienceTab === "STAFF_ADMIN"
              ? STAFF_PILLS_FULL
              : CUSTOMER_PILLS_FULL
            : audienceTab === "STAFF_ADMIN"
            ? STAFF_PILLS_BASIC
            : CUSTOMER_PILLS_BASIC
          ).map((pill) => {
            const active = quickFilter === pill.key;
            return (
              <button
                key={pill.key}
                ref={active ? activeFilterButtonRef : undefined}
                type="button"
                aria-pressed={active}
                onClick={() => applyQuickFilter(pill.key)}
                className={`cc-press cc-btn cc-btn-sm min-h-[36px] sm:min-h-[28px] px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  active
                    ? "bg-[#e8f5f0] text-[#008069] border border-[#008069]/30 font-semibold"
                    : "bg-[#f0f2f5] text-[#54656f] border border-transparent hover:bg-[#e9edef]"
                }`}
              >
                <span>{pill.label}</span>
              </button>
            );
          })}
        </div>

        {canUseChatFilters && showFiltersPanel && (
          <>
            <div
              aria-hidden="true"
              className="fixed inset-0 z-30"
              onClick={() => setShowFiltersPanel(false)}
            />
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Filter chats"
              className="relative z-40 rounded-xl bg-neutral-50 border border-[#d1d7db]/80 p-2.5 space-y-2 cc-page-in shadow-md"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-neutral-700">
                  Filter chats
                </span>
                <button
                  type="button"
                  onClick={() => setShowFiltersPanel(false)}
                  aria-label="Close filters"
                  className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1 rounded-md text-neutral-500 hover:bg-neutral-200 inline-flex items-center justify-center cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {(canUseChatFilters || isAdminOrSuperadmin || teams.length > 0) && (
                <div className="grid grid-cols-2 gap-2">
                  {(canUseChatFilters || isAdminOrSuperadmin) && (
                    <select
                      aria-label="Filter by staff member"
                      value={staffFilter}
                      onChange={(e) => {
                        const val = e.target.value;
                        setStaffFilter(val);
                        if (val !== "ALL" && quickFilter === "MINE") {
                          setQuickFilter("ACTIVE");
                        }
                      }}
                      className={`w-full min-w-0 px-2.5 py-1.5 rounded-lg bg-white text-xs font-medium text-[#111b21] border border-[#dfe3e7] focus:border-[#008069] focus:outline-none focus:ring-2 focus:ring-[#008069]/35 ${
                        teams.length === 0 ? "col-span-2" : ""
                      }`}
                    >
                      <option value="ALL">All Staff</option>
                      <option value="ACRIO">Auto-reply (ACRIO)</option>
                      {staffList.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.name}
                        </option>
                      ))}
                    </select>
                  )}

                  {teams.length > 0 && (
                    <select
                      aria-label="Filter by team"
                      value={teamFilter}
                      onChange={(e) => setTeamFilter(e.target.value)}
                      className={`w-full min-w-0 px-2.5 py-1.5 rounded-lg bg-white text-xs font-medium text-[#111b21] border border-[#dfe3e7] focus:border-[#008069] focus:outline-none focus:ring-2 focus:ring-[#008069]/35 ${
                        !canUseChatFilters && !isAdminOrSuperadmin ? "col-span-2" : ""
                      }`}
                    >
                      <option value="ALL">All Teams</option>
                      {teams.map((tm) => (
                        <option key={tm.id} value={tm.id}>
                          {tm.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    {
                      key: "ACRIO",
                      label:
                        acrioThreadsCount > 0
                          ? `Auto-reply (${acrioThreadsCount})`
                          : "Auto-reply",
                    },
                    {
                      key: "LEAD_ASSIGNED",
                      label:
                        leadAssignedCount > 0
                          ? `Assigned (${leadAssignedCount})`
                          : "Assigned",
                    },
                    {
                      key: "WAITING",
                      label:
                        waitingThreadsCount > 0
                          ? `Unreplied (${waitingThreadsCount})`
                          : "Unreplied",
                    },
                  ] as const
                ).map((pill) => {
                  const active = quickFilter === pill.key;
                  return (
                    <button
                      key={pill.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => applyQuickFilter(pill.key)}
                      className={`cc-press cc-btn cc-btn-sm min-h-[36px] sm:min-h-[28px] px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                        active
                          ? "bg-[#e8f5f0] text-[#008069] border border-[#008069]/30 font-semibold"
                          : "bg-white text-[#54656f] border border-[#e5e9ec] hover:bg-[#f0f2f5]"
                      }`}
                    >
                      <span>{pill.label}</span>
                    </button>
                  );
                })}

                {hasExtraFilterActive && (
                  <button
                    type="button"
                    onClick={() => {
                      setStaffFilter("ALL");
                      setTeamFilter("ALL");
                      applyQuickFilter(canUseChatFilters ? "ALL" : "MINE");
                    }}
                    className="ml-auto text-[11px] font-semibold text-[#008069] hover:underline cursor-pointer"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
});
