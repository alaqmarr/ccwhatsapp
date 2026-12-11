"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatTierLabel,
  type EcosystemHealth,
  type EmailDispatchLog,
  type SmtpSummary,
  type StaffOption,
  type SyncInfo,
  type TeamCreateInput,
  type TeamItem,
  type TeamMemberItem,
  type TeamTimerPatch,
} from "@/app/dashboard/teams/types";

export function useTeamsWorkspace({
  initialTeams,
  initialActiveStaff,
  initialCanManage,
  initialSyncInfo,
}: {
  initialTeams: TeamItem[];
  initialActiveStaff: StaffOption[];
  initialCanManage: boolean;
  initialSyncInfo: SyncInfo;
}) {
  const [teams, setTeams] = useState<TeamItem[]>(initialTeams);
  const [activeStaff, setActiveStaff] = useState<StaffOption[]>(initialActiveStaff);
  const [canManage, setCanManage] = useState<boolean>(initialCanManage);
  const [canManageSmtp, setCanManageSmtp] = useState<boolean>(false);
  const [toast, setToast] = useState<string>("");

  const [syncInfo, setSyncInfo] = useState<SyncInfo>(initialSyncInfo);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [reloadError, setReloadError] = useState<string>("");
  const [reloading, setReloading] = useState<boolean>(false);

  const [smtpSummary, setSmtpSummary] = useState<SmtpSummary | null>(null);
  const [emailLogs, setEmailLogs] = useState<EmailDispatchLog[]>([]);
  const [ecosystemHealth, setEcosystemHealth] = useState<EcosystemHealth | null>(null);

  const [smtpHost, setSmtpHost] = useState<string>("smtp.gmail.com");
  const [smtpPort, setSmtpPort] = useState<number>(587);
  const [smtpUser, setSmtpUser] = useState<string>("");
  const [smtpPass, setSmtpPass] = useState<string>("");
  const [smtpFrom, setSmtpFrom] = useState<string>(
    "Classic Concepts WhatsApp <noreply@classicconcepts.in>"
  );
  const [savingSmtp, setSavingSmtp] = useState<boolean>(false);
  const [testEmailTarget, setTestEmailTarget] = useState<string>("");
  const [sendingTestEmail, setSendingTestEmail] = useState<boolean>(false);
  const [runningEscalation, setRunningEscalation] = useState<boolean>(false);
  const [savingAiKey, setSavingAiKey] = useState<boolean>(false);
  const [creatingTeam, setCreatingTeam] = useState<boolean>(false);
  const [pendingDeleteTeam, setPendingDeleteTeam] = useState<TeamItem | null>(
    null
  );
  const [deletingTeam, setDeletingTeam] = useState<boolean>(false);
  const [pendingRemoveMember, setPendingRemoveMember] =
    useState<TeamMemberItem | null>(null);
  const [removingMember, setRemovingMember] = useState<boolean>(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showNotice = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(""), 3500);
  }, []);

  const reloadSilently = useCallback(async () => {
    setReloading(true);
    setReloadError("");
    try {
      const [tRes, cRes] = await Promise.all([
        fetch("/api/teams", { cache: "no-store" }),
        fetch("/api/cache/sync", { cache: "no-store" }),
      ]);
      const tData = await tRes.json().catch(() => ({}));
      const cData = await cRes.json().catch(() => ({}));

      if (tRes.ok && tData.ok) {
        setTeams(tData.teams || []);
        setActiveStaff(tData.activeStaff || []);
        setCanManage(Boolean(tData.canManage));
        if (typeof tData.canManageSmtp === "boolean") {
          setCanManageSmtp(tData.canManageSmtp);
        }
        if (tData.smtpSummary) {
          setSmtpSummary(tData.smtpSummary);
          if (
            tData.smtpSummary.host &&
            !String(tData.smtpSummary.host).includes("Shared Ecosystem")
          ) {
            setSmtpHost(tData.smtpSummary.host);
            setSmtpPort(Number(tData.smtpSummary.port || 587));
          }
          if (tData.smtpSummary.from) {
            setSmtpFrom(tData.smtpSummary.from);
          }
        }
        if (Array.isArray(tData.emailLogs)) {
          setEmailLogs(tData.emailLogs);
        }
        if (tData.ecosystemHealth) {
          setEcosystemHealth(tData.ecosystemHealth);
        }
      } else {
        setReloadError(
          tData.error || "Could not refresh teams and escalation settings."
        );
      }
      if (cRes.ok && cData.ok) {
        setSyncInfo(cData);
      }
    } catch {
      setReloadError(
        "Network error while refreshing teams. Click Try Again."
      );
    } finally {
      setReloading(false);
    }
  }, []);

  useEffect(() => {
    void reloadSilently();
  }, [reloadSilently]);

  const handleRefreshCatalog = useCallback(async () => {
    setSyncing(true);
    try {
      const res = await fetch("/api/cache/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        await reloadSilently();
        showNotice(
          `Synced ${data.classicConceptsCount} Classic Concepts products and ${data.classicEdgeMachinesCount} Classic Edge 53 machines.`
        );
      } else {
        showNotice(data.error || "Could not sync product catalogs.");
      }
    } catch {
      showNotice("Network error while syncing product catalogs.");
    } finally {
      setSyncing(false);
    }
  }, [reloadSilently, showNotice]);

  const handleRunEscalationCheckNow = useCallback(async () => {
    setRunningEscalation(true);
    try {
      const res = await fetch("/api/teams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_escalation_now" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        await reloadSilently();
        showNotice("Checked all waiting chats and updated team routing tiers.");
      } else {
        showNotice(data.error || "Could not run escalation check.");
      }
    } catch {
      showNotice("Network error while running escalation check.");
    } finally {
      setRunningEscalation(false);
    }
  }, [reloadSilently, showNotice]);

  const handleSaveSharedAiKey = useCallback(
    async (apiKey: string): Promise<boolean> => {
      setSavingAiKey(true);
      try {
        const res = await fetch("/api/cache/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save_ai_key",
            anthropicApiKey: apiKey.trim(),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          showNotice(data.error || "Could not save AI key.");
          return false;
        }
        await reloadSilently();
        showNotice("Saved shared AI Assistant key for ACRIO.");
        return true;
      } catch {
        showNotice("Network error while saving AI key.");
        return false;
      } finally {
        setSavingAiKey(false);
      }
    },
    [reloadSilently, showNotice]
  );

  const handleCreateTeam = useCallback(
    async (input: TeamCreateInput): Promise<boolean> => {
      if (!input.name.trim()) return false;
      setCreatingTeam(true);
      try {
        const res = await fetch("/api/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "create_team",
            name: input.name,
            description: input.description,
            brandScope: input.brandScope,
            routingKeywords: input.routingKeywords,
            priorityRank: input.priorityRank,
            p0WaitMinutes: input.p0WaitMinutes,
            p1WaitMinutes: input.p1WaitMinutes,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          await reloadSilently();
          showNotice("New team created.");
          return true;
        }
        showNotice(data.error || "Could not create team.");
        return false;
      } catch {
        showNotice("Network error while creating team.");
        return false;
      } finally {
        setCreatingTeam(false);
      }
    },
    [reloadSilently, showNotice]
  );

  const handleUpdateTeamTimers = useCallback(
    async (team: TeamItem, patch: TeamTimerPatch) => {
      try {
        const res = await fetch("/api/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "update_team",
            teamId: team.id,
            ...patch,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          showNotice(data.error || `Could not update ${team.name} settings.`);
          return;
        }
        await reloadSilently();
        showNotice(`Updated ${team.name} settings.`);
      } catch {
        showNotice(`Network error while updating ${team.name} settings.`);
      }
    },
    [reloadSilently, showNotice]
  );

  const handleAddMember = useCallback(
    async (teamId: string, staffId: string, tier: "P0" | "P1" | "P2") => {
      if (!staffId) return;
      try {
        const res = await fetch("/api/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "add_member",
            teamId,
            staffId,
            tier,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          await reloadSilently();
          showNotice(`Added team member to ${formatTierLabel(tier)} lane.`);
        } else {
          showNotice(data.error || "Could not add team member.");
        }
      } catch {
        showNotice("Network error while adding team member.");
      }
    },
    [reloadSilently, showNotice]
  );

  const handleQuickAddBulk = useCallback(
    async (
      teamId: string,
      tier: "P0" | "P1" | "P2",
      staffIds: string[],
      maxActiveChats: number
    ): Promise<boolean> => {
      if (staffIds.length === 0) return false;
      try {
        const res = await fetch("/api/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "add_members_bulk",
            teamId,
            tier,
            staffIds,
            maxActiveChats,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          const count = data.addedCount || staffIds.length;
          await reloadSilently();
          showNotice(
            `Added ${count} ${count === 1 ? "member" : "members"} to ${formatTierLabel(tier)} lane.`
          );
          return true;
        }
        showNotice(data.error || "Could not add selected members.");
        return false;
      } catch {
        showNotice("Network error while adding selected members.");
        return false;
      }
    },
    [reloadSilently, showNotice]
  );

  const handleToggleAvailability = useCallback(
    async (member: TeamMemberItem) => {
      try {
        const res = await fetch("/api/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "toggle_member_availability",
            memberId: member.id,
            isAvailable: !member.isAvailable,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          showNotice(data.error || "Could not update availability.");
          return;
        }
        await reloadSilently();
      } catch {
        showNotice("Network error while updating availability.");
      }
    },
    [reloadSilently, showNotice]
  );

  const handleToggleEmailAlerts = useCallback(
    async (member: TeamMemberItem) => {
      const current = member.emailAlertsEnabled !== false;
      try {
        const res = await fetch("/api/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "toggle_member_email_alerts",
            memberId: member.id,
            emailAlertsEnabled: !current,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          showNotice(data.error || "Could not update email alerts.");
          return;
        }
        await reloadSilently();
        showNotice(
          !current
            ? `Turned on assignment emails for ${member.staffName}.`
            : `Paused assignment emails for ${member.staffName}.`
        );
      } catch {
        showNotice("Network error while updating email alerts.");
      }
    },
    [reloadSilently, showNotice]
  );

  const handleUpdateCapacity = useCallback(
    async (
      member: TeamMemberItem,
      maxActiveChats: number,
      tier?: "P0" | "P1" | "P2"
    ) => {
      try {
        const res = await fetch("/api/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "update_member_capacity",
            memberId: member.id,
            maxActiveChats,
            tier,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          showNotice(
            data.error || `Could not update ${member.staffName} routing settings.`
          );
          return;
        }
        await reloadSilently();
        showNotice(`Updated ${member.staffName} routing settings.`);
      } catch {
        showNotice(`Network error while updating ${member.staffName}.`);
      }
    },
    [reloadSilently, showNotice]
  );

  const requestRemoveMember = useCallback((member: TeamMemberItem) => {
    setPendingRemoveMember(member);
  }, []);

  const confirmRemoveMember = useCallback(async () => {
    if (!pendingRemoveMember || removingMember) return;
    setRemovingMember(true);
    try {
      const res = await fetch("/api/teams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "remove_member",
          memberId: pendingRemoveMember.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        showNotice(data.error || "Could not remove member from team.");
        return;
      }
      const removedName = pendingRemoveMember.staffName;
      setPendingRemoveMember(null);
      await reloadSilently();
      showNotice(`Removed ${removedName} from routing tier.`);
    } catch {
      showNotice("Network error while removing team member.");
    } finally {
      setRemovingMember(false);
    }
  }, [pendingRemoveMember, removingMember, reloadSilently, showNotice]);

  const handleDeleteTeam = useCallback(
    async (team: TeamItem) => {
      if (team.id === "team_sales") {
        showNotice("Sales Team is the default handoff team and cannot be deleted.");
        return;
      }
      setPendingDeleteTeam(team);
    },
    [showNotice]
  );

  const confirmDeleteTeam = useCallback(async () => {
    if (!pendingDeleteTeam || deletingTeam) return;
    setDeletingTeam(true);
    try {
      const res = await fetch("/api/teams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_team",
          teamId: pendingDeleteTeam.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        showNotice(data.error || "Could not delete team.");
        return;
      }
      const removedName = pendingDeleteTeam.name;
      setPendingDeleteTeam(null);
      await reloadSilently();
      showNotice(`Removed ${removedName}.`);
    } catch {
      showNotice("Network error while removing team.");
    } finally {
      setDeletingTeam(false);
    }
  }, [pendingDeleteTeam, deletingTeam, reloadSilently, showNotice]);

  const handleSaveSmtpConfig = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setSavingSmtp(true);
      try {
        const res = await fetch("/api/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save_smtp_config",
            host: smtpHost.trim(),
            port: smtpPort,
            user: smtpUser.trim(),
            pass: smtpPass.trim() || undefined,
            from: smtpFrom.trim() || undefined,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          setSmtpPass("");
          await reloadSilently();
          showNotice(data.message || "Assignment email settings saved.");
        } else {
          showNotice(data.error || "Could not save email settings.");
        }
      } catch {
        showNotice("Network error while saving email settings.");
      } finally {
        setSavingSmtp(false);
      }
    },
    [smtpHost, smtpPort, smtpUser, smtpPass, smtpFrom, reloadSilently, showNotice]
  );

  const handleSendTestEmail = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setSendingTestEmail(true);
      try {
        const res = await fetch("/api/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "send_test_email",
            toEmail: testEmailTarget.trim() || undefined,
          }),
        });
        const data = await res.json().catch(() => ({}));
        await reloadSilently();
        showNotice(
          data.message || data.error || "Test email request completed."
        );
      } catch {
        showNotice("Network error while sending test email.");
      } finally {
        setSendingTestEmail(false);
      }
    },
    [testEmailTarget, reloadSilently, showNotice]
  );

  return {
    teams,
    activeStaff,
    canManage,
    canManageSmtp,
    toast,
    setToast,
    syncInfo,
    syncing,
    reloadError,
    reloading,
    smtpSummary,
    emailLogs,
    ecosystemHealth,
    smtpHost,
    setSmtpHost,
    smtpPort,
    setSmtpPort,
    smtpUser,
    setSmtpUser,
    smtpPass,
    setSmtpPass,
    smtpFrom,
    setSmtpFrom,
    savingSmtp,
    testEmailTarget,
    setTestEmailTarget,
    sendingTestEmail,
    runningEscalation,
    savingAiKey,
    creatingTeam,
    reloadSilently,
    handleRefreshCatalog,
    handleRunEscalationCheckNow,
    handleSaveSharedAiKey,
    handleCreateTeam,
    handleUpdateTeamTimers,
    handleAddMember,
    handleQuickAddBulk,
    handleToggleAvailability,
    handleToggleEmailAlerts,
    handleUpdateCapacity,
    requestRemoveMember,
    pendingRemoveMember,
    setPendingRemoveMember,
    removingMember,
    confirmRemoveMember,
    handleDeleteTeam,
    pendingDeleteTeam,
    setPendingDeleteTeam,
    deletingTeam,
    confirmDeleteTeam,
    handleSaveSmtpConfig,
    handleSendTestEmail,
  };
}
