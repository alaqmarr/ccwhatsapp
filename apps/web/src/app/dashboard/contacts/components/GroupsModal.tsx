"use client";

import React, { useEffect, useState } from "react";
import { FolderPlus, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "@cc/ui";
import { formatDateShort, type ContactsPayload } from "@/app/dashboard/contacts/types";

export function ContactGroupsSidebar({
  id,
  mobileOpen = false,
  data,
  optInFilter,
  setOptInFilter,
  stageFilter,
  setStageFilter,
  groupFilter,
  setGroupFilter,
  tagFilter,
  setTagFilter,
  onCreateGroup,
  onDeleteGroup,
}: {
  id?: string;
  mobileOpen?: boolean;
  data: ContactsPayload | null;
  optInFilter: string;
  setOptInFilter: (v: string) => void;
  stageFilter: string;
  setStageFilter: (v: string) => void;
  groupFilter: string;
  setGroupFilter: (v: string) => void;
  tagFilter: string;
  setTagFilter: (v: string) => void;
  onCreateGroup: (name: string, description: string) => Promise<boolean>;
  onDeleteGroup: (groupId: string) => Promise<boolean | void>;
}) {
  const [showNewGroupForm, setShowNewGroupForm] = useState<boolean>(false);
  const [newGroupName, setNewGroupName] = useState<string>("");
  const [newGroupDesc, setNewGroupDesc] = useState<string>("");
  const [savingGroup, setSavingGroup] = useState<boolean>(false);
  const [pendingDeleteGroup, setPendingDeleteGroup] = useState<{
    id: string;
    name: string;
    membersCount: number;
  } | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<boolean>(false);
  const [deleteGroupError, setDeleteGroupError] = useState<string | null>(null);

  async function submitGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setSavingGroup(true);
    try {
      const ok = await onCreateGroup(newGroupName, newGroupDesc);
      if (ok) {
        setNewGroupName("");
        setNewGroupDesc("");
        setShowNewGroupForm(false);
      }
    } finally {
      setSavingGroup(false);
    }
  }

  return (
    <div
      id={id}
      className={`${mobileOpen ? "block" : "hidden"} lg:block lg:col-span-3 space-y-4`}
    >
      <div className="bg-white rounded-2xl border border-neutral-200/80 p-3.5 space-y-3 cc-bubble-surface">
        <div className="text-xs font-semibold text-neutral-600 px-1">Quick Views</div>
        <div className="space-y-0.5 text-[13px]">
          {[
            {
              id: "ALL",
              label: "All Contacts",
              count: data?.kpis.totalContacts ?? 0,
              active:
                optInFilter === "ALL" &&
                stageFilter === "ALL" &&
                groupFilter === "ALL" &&
                tagFilter === "ALL",
              onClick: () => {
                setOptInFilter("ALL");
                setStageFilter("ALL");
                setGroupFilter("ALL");
                setTagFilter("ALL");
              },
            },
            {
              id: "OPTED_IN",
              label: "Broadcast Opted-In",
              count: data?.kpis.optedInCount ?? 0,
              active: optInFilter === "OPTED_IN",
              onClick: () => {
                setOptInFilter("OPTED_IN");
                setStageFilter("ALL");
              },
            },
            {
              id: "OPTED_OUT",
              label: "Opted-Out (DND)",
              count: data?.kpis.optedOutCount ?? 0,
              active: optInFilter === "OPTED_OUT",
              onClick: () => {
                setOptInFilter("OPTED_OUT");
                setStageFilter("ALL");
              },
            },
            {
              id: "BUYERS",
              label: "Customers & VIPs",
              count: data?.kpis.customersCount ?? 0,
              active: stageFilter === "BUYERS_ALL",
              onClick: () => {
                setStageFilter("BUYERS_ALL");
                setOptInFilter("ALL");
              },
            },
          ].map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={v.onClick}
              className={`w-full min-h-[44px] lg:min-h-[36px] flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                v.active
                  ? "bg-[#e7fce3] text-[#008069] font-semibold"
                  : "text-neutral-700 hover:bg-neutral-100 font-medium"
              }`}
            >
              <span>{v.label}</span>
              <span className="text-xs tabular-nums opacity-80">{v.count}</span>
            </button>
          ))}
        </div>

        <div className="pt-2 border-t border-neutral-200 space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-semibold text-neutral-600">Contact Groups</span>
            <button
              type="button"
              onClick={() => setShowNewGroupForm((v) => !v)}
              className="inline-flex items-center gap-1 min-h-[44px] lg:min-h-[32px] px-1.5 text-xs font-semibold text-[#008069] hover:underline cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>New</span>
            </button>
          </div>

          {showNewGroupForm && (
            <form
              onSubmit={submitGroup}
              className="py-2.5 border-y border-neutral-200 space-y-2"
            >
              <input
                type="text"
                required
                aria-label="New group name"
                placeholder="Group name (e.g. Architects)"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                className="w-full min-h-[44px] lg:min-h-0 px-2.5 py-1.5 rounded-md border border-neutral-300 bg-white text-xs text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
              <input
                type="text"
                aria-label="Group note (optional)"
                placeholder="Short note (optional)"
                value={newGroupDesc}
                onChange={(e) => setNewGroupDesc(e.target.value)}
                className="w-full min-h-[44px] lg:min-h-0 px-2.5 py-1.5 rounded-md border border-neutral-300 bg-white text-xs text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowNewGroupForm(false)}
                  className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] lg:min-h-0 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingGroup}
                  className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] lg:min-h-0 cursor-pointer"
                >
                  Save Group
                </button>
              </div>
            </form>
          )}

          <div className="space-y-0.5 text-[13px]">
            {(data?.groups || []).map((g) => {
              const active = groupFilter === g.id;
              const isSystem = [
                "grp_vip",
                "grp_edu",
                "grp_corp",
                "grp_machines",
              ].includes(g.id);
              return (
                <div
                  key={g.id}
                  className={`flex items-center justify-between gap-1 px-2.5 py-1 rounded-lg transition-colors ${
                    active
                      ? "bg-[#008069] text-white font-semibold"
                      : "text-neutral-700 hover:bg-neutral-100 font-medium"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setGroupFilter(active ? "ALL" : g.id)}
                    className="flex-1 min-h-[44px] lg:min-h-[34px] flex items-center text-left truncate cursor-pointer"
                    title={g.description || g.name}
                  >
                    <span className="truncate">{g.name}</span>
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-xs tabular-nums opacity-85">
                      {g.membersCount}
                    </span>
                    {!isSystem && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteGroupError(null);
                          setPendingDeleteGroup(g);
                        }}
                        aria-label={`Delete group ${g.name}`}
                        title="Remove group"
                        className={`min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] inline-flex items-center justify-center rounded-md cursor-pointer transition-colors ${
                          active
                            ? "text-white/90 hover:bg-white/20 hover:text-white"
                            : "text-neutral-500 hover:bg-red-50 hover:text-red-700"
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {data && data.allTags.length > 0 && (
          <div className="pt-2 border-t border-neutral-200 space-y-2">
            <div className="text-xs font-semibold text-neutral-600 px-1">Tags</div>
            <div className="flex flex-wrap gap-1.5 px-0.5">
              {data.allTags.slice(0, 18).map((t) => {
                const active = tagFilter === t.tag;
                return (
                  <button
                    key={t.tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTagFilter(active ? "ALL" : t.tag)}
                    className={`cc-btn cc-btn-sm min-h-[44px] lg:min-h-[30px] text-[11px] font-semibold border cursor-pointer transition-colors ${
                      active
                        ? "bg-neutral-900 text-white border-neutral-900"
                        : "bg-neutral-50 text-neutral-700 border-neutral-200 hover:bg-neutral-100"
                    }`}
                  >
                    <span>#{t.tag} ({t.count})</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {data && data.importLogs.length > 0 && (
        <div className="bg-white rounded-xl border border-neutral-200/90 p-3.5 space-y-2.5 shadow-2xs">
          <div className="text-xs font-semibold text-neutral-600">
            Recent Imports &amp; Syncs
          </div>
          <div className="divide-y divide-neutral-200">
            {data.importLogs.slice(0, 4).map((log) => (
              <div
                key={log.id}
                className="py-2 first:pt-0 last:pb-0 text-xs space-y-0.5"
              >
                <div className="font-semibold text-neutral-800 truncate">
                  {log.sourceLabel}
                </div>
                <div className="text-[11px] text-neutral-600 tabular-nums">
                  +{log.importedCount} new • {log.updatedCount} updated
                </div>
                <div className="text-[11px] text-neutral-500">
                  {log.importedByName} • {formatDateShort(log.createdAt)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDeleteGroup)}
        title="Delete contact group?"
        description={
          pendingDeleteGroup
            ? deleteGroupError
              ? `${deleteGroupError} Remove the group "${pendingDeleteGroup.name}" (${pendingDeleteGroup.membersCount} contacts)? Contacts in this group will not be deleted.`
              : `Remove the group "${pendingDeleteGroup.name}" (${pendingDeleteGroup.membersCount} contacts)? Contacts in this group will not be deleted.`
            : ""
        }
        confirmLabel="Delete Group"
        destructive
        holdToConfirm
        busy={deletingGroup}
        onCancel={() => {
          if (!deletingGroup) {
            setDeleteGroupError(null);
            setPendingDeleteGroup(null);
          }
        }}
        onConfirm={async () => {
          if (!pendingDeleteGroup) return;
          setDeletingGroup(true);
          setDeleteGroupError(null);
          try {
            const ok = await onDeleteGroup(pendingDeleteGroup.id);
            if (ok !== false) {
              setPendingDeleteGroup(null);
            } else {
              setDeleteGroupError(
                "Could not delete this contact group. Please try again."
              );
            }
          } catch {
            setDeleteGroupError(
              "Network error while deleting this contact group. Please try again."
            );
          } finally {
            setDeletingGroup(false);
          }
        }}
      />
    </div>
  );
}

export function GroupsModal({
  selectedCount,
  marketingLists,
  onClose,
  onPushToBroadcastList,
}: {
  selectedCount: number;
  marketingLists: Array<{ id: string; name: string; membersCount: number }>;
  onClose: () => void;
  onPushToBroadcastList: (
    listId: string,
    newListName: string
  ) => Promise<boolean>;
}) {
  const [targetListId, setTargetListId] = useState<string>("NEW");
  const [newBroadcastListName, setNewBroadcastListName] = useState<string>("");
  const [pushingToList, setPushingToList] = useState<boolean>(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pushingToList) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, pushingToList]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPushingToList(true);
    try {
      const ok = await onPushToBroadcastList(
        targetListId,
        newBroadcastListName
      );
      if (ok) {
        setNewBroadcastListName("");
        onClose();
      }
    } finally {
      setPushingToList(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="groups-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !pushingToList) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 bg-neutral-900/45 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="bg-white rounded-t-2xl sm:rounded-2xl border border-neutral-200/80 w-full sm:max-w-md max-h-[92dvh] overflow-y-auto shadow-2xl cc-modal-in">
        <div className="px-5 py-4 border-b border-neutral-200 flex items-center justify-between gap-2">
          <h2
            id="groups-modal-title"
            className="font-display text-base font-bold text-neutral-900"
          >
            Send {selectedCount} Selected Contacts to Broadcast List
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close broadcast list modal"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg hover:bg-neutral-100 text-neutral-600 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <p className="text-xs text-neutral-600">
            Only contacts marked <strong>Opted In</strong> are added so your WhatsApp number stays protected.
          </p>

          <div>
            <label
              htmlFor="broadcast-list-select"
              className="block text-xs font-semibold text-neutral-700 mb-1"
            >
              Destination Broadcast List
            </label>
            <select
              id="broadcast-list-select"
              value={targetListId}
              onChange={(e) => setTargetListId(e.target.value)}
              className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
            >
              <option value="NEW">+ Create a New Broadcast List</option>
              {marketingLists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.membersCount} contacts)
                </option>
              ))}
            </select>
          </div>

          {targetListId === "NEW" && (
            <div>
              <label
                htmlFor="broadcast-list-name"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                New Broadcast List Name *
              </label>
              <input
                id="broadcast-list-name"
                type="text"
                required
                value={newBroadcastListName}
                onChange={(e) => setNewBroadcastListName(e.target.value)}
                placeholder="e.g. Hyderabad Banquet Buyers"
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer"
            >
              <span>Cancel</span>
            </button>
            <button
              type="submit"
              disabled={pushingToList}
              className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer"
            >
              <span>{pushingToList ? "Saving..." : "Save to Broadcast List"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
