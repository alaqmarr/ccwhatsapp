"use client";

import React, { useEffect, useState } from "react";
import { Bell, X } from "lucide-react";
import { ConfirmDialog } from "@cc/ui";
import type { InboxAudienceTab, InboxMobilePane, InboxQuickFilter } from "@/lib/inbox-store";
import type {
  ConversationSummary,
  StaffOption,
  TeamOption,
} from "@/lib/inbox-server-data";
import {
  dismissChromeNotificationBanner,
  dispatchChromeNotification,
  getBrowserNotificationPreferences,
  requestChromeNotificationPermission,
} from "@/lib/browser-notifications";
import { InboxSidebarHeader } from "./InboxSidebarHeader";
import { ThreadListPane } from "./ThreadListPane";

export const InboxSidebarPane = React.memo(function InboxSidebarPane({
  mobilePane,
  audienceTab,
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
  isMyLeadsSelected,
  myLeadsCount,
  myLeadsPendingCount,
  myLeadsPreview,
  myLeadsLatestAt,
  onSelectMyLeads,
  onPrefetch,
  onSelect,
  onToggleBulk,
  onTogglePin,
  bulkBusy,
  onBulkAssignToMe,
  onBulkResolveSelected,
}: {
  mobilePane: InboxMobilePane;
  audienceTab: InboxAudienceTab;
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
  isMyLeadsSelected: boolean;
  myLeadsCount: number;
  myLeadsPendingCount: number;
  myLeadsPreview: string;
  myLeadsLatestAt: string | null;
  onSelectMyLeads: () => void;
  onPrefetch: (convId: string) => void;
  onSelect: (convId: string) => void;
  onToggleBulk: (convId: string, ev?: React.MouseEvent) => void;
  onTogglePin: (convId: string, nextPinned: boolean) => void;
  bulkBusy: boolean;
  onBulkAssignToMe: () => void;
  onBulkResolveSelected: () => Promise<boolean | void> | boolean | void;
}) {
  const [showNotifPrompt, setShowNotifPrompt] = useState(false);
  const [confirmBulkResolve, setConfirmBulkResolve] = useState(false);

  useEffect(() => {
    const sync = () => {
      const prefs = getBrowserNotificationPreferences();
      setShowNotifPrompt(
        prefs.supported && prefs.permission === "default" && !prefs.bannerDismissed
      );
    };
    sync();
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, []);

  return (
    <div
      className={`${
        mobilePane === "LIST" ? "flex w-full min-w-0" : "hidden"
      } lg:flex lg:w-[340px] xl:w-[375px] shrink-0 border-r border-[#d1d7db] flex-col bg-white relative`}
    >
      <InboxSidebarHeader
        customerThreadsCount={customerThreadsCount}
        customerUnreadCount={customerUnreadCount}
        staffAdminCount={staffAdminCount}
        staffAdminUnreadCount={staffAdminUnreadCount}
        waitingThreadsCount={waitingThreadsCount}
        acrioThreadsCount={acrioThreadsCount}
        leadAssignedCount={leadAssignedCount}
        refreshingThreads={refreshingThreads}
        isAdminOrSuperadmin={isAdminOrSuperadmin}
        canUseChatFilters={canUseChatFilters}
        staffList={staffList}
        teams={teams}
        onRefreshThreads={onRefreshThreads}
        onOpenNewChat={onOpenNewChat}
        onSelectQuickFilter={onSelectQuickFilter}
      />

      {showNotifPrompt && (
        <div className="px-3 py-2 bg-[#e8f5f0] border-b border-emerald-200 flex items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-6 h-6 rounded-full bg-[#008069] text-white flex items-center justify-center shrink-0">
              <Bell className="w-3.5 h-3.5" />
            </span>
            <span className="text-[#111b21] font-medium truncate">
              Turn on desktop alerts for new messages
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={async () => {
                const res = await requestChromeNotificationPermission();
                setShowNotifPrompt(false);
                if (res === "granted") {
                  await dispatchChromeNotification({
                    title: "Classic Concepts WhatsApp",
                    body: "Desktop notifications are active for new customer messages.",
                    tag: "cc-notif-enabled",
                    dedupKey: `enabled:${Date.now()}`,
                  });
                }
              }}
              className="px-2.5 py-1 rounded-md bg-[#008069] hover:bg-[#006b57] text-white text-[11px] font-semibold cursor-pointer"
            >
              Turn on
            </button>
            <button
              type="button"
              onClick={() => {
                dismissChromeNotificationBanner();
                setShowNotifPrompt(false);
              }}
              aria-label="Dismiss notification prompt"
              className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded text-[#008069] hover:bg-emerald-100 inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      <ThreadListPane
        audienceTab={audienceTab}
        canUseChatFilters={canUseChatFilters}
        filteredThreads={filteredThreads}
        selectedId={selectedId}
        bulkMode={bulkMode}
        selectedThreadIds={selectedThreadIds}
        callbackConvIds={callbackConvIds}
        taskConvIds={taskConvIds}
        unreadMentionConvIds={unreadMentionConvIds}
        nowMs={nowMs}
        serverNowMs={serverNowMs}
        threadsError={threadsError}
        refreshingThreads={refreshingThreads}
        isMyLeadsSelected={isMyLeadsSelected}
        myLeadsCount={myLeadsCount}
        myLeadsPendingCount={myLeadsPendingCount}
        myLeadsPreview={myLeadsPreview}
        myLeadsLatestAt={myLeadsLatestAt}
        onSelectMyLeads={onSelectMyLeads}
        onRetryRefresh={onRefreshThreads}
        onPrefetch={onPrefetch}
        onSelect={onSelect}
        onToggleBulk={onToggleBulk}
        onTogglePin={onTogglePin}
        onSelectQuickFilter={onSelectQuickFilter}
      />

      {bulkMode && selectedThreadIds.length > 0 && (
        <div className="border-t border-[#d1d7db] bg-neutral-900 text-white px-3 py-2.5 flex items-center justify-between gap-2 shrink-0">
          <span className="text-xs font-semibold">
            {selectedThreadIds.length} selected
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={onBulkAssignToMe}
              className="px-2.5 py-1 rounded bg-white/15 hover:bg-white/25 text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              Assign to Me
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => setConfirmBulkResolve(true)}
              className="px-2.5 py-1 rounded bg-[#008069] hover:bg-[#006b57] text-[11px] font-semibold cursor-pointer disabled:opacity-50"
            >
              Resolve
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmBulkResolve}
        title="Mark selected chats as done?"
        description={`This will resolve ${selectedThreadIds.length} selected ${
          selectedThreadIds.length === 1 ? "chat" : "chats"
        } and move them to Done. You can reopen them if the customer messages again.`}
        confirmLabel="Resolve"
        busy={bulkBusy}
        onCancel={() => {
          if (!bulkBusy) setConfirmBulkResolve(false);
        }}
        onConfirm={async () => {
          const ok = await onBulkResolveSelected();
          if (ok !== false) {
            setConfirmBulkResolve(false);
          }
        }}
      />
    </div>
  );
});
