"use client";

import { useState } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type {
  ChatMessage,
  ConversationDetailBundle,
  ConversationSummary,
  StaffOption,
  TeamOption,
} from "@/lib/inbox-server-data";
import { inboxKeys } from "@/lib/inbox-queries";
import type { SaveCustomerProfilePayload } from "./RightDrawerProfileTab";
import { describeNoteResult } from "./inbox-helpers";
import { useInboxTeamAndBulkActions } from "./useInboxTeamAndBulkActions";

export interface UseInboxWorkflowActionsParams {
  queryClient: QueryClient;
  selectedId: string | null;
  detail: ConversationDetailBundle | null;
  currentUserId: string;
  currentUserName: string;
  teams: TeamOption[];
  staffList: StaffOption[];
  selectedThreadIds: string[];
  setSelectedThreadIds: (ids: string[]) => void;
  setBulkMode: (next: boolean | ((prev: boolean) => boolean)) => void;
  assignTeamId: string;
  assignStaffId: string;
  assignTier: "P0" | "P1" | "P2";
  resolveSummary: string;
  setShowAssignModal: (open: boolean) => void;
  setShowResolveModal: (open: boolean) => void;
  setShowNoteForNonOwner: (open: boolean) => void;
  optimisticSeqRef: React.MutableRefObject<number>;
  appendOptimisticMessage: (
    convId: string,
    msg: ChatMessage,
    threadPreviewText?: string
  ) => void;
  patchOptimisticMessage: (
    convId: string,
    tempId: string,
    patch: {
      id?: string;
      deliveryStatus?: string;
      waMessageId?: string | null;
      metadata?: Record<string, unknown> | null;
      body?: string;
    }
  ) => void;
  fetchAndCacheDetail: (
    convId: string,
    updateProfileInputs?: boolean
  ) => Promise<void>;
  refreshThreadsSilently: (manual?: boolean) => Promise<void>;
  onAfterMarkUnread?: (convId: string) => void;
  showToast: (msg: string) => void;
}

