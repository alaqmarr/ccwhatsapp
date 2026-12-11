"use client";

import React, { useEffect, useState } from "react";
import { ShieldCheck, X } from "lucide-react";
import { WHATSAPP_PUBLIC_DOMAIN } from "@cc/ui";
import type { QueueSafetySettings } from "@/app/dashboard/marketing/types";

export const BroadcastQueueSettingsPanel = React.memo(
  function BroadcastQueueSettingsPanel({
    safetySettings,
    savingSafety,
    onClose,
    onSubmit,
  }: {
    safetySettings: QueueSafetySettings;
    savingSafety: boolean;
    onClose: () => void;
    onSubmit: (draft: QueueSafetySettings, e: React.FormEvent) => Promise<void>;
  }) {
    const [draft, setDraft] = useState<QueueSafetySettings>(safetySettings);

    useEffect(() => {
      setDraft(safetySettings);
    }, [safetySettings]);

    return (
      <form
        onSubmit={(e) => void onSubmit(draft, e)}
        className="bg-white rounded-lg border border-emerald-200 p-5 space-y-4 text-xs"
      >
      <div className="flex items-center justify-between gap-3 border-b border-neutral-100 pb-3">
        <div>
          <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#00a884]" />
            <span>WhatsApp Anti-Spam &amp; Account Protection Settings</span>
          </h2>
          <p className="text-neutral-500 mt-0.5">
            Protects {WHATSAPP_PUBLIC_DOMAIN} from quality drops or spam blocks by pacing messages, skipping recent recipients, and auto-pausing on errors.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close safety settings"
          className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center rounded text-neutral-500 hover:text-neutral-700 hover:bg-neutral-100 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div>
          <label htmlFor="safety-daily-cap" className="block font-medium text-neutral-700 mb-1">
            Daily Marketing Message Limit
          </label>
          <input
            id="safety-daily-cap"
            type="number"
            min={10}
            max={100000}
            value={draft.dailyMarketingCap}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                dailyMarketingCap: Number(e.target.value),
              }))
            }
            className="w-full rounded-md border border-neutral-300 px-3 py-2 font-mono"
          />
          <p className="text-[11px] text-neutral-500 mt-1">
            Match your WhatsApp Business daily tier (250, 1,000, or 10,000/day).
          </p>
        </div>

        <div>
          <label htmlFor="safety-skip-hours" className="block font-medium text-neutral-700 mb-1">
            Default Cooldown (Hours)
          </label>
          <input
            id="safety-skip-hours"
            type="number"
            min={0}
            max={720}
            value={draft.skipRecentHours}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                skipRecentHours: Number(e.target.value),
              }))
            }
            className="w-full rounded-md border border-neutral-300 px-3 py-2 font-mono"
          />
          <p className="text-[11px] text-neutral-500 mt-1">
            Skips customers who already received a broadcast recently.
          </p>
        </div>

        <div>
          <label htmlFor="safety-auto-pause" className="block font-medium text-neutral-700 mb-1">
            Auto-Pause After Consecutive Errors
          </label>
          <input
            id="safety-auto-pause"
            type="number"
            min={1}
            max={20}
            value={draft.autoPauseOnConsecutiveFailures}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                autoPauseOnConsecutiveFailures: Number(e.target.value),
              }))
            }
            className="w-full rounded-md border border-neutral-300 px-3 py-2 font-mono"
          />
          <p className="text-[11px] text-neutral-500 mt-1">
            Immediately pauses the queue if WhatsApp returns repeated errors.
          </p>
        </div>

        <div className="flex flex-col justify-between">
          <div>
            <span className="block font-medium text-neutral-700 mb-1">
              Night Quiet Hours (9 PM to 9 AM IST)
            </span>
            <label htmlFor="safety-quiet-hours" className="inline-flex items-center gap-2 mt-1.5 cursor-pointer text-neutral-800 font-medium">
              <input
                id="safety-quiet-hours"
                type="checkbox"
                checked={draft.quietHoursEnabled}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    quietHoursEnabled: e.target.checked,
                  }))
                }
                className="w-4 h-4 accent-[#00a884]"
              />
              <span>Hold marketing sends overnight</span>
            </label>
          </div>
          <button
            type="submit"
            disabled={savingSafety}
            className="mt-3 cc-btn cc-btn-primary w-full min-h-11 sm:min-h-9 cursor-pointer"
          >
            {savingSafety ? "Saving..." : "Save Safety Limits"}
          </button>
        </div>
      </div>
    </form>
    );
  }
);
