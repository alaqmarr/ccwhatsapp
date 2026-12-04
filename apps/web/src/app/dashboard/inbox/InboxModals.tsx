"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { canAssignToDev, type UserRole } from "@cc/rbac";
import type { StaffOption, TeamOption } from "@/lib/inbox-server-data";

export function AssignTeamModal({
  open,
  teams,
  staffList,
  currentUserRole,
  assignTeamId,
  setAssignTeamId,
  assignStaffId,
  setAssignStaffId,
  assignTier,
  setAssignTier,
  onSubmit,
  onClose,
}: {
  open: boolean;
  teams: TeamOption[];
  staffList: StaffOption[];
  currentUserRole: UserRole;
  assignTeamId: string;
  setAssignTeamId: (id: string) => void;
  assignStaffId: string;
  setAssignStaffId: (id: string) => void;
  assignTier: "P0" | "P1" | "P2";
  setAssignTier: (tier: "P0" | "P1" | "P2") => void;
  onSubmit: (e: React.FormEvent) => Promise<void> | void;
  onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, saving, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Assign team and escalation priority"
      onClick={() => {
        if (!saving) onClose();
      }}
      className="fixed inset-0 z-[900] bg-neutral-900/40 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden"
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (saving) return;
          setSaving(true);
          try {
            await onSubmit(e);
          } finally {
            setSaving(false);
          }
        }}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md max-h-[92dvh] overflow-y-auto scroll-contain bg-white rounded-t-2xl sm:rounded-2xl border border-[#d1d7db] p-4 sm:p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] space-y-4 shadow-2xl cc-modal-in"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-neutral-900">
            Assign Team &amp; Escalation Priority
          </h3>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Close modal"
            className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded-md text-neutral-500 hover:text-neutral-700 hover:bg-neutral-100 inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-neutral-600">
          Sales Team is our default handoff team (ACRIO stays off on staff-assigned
          chats so your teammate handles the customer directly). Choose{" "}
          <strong>Auto-reply (ACRIO)</strong> under Assignee only if you want ACRIO to
          answer incoming customer messages automatically.
        </p>

        <div>
          <label
            htmlFor="cc-assign-team"
            className="block text-xs font-medium text-neutral-700 mb-1"
          >
            Team
          </label>
          <select
            id="cc-assign-team"
            value={assignTeamId}
            disabled={saving || assignStaffId === "ACRIO"}
            onChange={(e) => setAssignTeamId(e.target.value)}
            className="w-full rounded-md border border-neutral-300 px-3 py-2 text-xs bg-white disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-[#008069]/35"
          >
            {teams.map((tm) => (
              <option key={tm.id} value={tm.id}>
                {tm.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="cc-assign-tier"
              className="block text-xs font-medium text-neutral-700 mb-1"
            >
              Escalation Level
            </label>
            <select
              id="cc-assign-tier"
              value={assignTier}
              disabled={saving || assignStaffId === "ACRIO"}
              onChange={(e) =>
                setAssignTier(e.target.value as "P0" | "P1" | "P2")
              }
              className="w-full rounded-md border border-neutral-300 px-3 py-2 text-xs bg-white disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-[#008069]/35"
            >
              <option value="P0">First Responder</option>
              <option value="P1">Escalation Backup</option>
              <option value="P2">Lead / Urgent</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="cc-assign-staff"
              className="block text-xs font-medium text-neutral-700 mb-1"
            >
              Assignee
            </label>
            <select
              id="cc-assign-staff"
              value={assignStaffId}
              disabled={saving}
              onChange={(e) => setAssignStaffId(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-3 py-2 text-xs bg-white disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-[#008069]/35"
            >
              <option value="">Auto-pick least busy in team</option>
              <option value="ACRIO">Auto-reply (ACRIO)</option>
              {staffList
                .filter(
                  (st) => st.role !== "DEV" || canAssignToDev(currentUserRole)
                )
                .map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                    {st.role === "DEV" ? " (Dev)" : ""}
                  </option>
                ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <Link
            href="/dashboard/teams"
            className="text-xs font-medium text-[#008069] hover:underline"
          >
            Configure teams &amp; wait limits
          </Link>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Assignment"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

export function ResolveChatModal({
  open,
  resolveSummary,
  setResolveSummary,
  onResolve,
  onClose,
}: {
  open: boolean;
  resolveSummary: string;
  setResolveSummary: (v: string) => void;
  onResolve: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, saving, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Mark chat resolved"
      onClick={() => {
        if (!saving) onClose();
      }}
      className="fixed inset-0 z-[900] bg-neutral-900/40 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md max-h-[92dvh] overflow-y-auto scroll-contain bg-white rounded-t-2xl sm:rounded-2xl border border-[#d1d7db] p-4 sm:p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] space-y-4 shadow-2xl cc-modal-in"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-neutral-900">
            Mark Chat Resolved
          </h3>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Close modal"
            className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded-md text-neutral-500 hover:text-neutral-700 hover:bg-neutral-100 inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-xs text-neutral-600">
          Save a short closing summary so the next team member immediately sees what
          was agreed.
        </p>
        <label htmlFor="cc-resolve-summary" className="sr-only">
          Closing summary
        </label>
        <textarea
          id="cc-resolve-summary"
          aria-label="Closing summary"
          rows={3}
          disabled={saving}
          value={resolveSummary}
          onChange={(e) => setResolveSummary(e.target.value)}
          className="w-full rounded-xl border border-neutral-300 p-2.5 text-xs focus:outline-none focus:border-[#008069] focus:ring-2 focus:ring-[#008069]/35 disabled:opacity-60"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              if (saving) return;
              setSaving(true);
              try {
                await onResolve();
              } finally {
                setSaving(false);
              }
            }}
            className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save & Close Chat"}
          </button>
        </div>
      </div>
    </div>
  );
}