export function useInboxWorkflowActions(p: UseInboxWorkflowActionsParams) {
  const [summarizingChat, setSummarizingChat] = useState(false);
  const [takingOver, setTakingOver] = useState(false);

  const teamAndBulk = useInboxTeamAndBulkActions({
    selectedId: p.selectedId,
    currentUserId: p.currentUserId,
    currentUserName: p.currentUserName,
    staffList: p.staffList,
    selectedThreadIds: p.selectedThreadIds,
    setSelectedThreadIds: p.setSelectedThreadIds,
    setBulkMode: p.setBulkMode,
    fetchAndCacheDetail: p.fetchAndCacheDetail,
    refreshThreadsSilently: p.refreshThreadsSilently,
    showToast: p.showToast,
  });

  const activeConv = p.detail?.conversation || null;

  async function handleQuickNoteSave(noteText: string): Promise<boolean> {
    if (!p.selectedId || !noteText.trim()) return false;
    const convId = p.selectedId;
    const text = noteText.trim();
    const tempId = `optimistic_${Date.now()}_${++p.optimisticSeqRef.current}`;
    p.appendOptimisticMessage(convId, {
      id: tempId,
      direction: "INTERNAL",
      senderType: "STAFF_NOTE",
      senderName: p.currentUserName,
      messageType: "INTERNAL_NOTE",
      billingCategory: "INTERNAL",
      body: text,
      templateName: null,
      deliveryStatus: "SAVED",
      createdAt: new Date().toISOString(),
      metadata: null,
    });
    try {
      const noteRes = await fetch(`/api/conversations/${convId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_internal_note",
          noteText: text,
        }),
      });
      const noteData = await noteRes.json().catch(() => ({}));
      if (!noteRes.ok || noteData?.ok === false) {
        p.showToast(noteData?.error || "Could not save note.");
        void p.fetchAndCacheDetail(convId, false);
        return false;
      }
      if (noteData.noteId) {
        p.patchOptimisticMessage(convId, tempId, {
          id: String(noteData.noteId),
          deliveryStatus: "SAVED",
        });
      }
      p.showToast(describeNoteResult(noteData));
      if (noteData.askedAcrio || noteData.accidentalReplyDetected) {
        void p.fetchAndCacheDetail(convId, false);
      }
      return true;
    } catch {
      p.showToast("Network error while saving note.");
      void p.fetchAndCacheDetail(convId, false);
      return false;
    }
  }

  async function handleReturnToAcrio() {
    if (!p.selectedId) return;
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "return_to_acrio" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        p.showToast(data?.error || "Could not return chat to ACRIO.");
        return;
      }
      p.showToast(data?.message || "Assigned chat to Auto-reply (ACRIO).");
      await Promise.all([
        p.fetchAndCacheDetail(p.selectedId, false),
        p.refreshThreadsSilently(),
      ]);
    } catch {
      p.showToast("Network error while returning chat to ACRIO.");
    }
  }

  async function handleSmartAssignSalesP0() {
    if (!p.selectedId) return;
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "smart_assign", teamId: "team_sales" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        p.showToast(data?.error || "Could not assign chat to Sales Team.");
        return;
      }
      if (data.ok && data.assignment) {
        p.showToast(
          `Connected to ${data.assignment.teamName} (${data.assignment.staffName})`
        );
      } else {
        p.showToast("Connected to Sales Team.");
      }
      await Promise.all([
        p.fetchAndCacheDetail(p.selectedId, false),
        p.refreshThreadsSilently(),
      ]);
    } catch {
      p.showToast("Network error while assigning chat.");
    }
  }

  async function handleManualAssignSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!p.selectedId) return;
    const chosenTeam = p.teams.find((t) => t.id === p.assignTeamId);
    const chosenStaff = p.staffList.find((s) => s.id === p.assignStaffId);
    const tierLabel =
      p.assignTier === "P1"
        ? "Escalation Backup"
        : p.assignTier === "P2"
        ? "Lead / Urgent"
        : "First Responder";

    try {
      if (p.assignStaffId === "ACRIO") {
        const res = await fetch(`/api/conversations/${p.selectedId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "return_to_acrio" }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok || out?.ok === false) {
          p.showToast(out?.error || "Could not assign chat to Auto-reply (ACRIO).");
          return;
        }
        p.showToast(out?.message || "Assigned chat to Auto-reply (ACRIO).");
      } else if (!p.assignStaffId) {
        const res = await fetch(`/api/conversations/${p.selectedId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "smart_assign",
            teamId: p.assignTeamId || "team_sales",
            tier: p.assignTier,
          }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok || out?.ok === false) {
          p.showToast(out?.error || "Could not assign chat.");
          return;
        }
        p.showToast(
          `Assigned to available ${tierLabel} member in ${
            chosenTeam?.name || "Sales Team"
          }`
        );
      } else {
        const res = await fetch(`/api/conversations/${p.selectedId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "assign_staff",
            teamId: chosenTeam?.id || "team_sales",
            teamName: chosenTeam?.name || "Sales Team",
            staffId: chosenStaff?.id,
            staffName: chosenStaff?.name,
            escalationLevel: p.assignTier,
          }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok || !out.ok) {
          p.showToast(out.error || "Could not assign chat.");
          return;
        }
        p.showToast(
          out?.message ||
            `Assigned to ${chosenStaff?.name || "teammate"} (${tierLabel})`
        );
      }

      p.setShowAssignModal(false);
      await Promise.all([
        p.fetchAndCacheDetail(p.selectedId, false),
        p.refreshThreadsSilently(),
      ]);
    } catch {
      p.showToast("Network error while assigning chat.");
    }
  }

  async function handleSmartResolve() {
    if (!p.selectedId) return;
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "smart_resolve",
          resolutionSummary: p.resolveSummary,
          smartCategory: p.detail?.acrio?.smartCategory,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        p.showToast(data?.error || "Could not resolve chat.");
        return;
      }
      p.setShowResolveModal(false);
      p.showToast(data?.message || "Chat marked resolved.");
      await Promise.all([
        p.fetchAndCacheDetail(p.selectedId, false),
        p.refreshThreadsSilently(),
      ]);
    } catch {
      p.showToast("Network error while resolving chat.");
    }
  }

  async function handleReopen() {
    if (!p.selectedId) return;
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reopen" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        p.showToast(data?.error || "Could not reopen chat.");
        return;
      }
      if (data?.message) {
        p.showToast(data.message);
      }
      await Promise.all([
        p.fetchAndCacheDetail(p.selectedId, false),
        p.refreshThreadsSilently(),
      ]);
    } catch {
      p.showToast("Network error while reopening chat.");
    }
  }

  async function handleSaveCustomerProfile(payload: SaveCustomerProfilePayload) {
    if (!p.selectedId) return;
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_customer_profile",
          ...payload,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || !out.ok) {
        p.showToast(out.error || "Could not save customer details.");
        return;
      }
      p.showToast("Customer details saved.");
      await Promise.all([
        p.fetchAndCacheDetail(p.selectedId, false),
        p.refreshThreadsSilently(false),
      ]);
    } catch {
      p.showToast("Network error while saving customer details.");
    }
  }

  async function handleTakeOverChat() {
    const targetId = p.selectedId;
    if (!targetId || takingOver) return;
    setTakingOver(true);
    try {
      const expectedCurrentStaffId =
        (p.detail?.conversation.id === targetId
          ? p.detail.conversation.assignedStaffId
          : activeConv?.assignedStaffId) || "ACRIO";
      const res = await fetch(`/api/conversations/${targetId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "take_over_chat",
          expectedCurrentStaffId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        p.showToast(data.error || "Could not take over this chat.");
        if (res.status === 409) {
          await Promise.all([
            p.fetchAndCacheDetail(targetId, false),
            p.refreshThreadsSilently(false),
          ]);
        }
        return;
      }

      const baseBundle =
        p.queryClient.getQueryData<ConversationDetailBundle>(
          inboxKeys.detail(targetId)
        ) || (p.detail?.conversation.id === targetId ? p.detail : null);
      const nextStaffId = String(
        data.conversation?.assignedStaffId || p.currentUserId
      );
      const nextStaffName = String(
        data.conversation?.assignedStaffName || p.currentUserName
      );
      const fallbackTeamName =
        baseBundle?.conversation.assignedTeamName &&
        !baseBundle.conversation.assignedTeamName.startsWith("System (ACRIO)") &&
        baseBundle.conversation.assignedTeamName !== "ACRIO Assistant" &&
        baseBundle.conversation.assignedTeamName !== "Internal Team Desk"
          ? baseBundle.conversation.assignedTeamName
          : "Sales Team";
      const nextTeamId =
        data.conversation?.assignedTeamId ??
        (baseBundle?.conversation.assignedTeamId || "team_sales");
      const nextTeamName =
        data.conversation?.assignedTeamName ?? fallbackTeamName;

      if (baseBundle) {
        p.queryClient.setQueryData<ConversationDetailBundle>(
          inboxKeys.detail(targetId),
          {
            ...baseBundle,
            conversation: {
              ...baseBundle.conversation,
              ...(data.conversation && typeof data.conversation === "object"
                ? data.conversation
                : {}),
              assignedStaffId: nextStaffId,
              assignedStaffName: nextStaffName,
              assignedTeamId: nextTeamId,
              assignedTeamName: nextTeamName,
            },
          }
        );
      }

      p.queryClient.setQueryData<ConversationSummary[]>(
        inboxKeys.threads,
        (prev) =>
          prev
            ? prev.map((t) =>
                t.id === targetId
                  ? {
                      ...t,
                      assignedStaffId: nextStaffId,
                      assignedStaffName: nextStaffName,
                      assignedTeamId: nextTeamId,
                      assignedTeamName: nextTeamName,
                    }
                  : t
              )
            : prev
      );

      p.showToast(
        data?.alreadyAssigned && data?.message
          ? data.message
          : "You took over this chat and can now reply directly."
      );
      p.setShowNoteForNonOwner(false);
      await Promise.all([
        p.fetchAndCacheDetail(targetId, false),
        p.refreshThreadsSilently(false),
      ]);
    } catch (err) {
      p.showToast(
        err instanceof Error
          ? err.message
          : "Network error while taking over chat."
      );
    } finally {
      setTakingOver(false);
    }
  }

  async function handleGenerateSummary() {
    if (!p.selectedId || summarizingChat) return;
    setSummarizingChat(true);
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "generate_summary" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        p.showToast(data.error || "Could not generate chat summary.");
        return;
      }
      p.showToast("ACRIO generated a private summary note.");
      await p.fetchAndCacheDetail(p.selectedId, false);
    } catch {
      p.showToast("Network error while generating summary.");
    } finally {
      setSummarizingChat(false);
    }
  }

  async function handleTogglePinChat(convId: string, nextPinned: boolean) {
    if (!convId) return;
    const optimisticPinnedAt = nextPinned ? new Date().toISOString() : null;
    p.queryClient.setQueryData<ConversationSummary[]>(
      inboxKeys.threads,
      (prev) =>
        prev
          ? prev.map((t) =>
              t.id === convId ? { ...t, pinnedAt: optimisticPinnedAt } : t
            )
          : prev
    );
    try {
      const res = await fetch(`/api/conversations/${convId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: nextPinned ? "pin_chat" : "unpin_chat" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        p.showToast(data.error || "Could not update pinned state.");
        void p.refreshThreadsSilently(false);
        return;
      }
      p.showToast(nextPinned ? "Chat pinned to top." : "Chat unpinned.");
      await Promise.all([
        p.refreshThreadsSilently(false),
        p.selectedId === convId
          ? p.fetchAndCacheDetail(convId, false)
          : Promise.resolve(),
      ]);
    } catch {
      p.showToast("Network error while updating pinned state.");
      void p.refreshThreadsSilently(false);
    }
  }

  async function handleMarkUnread(convId: string) {
    if (!convId) return;
    const prevThreads = p.queryClient.getQueryData<ConversationSummary[]>(
      inboxKeys.threads
    );
    p.onAfterMarkUnread?.(convId);
    p.queryClient.setQueryData<ConversationSummary[]>(
      inboxKeys.threads,
      (prev) =>
        prev
          ? prev.map((t) =>
              t.id === convId
                ? { ...t, unreadCount: t.unreadCount > 0 ? t.unreadCount : 1 }
                : t
            )
          : prev
    );
    try {
      const res = await fetch(`/api/conversations/${convId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_unread" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        if (prevThreads) {
          p.queryClient.setQueryData(inboxKeys.threads, prevThreads);
        }
        p.showToast(data.error || "Could not mark chat as unread.");
        void p.refreshThreadsSilently(false);
        return;
      }
      const nextUnread =
        typeof data.unreadCount === "number" && data.unreadCount > 0
          ? data.unreadCount
          : 1;
      p.queryClient.setQueryData<ConversationSummary[]>(
        inboxKeys.threads,
        (prev) =>
          prev
            ? prev.map((t) =>
                t.id === convId ? { ...t, unreadCount: nextUnread } : t
              )
            : prev
      );
      p.showToast("Marked chat as unread.");
      void p.refreshThreadsSilently(false);
    } catch {
      if (prevThreads) {
        p.queryClient.setQueryData(inboxKeys.threads, prevThreads);
      }
      p.showToast("Network error while marking chat as unread.");
      void p.refreshThreadsSilently(false);
    }
  }

  return {
    ...teamAndBulk,
    summarizingChat,
    takingOver,
    handleQuickNoteSave,
    handleReturnToAcrio,
    handleSmartAssignSalesP0,
    handleManualAssignSubmit,
    handleSmartResolve,
    handleReopen,
    handleSaveCustomerProfile,
    handleTakeOverChat,
    handleGenerateSummary,
    handleTogglePinChat,
    handleMarkUnread,
  };
}
