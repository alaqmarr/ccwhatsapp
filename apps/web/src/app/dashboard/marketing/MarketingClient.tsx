"use client";

import React, { useCallback, useState } from "react";
import { useUrlParamState } from "@/lib/url-state";
import dynamic from "next/dynamic";
import Link from "next/link";
import { FileText, RefreshCw, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { ConfirmDialog } from "@cc/ui";
import type { MarketingInitialPayload } from "./types";
import { useMarketingWorkspace } from "./hooks/useMarketingWorkspace";
import { CampaignStats } from "./components/CampaignStats";
import { BroadcastComposer } from "./components/BroadcastComposer";
import { CampaignList } from "./components/CampaignList";
import { MarketingListsTab } from "./components/MarketingListsTab";
import { ShortLinksPanel } from "./components/ShortLinksPanel";

const BroadcastQueueSettingsPanel = dynamic(
  () =>
    import("./components/BroadcastQueueSettingsPanel").then(
      (m) => m.BroadcastQueueSettingsPanel
    ),
  { ssr: false }
);

const RecipientQueueModal = dynamic(
  () =>
    import("./components/RecipientQueueModal").then(
      (m) => m.RecipientQueueModal
    ),
  { ssr: false }
);

export function MarketingClient({
  initialData,
}: {
  initialData?: MarketingInitialPayload;
}) {
  const ws = useMarketingWorkspace(initialData);
  const {
    refreshAll,
    handleSaveSafetySettings,
    setInspectBroadcast,
    setPendingCancelBroadcast,
    refetchRecipients,
  } = ws;
  const [showSafetyPanel, setShowSafetyPanel] = useState<boolean>(false);

  useUrlParamState(
    "panel",
    showSafetyPanel ? "safety" : null,
    useCallback((next) => setShowSafetyPanel(next === "safety"), []),
    { mode: "push", closeMode: "replace", skipInitialSync: true }
  );

  const handleRetryRefresh = useCallback(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleCloseSafety = useCallback(() => {
    setShowSafetyPanel(false);
  }, []);

  const handleCloseRecipients = useCallback(() => {
    setInspectBroadcast(null);
  }, [setInspectBroadcast]);

  const handleRefreshRecipients = useCallback(() => {
    void refetchRecipients();
  }, [refetchRecipients]);

  const onSubmitSafety = useCallback(
    async (
      draft: Parameters<typeof handleSaveSafetySettings>[0],
      e: React.FormEvent
    ) => {
      const ok = await handleSaveSafetySettings(draft, e);
      if (ok) {
        setShowSafetyPanel(false);
      }
    },
    [handleSaveSafetySettings]
  );

  return (
    <div className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-200 pb-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-900 flex items-center gap-2.5">
            <ShieldCheck className="w-6 h-6 text-[#00a884] shrink-0" />
            <span>Broadcasts &amp; Short Links</span>
          </h1>
          <p className="text-[13.5px] leading-relaxed text-neutral-500 mt-1">
            Send WhatsApp broadcasts safely one customer at a time and share clean ccapl.cc product links.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {ws.canManageTemplates && (
            <Link
              href="/dashboard/templates"
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8"
            >
              <FileText className="w-3.5 h-3.5 text-[#00a884]" />
              <span>Open Templates Studio</span>
            </Link>
          )}
          {ws.canSendBroadcasts && (
            <button
              type="button"
              onClick={() => setShowSafetyPanel((v) => !v)}
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Anti-Spam Safety Limits</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void ws.refreshAll()}
            disabled={ws.refreshing}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${ws.refreshing ? "animate-spin" : ""}`}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {ws.feedback && (
        <div
          role="status"
          aria-live="polite"
          className="px-3.5 py-2.5 rounded-md bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-800"
        >
          {ws.feedback}
        </div>
      )}
      {ws.errorMsg && (
        <div
          role="alert"
          className="px-3.5 py-2.5 rounded-md bg-red-50 border border-red-200 text-xs font-medium text-red-700"
        >
          {ws.errorMsg}
        </div>
      )}

      <CampaignStats
        initialLoading={ws.initialLoading}
        loadError={ws.loadError}
        refreshing={ws.refreshing}
        broadcasts={ws.broadcasts}
        approvedTemplates={ws.approvedTemplates}
        lists={ws.lists}
        customLinks={ws.customLinks}
        safetySettings={ws.queueSettings}
        onRetry={handleRetryRefresh}
      />

      {showSafetyPanel && ws.canSendBroadcasts && (
        <BroadcastQueueSettingsPanel
          safetySettings={ws.queueSettings}
          savingSafety={ws.savingSafety}
          onClose={handleCloseSafety}
          onSubmit={onSubmitSafety}
        />
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <BroadcastComposer
          initialLoading={ws.initialLoading}
          loadError={ws.loadError}
          refreshing={ws.refreshing}
          canManageTemplates={ws.canManageTemplates}
          canSendBroadcasts={ws.canSendBroadcasts}
          lists={ws.lists}
          templates={ws.templates}
          approvedTemplates={ws.approvedTemplates}
          queueSettings={ws.queueSettings}
          launching={ws.launching}
          onRetry={handleRetryRefresh}
          onSubmit={ws.handleLaunchBroadcast}
        />

        <CampaignList
          initialLoading={ws.initialLoading}
          loadError={ws.loadError}
          refreshing={ws.refreshing}
          hasActiveQueue={ws.hasActiveQueue}
          broadcasts={ws.broadcasts}
          canSendBroadcasts={ws.canSendBroadcasts}
          busyCampaignId={ws.busyCampaignId}
          onRetry={handleRetryRefresh}
          onInspect={setInspectBroadcast}
          onCampaignControl={ws.handleCampaignControl}
          onRequestCancelBroadcast={setPendingCancelBroadcast}
        />
      </div>

      <MarketingListsTab
        initialLoading={ws.initialLoading}
        loadError={ws.loadError}
        refreshing={ws.refreshing}
        canSendBroadcasts={ws.canSendBroadcasts}
        lists={ws.lists}
        onRetry={handleRetryRefresh}
        onFlashMessage={ws.flashMessage}
        onOverviewChanged={ws.invalidateOverview}
        onDeleteList={ws.handleDeleteList}
      />

      <ShortLinksPanel
        initialLoading={ws.initialLoading}
        loadError={ws.loadError}
        refreshing={ws.refreshing}
        customLinks={ws.customLinks}
        syncingCatalogLinks={ws.syncingCatalogLinks}
        onRetry={handleRetryRefresh}
        onCreateLink={ws.handleCreateLink}
        onSyncProductLinks={ws.handleSyncProductLinks}
      />

      {ws.inspectBroadcast && (
        <RecipientQueueModal
          inspectBroadcast={ws.inspectBroadcast}
          recipientRows={ws.recipientRows}
          recipientsLoading={ws.recipientsLoading}
          recipientsError={ws.recipientsError}
          onRefresh={handleRefreshRecipients}
          onClose={handleCloseRecipients}
        />
      )}

      <ConfirmDialog
        open={Boolean(ws.pendingCancelBroadcast)}
        title="Cancel remaining broadcast messages?"
        description={`This will stop "${ws.pendingCancelBroadcast?.name ?? ""}" and cancel ${ws.pendingCancelBroadcast?.queuedCount ?? 0} remaining queued message(s). Messages already sent will not be affected.`}
        confirmLabel="Cancel Remaining"
        destructive
        holdToConfirm
        busy={Boolean(
          ws.pendingCancelBroadcast &&
            ws.busyCampaignId === ws.pendingCancelBroadcast.id
        )}
        onConfirm={() => void ws.confirmCancelBroadcast()}
        onCancel={() => ws.setPendingCancelBroadcast(null)}
      />

      <ConfirmDialog
        open={Boolean(ws.pendingDeleteList)}
        title={`Remove customer list "${ws.pendingDeleteList?.name ?? ""}"?`}
        description="This removes the saved customer list. Existing customer contacts remain safely in your directory."
        confirmLabel="Remove List"
        destructive
        holdToConfirm
        busy={ws.deletingList}
        onConfirm={() => void ws.confirmDeleteList()}
        onCancel={() => ws.setPendingDeleteList(null)}
      />
    </div>
  );
}
