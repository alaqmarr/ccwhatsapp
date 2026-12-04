"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  CheckSquare,
  MoreVertical,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import { WhatsAppLogoIcon } from "@cc/ui";
import type { StaffOption, TeamOption } from "@/lib/inbox-server-data";
import { useInboxStore } from "@/lib/inbox-store";

export function InboxSidebarHeader({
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
}: {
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
}) {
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

  return (
    <>
      <div className="h-[60px] px-3.5 bg-[#f0f2f5] border-b border-[#d1d7db] flex items-center justify-between gap-2 shrink-0">
        <h1 className="font-display text-[19px] font-bold tracking-[-0.025em] text-[#111b21] truncate">
          Chats
        </h1>

        <div className="flex items-center gap-1 shrink-0 relative">
          <button
            type="button"
            onClick={onOpenNewChat}
            title="Start a new WhatsApp chat"
            className="cc-press cc-pill bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <WhatsAppLogoIcon className="w-3.5 h-3.5" />
            <Plus className="w-3 h-3 -ml-0.5" />
            <span>New</span>
          </button>

          {canUseChatFilters && (
            <button
              type="button"
              onClick={() => setShowFiltersPanel((v) => !v)}
              title="Filter by staff, team, or status"
              aria-label="Filter chats"
              className={`cc-press w-9 h-9 rounded-full inline-flex items-center justify-center cursor-pointer relative transition-colors ${
                showFiltersPanel || hasExtraFilterActive
                  ? "bg-[#e7fce3] text-[#008069]"
                  : "hover:bg-[#e9edef] text-[#54656f]"
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              {hasExtraFilterActive && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#00a884]" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowMenu((v) => !v)}
            title="More options"
            aria-label="More chat list options"
            className="cc-press w-9 h-9 rounded-full inline-flex items-center justify-center hover:bg-[#e9edef] text-[#54656f] cursor-pointer transition-colors"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {showMenu && (
            <>
              <div
                className="fixed inset-0 z-30"
                onClick={() => setShowMenu(false)}
              />
              <div
                style={{ ["--transform-origin" as string]: "top right" }}
                className="cc-popover-in absolute right-0 top-full mt-1.5 w-52 rounded-2xl bg-white border border-neutral-200/80 p-1.5 z-40 text-xs space-y-0.5"
              >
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
        <div className="relative">
          <Search className="w-4 h-4 text-[#54656f] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search name, phone, or message"
            className="w-full pl-9 pr-8 py-2 rounded-full bg-[#f0f2f5] text-[13px] text-[#111b21] placeholder:text-[#667781] focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#00a884]/40 transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#667781] hover:bg-neutral-200/70 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {canUseChatFilters && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {(
              [
                { key: "ALL", label: "All" },
                { key: "MINE", label: "Mine" },
                { key: "UNREAD", label: "Unread" },
                { key: "ACTIVE", label: "Open" },
                { key: "RESOLVED", label: "Done" },
              ] as const
            ).map((pill) => {
              const active = quickFilter === pill.key;
              return (
                <button
                  key={pill.key}
                  ref={active ? activeFilterButtonRef : undefined}
                  type="button"
                  onClick={() => setQuickFilter(pill.key)}
                  className={`cc-press cc-pill cc-pill-sm text-[12px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    active
                      ? "bg-[#e7fce3] text-[#008069] font-semibold"
                      : "bg-[#f0f2f5] text-[#54656f] hover:bg-[#e9edef]"
                  }`}
                >
                  <span>{pill.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {canUseChatFilters && showFiltersPanel && (
          <div className="rounded-xl bg-[#f7f8fa] border border-[#e5e9ec] p-2.5 space-y-2 cc-page-in">
            {(canUseChatFilters || isAdminOrSuperadmin || teams.length > 0) && (
              <div className="grid grid-cols-2 gap-2">
                {(canUseChatFilters || isAdminOrSuperadmin) && (
                  <select
                    value={staffFilter}
                    onChange={(e) => {
                      const val = e.target.value;
                      setStaffFilter(val);
                      if (val !== "ALL" && quickFilter === "MINE") {
                        setQuickFilter("ACTIVE");
                      }
                    }}
                    className={`w-full min-w-0 px-2.5 py-1.5 rounded-lg bg-white text-xs font-medium text-[#111b21] border border-[#dfe3e7] focus:border-[#00a884] focus:outline-none ${
                      teams.length === 0 ? "col-span-2" : ""
                    }`}
                  >
                    <option value="ALL">All Staff</option>
                    <option value="ACRIO">ACRIO</option>
                    {staffList.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                )}

                {teams.length > 0 && (
                  <select
                    value={teamFilter}
                    onChange={(e) => setTeamFilter(e.target.value)}
                    className={`w-full min-w-0 px-2.5 py-1.5 rounded-lg bg-white text-xs font-medium text-[#111b21] border border-[#dfe3e7] focus:border-[#00a884] focus:outline-none ${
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
                    onClick={() => setQuickFilter(pill.key)}
                    className={`cc-press cc-pill cc-pill-sm text-[11px] font-medium cursor-pointer transition-colors ${
                      active
                        ? "bg-[#e7fce3] text-[#008069] border border-[#00a884]/30 font-semibold"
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
                    setQuickFilter("ALL");
                  }}
                  className="ml-auto text-[11px] font-semibold text-[#008069] hover:underline cursor-pointer"
                >
                  Clear filters
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
