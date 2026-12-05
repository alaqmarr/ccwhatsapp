"use client";

import { useState } from "react";

export interface UseInboxTeamAndBulkActionsParams {
  selectedId: string | null;
  currentUserId: string;
  currentUserName: string;
  staffList: { id: string; name: string }[];
  selectedThreadIds: string[];
  setSelectedThreadIds: (ids: string[]) => void;
  setBulkMode: (next: boolean | ((prev: boolean) => boolean)) => void;
  fetchAndCacheDetail: (
    convId: string,
    updateProfileInputs?: boolean
  ) => Promise<void>;
  refreshThreadsSilently: (manual?: boolean) => Promise<void>;
  showToast: (msg: string) => void;
}

export function useInboxTeamAndBulkActions(
  p: UseInboxTeamAndBulkActionsParams
) {
  const [bulkBusy, setBulkBusy] = useState(false);

  async function handleAddCollaborator(staffId: string) {
    if (!p.selectedId || !staffId) return;
    const chosen = p.staffList.find((s) => s.id === staffId);
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_collaborator",
          staffId,
          staffName: chosen?.name || "",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        p.showToast(data.error || "Could not add teammate access.");
        return;
      }
      p.showToast(data?.message || `Added ${chosen?.name || "teammate"} to this chat.`);
      await Promise.all([
        p.fetchAndCacheDetail(p.selectedId, false),
        p.refreshThreadsSilently(false),
      ]);
    } catch {
      p.showToast("Network error while adding teammate.");
    }
  }

  async function handleRemoveCollaborator(staffId: string) {
    if (!p.selectedId || !staffId) return;
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "remove_collaborator",
          staffId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        p.showToast(data.error || "Could not remove teammate access.");
        return;
      }
      p.showToast("Removed teammate access.");
      await Promise.all([
        p.fetchAndCacheDetail(p.selectedId, false),
        p.refreshThreadsSilently(false),
      ]);
    } catch {
      p.showToast("Network error while removing teammate.");
    }
  }

  async function handleAddOrder(order: {
    itemsSummary: string;
    quantity: number;
    totalAmountInr: number;
  }): Promise<boolean> {
    if (!p.selectedId || !order.itemsSummary.trim()) return false;
    try {
      const res = await fetch(`/api/conversations/${p.selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_order",
          itemsSummary: order.itemsSummary,
          quantity: order.quantity,
          totalAmountInr: Number(order.totalAmountInr || 0),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        p.showToast(data?.error || "Could not record order.");
        return false;
      }
      p.showToast("Order recorded.");
      await p.fetchAndCacheDetail(p.selectedId, false);
      return true;
    } catch {
      p.showToast("Network error while recording order.");
      return false;
    }
  }

  async function handleBulkResolveSelected(): Promise<boolean> {
    if (p.selectedThreadIds.length === 0) return false;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bulk_resolve",
          conversationIds: p.selectedThreadIds,
          resolutionSummary: "Resolved via bulk inbox action.",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        p.showToast(data.message || `Resolved ${p.selectedThreadIds.length} chat(s).`);
        p.setSelectedThreadIds([]);
        p.setBulkMode(false);
        await p.refreshThreadsSilently(false);
        if (p.selectedId) await p.fetchAndCacheDetail(p.selectedId, false);
        return true;
      } else {
        p.showToast(data.error || "Could not bulk resolve chats.");
        return false;
      }
    } catch {
      p.showToast("Network error while resolving chats.");
      return false;
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkAssignToMe() {
    if (p.selectedThreadIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bulk_assign",
          conversationIds: p.selectedThreadIds,
          staffId: p.currentUserId,
          staffName: p.currentUserName,
          teamId: "team_sales",
          teamName: "Sales Team",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        p.showToast(data.message || `Assigned ${p.selectedThreadIds.length} chat(s) to you.`);
        p.setSelectedThreadIds([]);
        p.setBulkMode(false);
        await p.refreshThreadsSilently(false);
        if (p.selectedId) await p.fetchAndCacheDetail(p.selectedId, false);
      } else {
        p.showToast(data.error || "Could not bulk assign chats.");
      }
    } catch {
      p.showToast("Network error while assigning chats.");
    } finally {
      setBulkBusy(false);
    }
  }

  return {
    bulkBusy,
    handleAddCollaborator,
    handleRemoveCollaborator,
    handleAddOrder,
    handleBulkResolveSelected,
    handleBulkAssignToMe,
  };
}
