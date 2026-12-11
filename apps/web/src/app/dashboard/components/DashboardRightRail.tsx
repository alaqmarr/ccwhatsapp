"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { Archive, AtSign, Flame, Trash2 } from "lucide-react";
import { ConfirmDialog, WhatsAppLogoIcon } from "@cc/ui";
import { Panel } from "./DashboardPrimitives";
import { ago, dayLabel, type Notif } from "./types";

export const DashboardRightRail = React.memo(function DashboardRightRail({
  notifications,
  unreadNotifications,
  busyNotif = false,
  onMarkNotificationsRead,
  onArchiveNotifications,
  onDeleteNotifications,
  inboundLast7Days,
  leadsByCategory,
}: {
  notifications: Notif[];
  unreadNotifications: number;
  busyNotif?: boolean;
  onMarkNotificationsRead: () => void | Promise<void>;
  onArchiveNotifications?: () => void | Promise<void>;
  onDeleteNotifications?: () => void | Promise<void>;
  inboundLast7Days: { day: string; count: number }[];
  leadsByCategory: { category: string; count: number }[];
}) {
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [confirmArchiveAll, setConfirmArchiveAll] = useState(false);
  const maxInbound = useMemo(
    () => Math.max(1, ...inboundLast7Days.map((d) => d.count)),
    [inboundLast7Days]
  );
  const maxCat = useMemo(
    () => Math.max(1, ...leadsByCategory.map((c) => c.count)),
    [leadsByCategory]
  );

  return (
    <div className="min-w-0 w-full space-y-4">
      <Panel
        title={`Mentions & ACRIO replies${unreadNotifications ? ` (${unreadNotifications})` : ""}`}
        icon={<AtSign className="w-4 h-4 text-amber-700" />}
        right={
          notifications.length > 0 ? (
            confirmClearAll ? (
              <div className="flex items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  disabled={busyNotif}
                  onClick={() => {
                    setConfirmClearAll(false);
                    void onDeleteNotifications?.();
                  }}
                  className="min-h-11 sm:min-h-0 px-2.5 py-2 sm:px-2 sm:py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  Delete all
                </button>
                <button
                  type="button"
                  disabled={busyNotif}
                  onClick={() => setConfirmClearAll(false)}
                  className="min-h-11 sm:min-h-0 px-2 py-2 sm:px-1.5 sm:py-0.5 rounded border border-neutral-300 text-neutral-600 hover:bg-neutral-100 font-medium cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                {unreadNotifications > 0 && (
                  <button
                    type="button"
                    disabled={busyNotif}
                    onClick={() => void onMarkNotificationsRead()}
                    className="min-h-11 sm:min-h-0 px-1.5 py-2 sm:px-0 sm:py-0 font-medium text-[#008069] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    Mark read
                  </button>
                )}
                {onArchiveNotifications && (
                  <button
                    type="button"
                    disabled={busyNotif}
                    onClick={() => setConfirmArchiveAll(true)}
                    title="Archive all notifications"
                    className="min-h-11 sm:min-h-0 px-1.5 py-2 sm:px-0 sm:py-0 inline-flex items-center gap-0.5 font-medium text-neutral-600 hover:text-neutral-900 hover:underline cursor-pointer disabled:opacity-50"
                  >
                    <Archive className="w-3 h-3" />
                    <span>Archive all</span>
                  </button>
                )}
                {onDeleteNotifications && (
                  <button
                    type="button"
                    disabled={busyNotif}
                    onClick={() => setConfirmClearAll(true)}
                    title="Delete all notifications"
                    className="min-h-11 sm:min-h-0 px-1.5 py-2 sm:px-0 sm:py-0 inline-flex items-center gap-0.5 font-medium text-rose-700 hover:underline cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Delete all</span>
                  </button>
                )}
              </div>
            )
          ) : undefined
        }
      >
        {notifications.length === 0 ? (
          <p className="p-4 text-center text-xs text-neutral-600">
            Type @ in a chat note to ping a teammate, or @ACRIO to ask ACRIO a question.
          </p>
        ) : (
          <div className="divide-y divide-neutral-100 max-h-72 overflow-y-auto">
            {notifications.map((n) => (
              <Link
                key={n.id}
                href={
                  n.conversationId
                    ? `/dashboard/inbox?chat=${encodeURIComponent(n.conversationId)}`
                    : "/dashboard/tasks"
                }
                className={`block px-4 py-2.5 transition-colors hover:bg-neutral-50 ${n.isRead ? "" : "bg-emerald-50/45"}`}
              >
                <span className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="font-semibold text-neutral-900 inline-flex items-center gap-1.5 min-w-0">
                    {!n.isRead && <span className="cc-live-dot" aria-label="Unread" />}
                    <span className="truncate">
                      {n.type === "ACRIO_REPLY"
                        ? "ACRIO answered you"
                        : n.type === "CALLBACK"
                        ? "New callback request"
                        : n.type === "TASK_REMINDER"
                        ? "Task due now"
                        : n.type === "TASK_ASSIGNED"
                        ? "New task assigned"
                        : `${n.fromName} mentioned you`}
                    </span>
                  </span>
                  <span className="text-neutral-500 tabular-nums shrink-0">{ago(n.createdAt)}</span>
                </span>
                <span className="block text-[11px] text-neutral-600">
                  {n.conversationId
                    ? `Chat with ${n.customerName}`
                    : n.customerName || "Team task"}
                </span>
                <span className="block text-xs text-neutral-700 line-clamp-2">{n.text}</span>
              </Link>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Customer messages, last 7 days" icon={<WhatsAppLogoIcon className="w-4 h-4 text-[#008069]" />}>
        <div className="px-3 sm:px-4 py-3.5 sm:py-4 flex items-end gap-1 sm:gap-2 h-36 min-w-0">
          {inboundLast7Days.map((d, idx) => {
            const isToday = idx === inboundLast7Days.length - 1;
            const pct = Math.max(6, (d.count / maxInbound) * 100);
            return (
              <div
                key={d.day}
                title={`${dayLabel(d.day)}: ${d.count} incoming messages`}
                className="group/bar flex-1 min-w-0 flex flex-col items-center justify-end gap-1 sm:gap-1.5 h-full"
              >
                <span className="text-[10px] sm:text-[11px] font-semibold text-neutral-600 group-hover/bar:text-neutral-900 transition-colors tabular-nums truncate max-w-full">
                  {d.count}
                </span>
                <div className="w-full flex-1 flex items-end min-w-0">
                  <div
                    className={`w-full h-full origin-bottom rounded-t-md transition-colors ${
                      isToday
                        ? "bg-[#008069] group-hover/bar:bg-[#006b57]"
                        : "bg-[#008069]/65 group-hover/bar:bg-[#008069]"
                    }`}
                    style={{
                      transform: `scaleY(${Math.max(0.06, Math.min(1, pct / 100))})`,
                    }}
                  />
                </div>
                <span className={`text-[10px] sm:text-[11px] tabular-nums truncate max-w-full ${isToday ? "font-bold text-neutral-900" : "text-neutral-600"}`}>
                  {dayLabel(d.day)}
                </span>
              </div>
            );
          })}
        </div>
      </Panel>

      <Panel title="Leads & enquiries by topic" icon={<Flame className="w-4 h-4 text-rose-600" />}>
        <div className="p-3.5 sm:p-4 space-y-2.5 min-w-0">
          {leadsByCategory.length === 0 ? (
            <p className="text-xs text-neutral-600 text-center">No recent topic activity.</p>
          ) : (
            leadsByCategory.slice(0, 7).map((c) => (
              <div key={c.category} className="min-w-0">
                <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-600 mb-1 min-w-0">
                  <span className="truncate font-medium min-w-0">{c.category}</span>
                  <span className="font-semibold tabular-nums text-neutral-900 shrink-0">{c.count}</span>
                </div>
                <div className="cc-progress-rail h-1.5">
                  <div
                    className="cc-progress-fill"
                    style={{ width: `${Math.max(4, (c.count / maxCat) * 100)}%` }}
                  />
                </div>
              </div>
            ))
          )}
        </div>
      </Panel>

      <ConfirmDialog
        open={confirmArchiveAll}
        title="Archive all notifications?"
        description="All active notifications will move to your Archived tab. You can restore them anytime."
        confirmLabel="Archive all"
        busy={busyNotif}
        onCancel={() => setConfirmArchiveAll(false)}
        onConfirm={async () => {
          await onArchiveNotifications?.();
          setConfirmArchiveAll(false);
        }}
      />
    </div>
  );
});
