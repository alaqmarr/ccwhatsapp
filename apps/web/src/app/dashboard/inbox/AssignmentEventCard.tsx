"use client";

import React from "react";
import { UserCheck } from "lucide-react";
import { AiThinkingOrb } from "@cc/ui";
import type { ChatMessage } from "@/lib/inbox-server-data";
import { formatDateTimeShort } from "./inbox-helpers";

export const AssignmentEventCard = React.memo(function AssignmentEventCard({
  message: m,
}: {
  message: ChatMessage;
  conversationStatus: string;
  nowMs: number;
}) {
  const meta = (m.metadata || {}) as Record<string, unknown>;
  const toStaffId = meta.toStaffId ? String(meta.toStaffId) : "";
  const toStaffName = meta.toStaffName ? String(meta.toStaffName) : "Staff";
  const toTeamName = meta.toTeamName ? String(meta.toTeamName) : "Sales Team";
  const assignedAtIso = meta.assignedAt ? String(meta.assignedAt) : m.createdAt;
  const isSystemAsg = toStaffId === "ACRIO";

  return (
    <div className="flex justify-center my-1">
      <div className="inline-flex flex-wrap items-center justify-center gap-1.5 px-3 py-1 rounded-full max-w-[92%] sm:max-w-[78%] bg-white/95 border border-[#d1d7db]/80 cc-bubble-surface text-[11px] text-[#54656f]">
        {isSystemAsg ? (
          <AiThinkingOrb
            state="breathing"
            size={20}
            theme="light"
            paused
            label="Auto-reply (ACRIO)"
          />
        ) : (
          <UserCheck className="w-3 h-3 text-[#008069] shrink-0" />
        )}
        <span className="font-medium text-[#111b21]">
          {isSystemAsg ? "Auto-reply (ACRIO)" : `${toStaffName} (${toTeamName})`}
        </span>
        <span>•</span>
        <span className="tabular-nums">{formatDateTimeShort(assignedAtIso)}</span>
      </div>
    </div>
  );
});
