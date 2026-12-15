"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useUrlParamState } from "@/lib/url-state";
import dynamic from "next/dynamic";
import {
  ArrowRight,
  Bot,
  Globe,
  KeyRound,
  Mail,
  Plus,
  RefreshCw,
  Users,
  X,
  Zap,
} from "lucide-react";
import { ConfirmDialog, ElementErrorState } from "@cc/ui";
import type {
  EcosystemHealth,
  EmailDispatchLog,
  SmtpSummary,
  StaffOption,
  SyncInfo,
  TeamItem,
  TeamsViewTab,
} from "./types";
import { useTeamsWorkspace } from "./hooks/useTeamsWorkspace";
import { TeamRosterPanel } from "./components/TeamRosterPanel";

const TeamMemberModal = dynamic(
  () =>
    import("./components/TeamMemberModal").then((m) => m.TeamMemberModal),
  { ssr: false }
);

const EmailDispatchPanel = dynamic(
  () =>
    import("./components/EmailDispatchPanel").then(
      (m) => m.EmailDispatchPanel
    ),
  { ssr: false }
);

const EcosystemBridgesPanel = dynamic(
  () =>
    import("./components/EmailDispatchPanel").then(
      (m) => m.EcosystemBridgesPanel
    ),
  { ssr: false }
);

