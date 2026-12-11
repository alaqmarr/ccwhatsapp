"use client";

import React, { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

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
  const escapeStateRef = useRef({ onClose, pushingToList });
  escapeStateRef.current = { onClose, pushingToList };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !escapeStateRef.current.pushingToList) {
        escapeStateRef.current.onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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
