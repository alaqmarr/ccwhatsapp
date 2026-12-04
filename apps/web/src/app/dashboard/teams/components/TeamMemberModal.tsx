"use client";

import React, { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { TeamCreateInput } from "@/app/dashboard/teams/types";

export function TeamMemberModal({
  creatingTeam,
  onClose,
  onCreateTeam,
}: {
  creatingTeam: boolean;
  onClose: () => void;
  onCreateTeam: (input: TeamCreateInput) => Promise<boolean>;
}) {
  const [name, setName] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  const [brandScope, setBrandScope] = useState<string>("ALL");
  const [routingKeywords, setRoutingKeywords] = useState<string>("");
  const [priorityRank, setPriorityRank] = useState<number>(5);
  const [p0WaitMinutes, setP0WaitMinutes] = useState<number>(5);
  const [p1WaitMinutes, setP1WaitMinutes] = useState<number>(12);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeBtnRef.current?.focus();
    return () => {
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !creatingTeam) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, creatingTeam]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const ok = await onCreateTeam({
      name,
      description,
      brandScope,
      routingKeywords,
      priorityRank,
      p0WaitMinutes,
      p1WaitMinutes,
    });
    if (ok) {
      onClose();
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="team-member-modal-title"
      className="fixed inset-0 z-50 bg-neutral-900/45 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => {
        if (!creatingTeam) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-t-2xl sm:rounded-2xl border border-neutral-200/80 sm:max-w-lg w-full max-h-[92dvh] overflow-y-auto p-4 sm:p-5 space-y-4 shadow-2xl cc-modal-in"
      >
        <div className="flex items-center justify-between">
          <h2 id="team-member-modal-title" className="text-base font-semibold text-neutral-900">
            Create New Routing Team
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close create team modal"
            className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center rounded text-neutral-500 hover:text-neutral-700 hover:bg-neutral-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label htmlFor="new-team-name" className="block text-xs font-medium text-neutral-700 mb-1">
              Team Name
            </label>
            <input
              id="new-team-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Hospitality & Hotel Desk"
              className="w-full px-3 py-2 rounded-lg border border-neutral-300 text-sm"
            />
          </div>

          <div>
            <label htmlFor="new-team-desc" className="block text-xs font-medium text-neutral-700 mb-1">
              What this team handles
            </label>
            <input
              id="new-team-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Bulk menu holders, buffet risers, and room signage"
              className="w-full px-3 py-2 rounded-lg border border-neutral-300 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="new-team-brand" className="block text-xs font-medium text-neutral-700 mb-1">
                Brand Focus
              </label>
              <select
                id="new-team-brand"
                value={brandScope}
                onChange={(e) => setBrandScope(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-neutral-300 text-sm bg-white"
              >
                <option value="ALL">Both Brands</option>
                <option value="CLASSIC_CONCEPTS">
                  Classic Concepts Products
                </option>
                <option value="CLASSIC_EDGE_53">
                  Classic Edge 53 Machines
                </option>
              </select>
            </div>

            <div>
              <label htmlFor="new-team-priority" className="block text-xs font-medium text-neutral-700 mb-1">
                Team Priority (1 = highest)
              </label>
              <input
                id="new-team-priority"
                type="number"
                min={1}
                max={20}
                value={priorityRank}
                onChange={(e) => setPriorityRank(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-neutral-300 text-sm"
              />
            </div>
          </div>

          <div>
            <label htmlFor="new-team-keywords" className="block text-xs font-medium text-neutral-700 mb-1">
              Auto-Routing Words (comma separated)
            </label>
            <input
              id="new-team-keywords"
              type="text"
              value={routingKeywords}
              onChange={(e) => setRoutingKeywords(e.target.value)}
              placeholder="e.g. hotel, resort, menu, banquet, qr stand"
              className="w-full px-3 py-2 rounded-lg border border-neutral-300 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="new-team-p0-wait" className="block text-xs font-medium text-neutral-700 mb-1">
                Escalate from First Responder to Backup after (minutes)
              </label>
              <input
                id="new-team-p0-wait"
                type="number"
                min={1}
                max={60}
                value={p0WaitMinutes}
                onChange={(e) => setP0WaitMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-neutral-300 text-sm"
              />
            </div>
            <div>
              <label htmlFor="new-team-p1-wait" className="block text-xs font-medium text-neutral-700 mb-1">
                Escalate from Backup to Team Lead after (minutes)
              </label>
              <input
                id="new-team-p1-wait"
                type="number"
                min={2}
                max={120}
                value={p1WaitMinutes}
                onChange={(e) => setP1WaitMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-neutral-300 text-sm"
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
          >
            <span>Cancel</span>
          </button>
          <button
            type="submit"
            disabled={creatingTeam}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 cursor-pointer"
          >
            <span>{creatingTeam ? "Creating..." : "Create Team"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