export function TeamsClient({
  initialTeams,
  initialActiveStaff,
  initialCanManage,
  initialSyncInfo,
  initialCanManageSmtp,
  initialSmtpSummary,
  initialEmailLogs,
  initialEcosystemHealth,
}: {
  initialTeams: TeamItem[];
  initialActiveStaff: StaffOption[];
  initialCanManage: boolean;
  initialSyncInfo: SyncInfo;
  initialCanManageSmtp?: boolean;
  initialSmtpSummary?: SmtpSummary | null;
  initialEmailLogs?: EmailDispatchLog[];
  initialEcosystemHealth?: EcosystemHealth | null;
}) {
  const ws = useTeamsWorkspace({
    initialTeams,
    initialActiveStaff,
    initialCanManage,
    initialSyncInfo,
    initialCanManageSmtp,
    initialSmtpSummary,
    initialEmailLogs,
    initialEcosystemHealth,
  });

  const [activeView, setActiveView] = useState<TeamsViewTab>("TEAMS");
  const [showAiPanel, setShowAiPanel] = useState<boolean>(false);
  const [showNewTeamModal, setShowNewTeamModal] = useState<boolean>(false);

  const { reloadSilently, smtpSummary, reloading, ecosystemHealth } = ws;
  const attemptedTabsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (
      (activeView === "EMAIL_DISPATCH" && !smtpSummary) ||
      (activeView === "BRIDGES" && !ecosystemHealth)
    ) {
      if (!reloading && !attemptedTabsRef.current.has(activeView)) {
        attemptedTabsRef.current.add(activeView);
        void reloadSilently();
      }
    }
  }, [activeView, ecosystemHealth, reloadSilently, reloading, smtpSummary]);

  const validTeamsTab = (v: string | null): TeamsViewTab | null => {
    const up = (v || "").toUpperCase();
    return up === "TEAMS" || up === "EMAIL_DISPATCH" || up === "BRIDGES"
      ? (up as TeamsViewTab)
      : null;
  };
  useUrlParamState(
    "tab",
    activeView === "TEAMS" ? null : activeView,
    useCallback((next) => setActiveView(validTeamsTab(next) ?? "TEAMS"), []),
    { mode: "push", closeMode: "replace", skipInitialSync: true }
  );

  const activeTeamsModal: string | null = showNewTeamModal
    ? "new_team"
    : showAiPanel
    ? "ai"
    : null;
  useUrlParamState(
    "modal",
    activeTeamsModal,
    useCallback((next) => {
      setShowNewTeamModal(next === "new_team");
      setShowAiPanel(next === "ai");
    }, []),
    { mode: "push", closeMode: "replace", skipInitialSync: true }
  );

  const totalOnlineResponders = ws.activeStaff.length;

  const handleCloseAiPanel = useCallback(() => {
    setShowAiPanel(false);
  }, []);

  const handleCloseNewTeamModal = useCallback(() => {
    setShowNewTeamModal(false);
  }, []);

  return (
    <div className="w-full p-3.5 sm:p-4 lg:p-6 space-y-4 sm:space-y-5 bg-neutral-50 min-h-dvh">
      <div className="border-b border-neutral-200 pb-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-neutral-900 flex items-center gap-2.5">
              <Users className="w-6 h-6 text-[#00a884] shrink-0" />
              <span>Teams &amp; Chat Routing</span>
            </h1>
            <p className="text-xs sm:text-[13.5px] leading-relaxed text-neutral-600 mt-1">
              Manage who receives customer chats after ACRIO or website form handoff, and keep team email alerts updated.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void ws.handleRunEscalationCheckNow()}
              disabled={ws.runningEscalation}
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5 text-amber-600" />
              <span>
                {ws.runningEscalation ? "Checking..." : "Run Escalation Check"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void ws.handleRefreshCatalog()}
              disabled={ws.syncing}
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${ws.syncing ? "animate-spin" : ""}`}
              />
              <span>{ws.syncing ? "Syncing..." : "Sync Catalogs"}</span>
            </button>

            {ws.canManage && (
              <button
                type="button"
                onClick={() => setShowAiPanel((v) => !v)}
                className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5 text-[#008069]" />
                <span>
                  {ws.syncInfo?.aiConnected
                    ? "AI Assistant Ready"
                    : "Connect AI Key"}
                </span>
              </button>
            )}

            {ws.canManage && (
              <button
                type="button"
                onClick={() => setShowNewTeamModal(true)}
                className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Create Team</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div role="tablist" aria-label="Teams sections" className="flex flex-wrap items-center gap-1.5">
            {(
              [
                {
                  key: "TEAMS",
                  label: `Routing Teams (${ws.teams.length})`,
                  icon: Users,
                },
                {
                  key: "EMAIL_DISPATCH",
                  label: `Staff Email Alerts (${ws.emailLogs.length})`,
                  icon: Mail,
                },
                {
                  key: "BRIDGES",
                  label: "Website Connections",
                  icon: Globe,
                },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeView === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveView(tab.key)}
                  className={`cc-press min-h-11 sm:min-h-8 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                    active
                      ? "bg-[#008069] text-white"
                      : "bg-white border border-neutral-200 text-neutral-700 hover:bg-neutral-100"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-600">
            <span>
              Active Staff:{" "}
              <strong className="text-neutral-900 tabular-nums">
                {totalOnlineResponders}
              </strong>
            </span>
            <span>•</span>
            <span>
              Email Alerts:{" "}
              <strong
                className={
                  ws.smtpSummary?.configured
                    ? "text-emerald-700"
                    : "text-amber-700"
                }
              >
                {ws.smtpSummary?.configured ? "Active" : "Needs Setup"}
              </strong>
            </span>
          </div>
        </div>
      </div>

      {ws.toast && (
        <div
          role="status"
          aria-live="polite"
          className="bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs font-medium px-4 py-2.5 rounded-lg flex items-center justify-between"
        >
          <span>{ws.toast}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => ws.setToast("")}
            className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center rounded text-emerald-700 hover:text-emerald-950 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {ws.reloadError && (
        <ElementErrorState
          compact
          title="Could not refresh team escalation rules"
          message={ws.reloadError}
          onRetry={() => ws.reloadSilently()}
          retrying={ws.reloading}
        />
      )}

      <div className="bg-white rounded-xl border border-neutral-200 p-3.5 overflow-x-auto">
        <div className="flex items-center gap-2 min-w-max text-xs">
          <span className="px-2.5 py-1 rounded-md bg-neutral-100 text-neutral-800 font-semibold">
            1. WhatsApp / Website Form
          </span>
          <ArrowRight className="w-3.5 h-3.5 text-neutral-400" />
          <span className="px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-900 border border-emerald-200 font-semibold">
            2. Quick Button &amp; Order Status
          </span>
          <ArrowRight className="w-3.5 h-3.5 text-neutral-400" />
          <span className="px-2.5 py-1 rounded-md bg-[#e8f5f0] text-[#005c4b] border border-[#a7dfd0] font-semibold inline-flex items-center gap-1">
            <Bot className="w-3 h-3 text-[#008069]" />
            <span>3. Smart Reply Assistant</span>
          </span>
          <ArrowRight className="w-3.5 h-3.5 text-neutral-400" />
          <span className="px-2.5 py-1 rounded-md bg-amber-50 text-amber-900 border border-amber-200 font-semibold">
            4. First Responder, Backup &amp; Team Lead + Email Alert
          </span>
        </div>
      </div>

      {showAiPanel && ws.canManage && (
        <AiKeyConfigPanel
          syncInfo={ws.syncInfo}
          savingAiKey={ws.savingAiKey}
          onClose={handleCloseAiPanel}
          onSaveSharedAiKey={ws.handleSaveSharedAiKey}
        />
      )}

      {activeView === "TEAMS" && (
        <TeamRosterPanel
          teams={ws.teams}
          activeStaff={ws.activeStaff}
          canManage={ws.canManage}
          onUpdateTeamTimers={ws.handleUpdateTeamTimers}
          onDeleteTeam={ws.handleDeleteTeam}
          onAddMember={ws.handleAddMember}
          onQuickAddBulk={ws.handleQuickAddBulk}
          onRemoveMember={ws.requestRemoveMember}
          onToggleAvailability={ws.handleToggleAvailability}
          onToggleEmailAlerts={ws.handleToggleEmailAlerts}
          onUpdateCapacity={ws.handleUpdateCapacity}
        />
      )}

      {activeView === "EMAIL_DISPATCH" && (
        <EmailDispatchPanel
          canManage={ws.canManage}
          canManageSmtp={ws.canManageSmtp}
          smtpSummary={ws.smtpSummary}
          emailLogs={ws.emailLogs}
          savingSmtp={ws.savingSmtp}
          sendingTestEmail={ws.sendingTestEmail}
          onSaveSmtpConfig={ws.handleSaveSmtpConfig}
          onSendTestEmail={ws.handleSendTestEmail}
          onReload={ws.reloadSilently}
        />
      )}

      {activeView === "BRIDGES" && (
        <EcosystemBridgesPanel
          ecosystemHealth={ws.ecosystemHealth}
          syncInfo={ws.syncInfo}
        />
      )}

      {showNewTeamModal && (
        <TeamMemberModal
          creatingTeam={ws.creatingTeam}
          onClose={handleCloseNewTeamModal}
          onCreateTeam={ws.handleCreateTeam}
        />
      )}

      <ConfirmDialog
        open={Boolean(ws.pendingRemoveMember)}
        title="Remove team member from routing tier?"
        description={
          ws.pendingRemoveMember
            ? `Remove "${ws.pendingRemoveMember.staffName}" from this team's routing tier? Their active chats will remain assigned, and they can be re-added anytime.`
            : ""
        }
        confirmLabel="Remove Member"
        destructive
        holdToConfirm
        busy={ws.removingMember}
        onConfirm={() => void ws.confirmRemoveMember()}
        onCancel={() => ws.setPendingRemoveMember(null)}
      />

      <ConfirmDialog
        open={Boolean(ws.pendingDeleteTeam)}
        title={`Delete "${ws.pendingDeleteTeam?.name ?? ""}"?`}
        description="Existing customer chats and history will remain safe and unassigned."
        confirmLabel="Delete Team"
        destructive
        holdToConfirm
        busy={ws.deletingTeam}
        onConfirm={() => void ws.confirmDeleteTeam()}
        onCancel={() => ws.setPendingDeleteTeam(null)}
      />
    </div>
  );
}

