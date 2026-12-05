"use client";

import React from "react";
import { AiThinkingOrb } from "@cc/ui";
import type {
  ChatMessage,
  StaffOption,
  TeamMemberPhotoEntry,
} from "@/lib/inbox-server-data";
import {
  formatDateTimeShort,
  resolveStaffPhotoForSender,
} from "./inbox-helpers";
import { StaffAvatar } from "./StaffAvatar";

function formatAssignmentVerb(source: string, isSystemAsg: boolean): string {
  if (isSystemAsg) {
    return source === "RETURN_TO_SYSTEM" || source === "MANUAL_ASSIGN"
      ? "Returned to"
      : "Auto-reply";
  }
  switch (source) {
    case "STAFF_TAKEOVER":
      return "Took over";
    case "AUTO_ESCALATION":
      return "Escalated to";
    case "ACRIO_HANDOFF":
      return "Connected to";
    case "REOPEN":
      return "Reopened for";
    case "OUTBOUND_START":
      return "Started by";
    default:
      return "Assigned to";
  }
}

function formatFirstResponseShort(secondsRaw: unknown): string | null {
  if (secondsRaw === null || secondsRaw === undefined) return null;
  const secs = Number(secondsRaw);
  if (!Number.isFinite(secs) || secs <= 0) return null;
  if (secs < 60) return `Replied in ${Math.round(secs)}s`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `Replied in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `Replied in ${hrs}h ${remMins}m` : `Replied in ${hrs}h`;
}

export const AssignmentEventCard = React.memo(function AssignmentEventCard({
  message: m,
  staffList,
  teamPhotos,
}: {
  message: ChatMessage;
  conversationStatus: string;
  nowMs: number;
  staffList?: StaffOption[];
  teamPhotos?: TeamMemberPhotoEntry[];
}) {
  const meta = (m.metadata || {}) as Record<string, unknown>;
  const toStaffId = meta.toStaffId ? String(meta.toStaffId) : "";
  const toStaffName = meta.toStaffName ? String(meta.toStaffName) : "Staff";
  const toTeamName = meta.toTeamName ? String(meta.toTeamName) : "Sales Team";
  const fromStaffName = meta.fromStaffName ? String(meta.fromStaffName) : "";
  const assignedByName = meta.assignedByName ? String(meta.assignedByName) : "";
  const assignmentSource = meta.assignmentSource
    ? String(meta.assignmentSource)
    : "";
  const reason = meta.reason ? String(meta.reason).trim() : "";
  const assignedAtIso = meta.assignedAt ? String(meta.assignedAt) : m.createdAt;
  const firstResponseLabel = formatFirstResponseShort(meta.firstResponseSeconds);

  const isSystemAsg = toStaffId === "ACRIO";
  const isEscalation = !isSystemAsg && assignmentSource === "AUTO_ESCALATION";
  const actionVerb = formatAssignmentVerb(assignmentSource, isSystemAsg);
  const staffPhotoUrl = !isSystemAsg
    ? resolveStaffPhotoForSender(toStaffName, staffList, teamPhotos)
    : null;

  const tooltipParts: string[] = [
    isSystemAsg
      ? `${actionVerb} ACRIO`
      : `${actionVerb} ${toStaffName} (${toTeamName})`,
  ];
  if (fromStaffName && fromStaffName !== toStaffName) {
    tooltipParts.push(`From: ${fromStaffName}`);
  }
  if (
    assignedByName &&
    assignedByName !== toStaffName &&
    assignedByName.toLowerCase() !== "system"
  ) {
    tooltipParts.push(`By: ${assignedByName}`);
  }
  if (firstResponseLabel) {
    tooltipParts.push(firstResponseLabel);
  }
  if (reason) {
    tooltipParts.push(reason);
  }
  const tooltipText = tooltipParts.join(" | ");

  return (
    <div className="flex items-center justify-center gap-2.5 my-2 px-2">
      <span
        aria-hidden="true"
        className="hidden sm:block flex-1 max-w-[64px] h-px bg-gradient-to-r from-transparent to-[#cfc8bc]/80"
      />
      <div
        data-tooltip={tooltipText}
        className={`inline-flex items-center gap-2 pl-1.5 pr-3 py-1 rounded-full max-w-[94%] sm:max-w-[82%] shadow-[0_1px_3px_rgba(17,27,33,0.06)] backdrop-blur-xs border ${
          isSystemAsg
            ? "bg-white/95 border-[#008069]/25"
            : isEscalation
            ? "bg-amber-50/95 border-amber-300/80"
            : "bg-white/95 border-[#d1d7db]/90"
        }`}
      >
        {isSystemAsg ? (
          <span className="w-6 h-6 rounded-full bg-[#e8f5f0] border border-[#008069]/20 inline-flex items-center justify-center shrink-0">
            <AiThinkingOrb
              state="breathing"
              size={20}
              theme="light"
              paused
              label="Auto-reply (ACRIO)"
            />
          </span>
        ) : (
          <span className="relative inline-flex shrink-0">
            <StaffAvatar
              name={toStaffName}
              photoUrl={staffPhotoUrl}
              size="xs"
              className="w-6 h-6 ring-1 ring-[#008069]/20"
            />
            <span
              aria-hidden="true"
              className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ring-1 ring-white ${
                isEscalation ? "bg-amber-500" : "bg-[#00a884]"
              }`}
            />
          </span>
        )}

        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] leading-snug min-w-0">
          {isSystemAsg ? (
            <>
              <span className="font-semibold text-[#111b21]">ACRIO</span>
              <span className="px-1.5 py-0.5 rounded-md bg-[#e8f5f0] text-[#006b57] text-[10.5px] font-semibold leading-none">
                {actionVerb}
              </span>
            </>
          ) : (
            <>
              <span className="text-[#54656f] text-[11px]">{actionVerb}</span>
              <span className="font-semibold text-[#111b21] truncate">
                {toStaffName}
              </span>
              <span className="px-1.5 py-0.5 rounded-md bg-[#f0f2f5] text-[#54656f] text-[10.5px] font-medium leading-none">
                {toTeamName}
              </span>
              {firstResponseLabel && (
                <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-800 text-[10.5px] font-medium leading-none">
                  {firstResponseLabel}
                </span>
              )}
            </>
          )}
          <span
            aria-hidden="true"
            className="w-px h-3 bg-[#d1d7db] mx-0.5 shrink-0"
          />
          <span className="text-[11px] text-[#667781] tabular-nums shrink-0">
            {formatDateTimeShort(assignedAtIso)}
          </span>
        </div>
      </div>
      <span
        aria-hidden="true"
        className="hidden sm:block flex-1 max-w-[64px] h-px bg-gradient-to-l from-transparent to-[#cfc8bc]/80"
      />
    </div>
  );
});