const AiKeyConfigPanel = React.memo(function AiKeyConfigPanel({
  syncInfo,
  savingAiKey,
  onClose,
  onSaveSharedAiKey,
}: {
  syncInfo: SyncInfo;
  savingAiKey: boolean;
  onClose: () => void;
  onSaveSharedAiKey: (apiKey: string) => Promise<boolean>;
}) {
  const [aiKeyInput, setAiKeyInput] = useState<string>("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const ok = await onSaveSharedAiKey(aiKeyInput);
    if (ok) {
      setAiKeyInput("");
      onClose();
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="bg-white rounded-xl border border-neutral-200 p-4 space-y-3 shadow-2xs"
    >
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-neutral-900">
            Shared AI Assistant Key for ACRIO
          </h2>
          <p className="text-xs text-neutral-600 mt-0.5">
            Used for ACRIO WhatsApp replies, website form evaluation, and template drafting.{" "}
            {syncInfo?.aiConnected
              ? `Active (${syncInfo.aiMaskedKey}).`
              : "Paste your AI key below."}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close AI key panel"
          onClick={onClose}
          className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center rounded text-neutral-500 hover:text-neutral-700 hover:bg-neutral-100 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="password"
          aria-label="Shared AI Assistant Key"
          value={aiKeyInput}
          onChange={(e) => setAiKeyInput(e.target.value)}
          placeholder="Paste AI key..."
          className="flex-1 px-3 py-2 text-sm rounded-lg border border-neutral-300 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus:border-[#008069]"
        />
        <button
          type="submit"
          disabled={savingAiKey}
          className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 cursor-pointer"
        >
          {savingAiKey ? "Saving..." : "Save API Key"}
        </button>
      </div>
    </form>
  );
});
