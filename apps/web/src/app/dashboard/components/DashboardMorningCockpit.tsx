"use client";

import React from "react";
import Link from "next/link";
import { Check, CheckSquare, Phone, PhoneCall } from "lucide-react";
import { formatDateTimeShortIst } from "@cc/ui";
import { Panel } from "./DashboardPrimitives";
import { ago, type DashboardCallQueueItem, type DashboardTaskItem } from "./types";

function formatPriorityLabel(priority: string): string {
  switch (priority) {
    case "URGENT":
      return "Urgent";
    case "HIGH":
      return "High";
    case "LOW":
      return "Low";
    case "NORMAL":
      return "Normal";
    default:
      return priority;
  }
}

export const DashboardMorningCockpit = React.memo(function DashboardMorningCockpit({
  myTasks,
  myCallQueue,
  busyTaskId,
  onMarkTaskDone,
}: {
  myTasks: DashboardTaskItem[];
  myCallQueue: DashboardCallQueueItem[];
  busyTaskId: string | null;
  onMarkTaskDone: (taskId: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 min-w-0">
      <Panel
        title={`My Tasks due (${myTasks.length})`}
        icon={<CheckSquare className="w-4 h-4 text-[#008069]" />}
        right={
          <Link
            href="/dashboard/tasks"
            className="text-xs font-semibold text-[#008069] hover:underline"
          >
            All tasks
          </Link>
        }
      >
        {myTasks.length === 0 ? (
          <div className="px-4 py-4 text-xs text-neutral-600 flex items-center justify-between gap-2">
            <span>No overdue or today tasks waiting for you.</span>
            <Link
              href="/dashboard/tasks"
              className="text-[#008069] font-semibold hover:underline shrink-0"
            >
              Add task
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-neutral-100 max-h-64 overflow-y-auto">
            {myTasks.map((t) => (
              <div
                key={t.id}
                className="px-3.5 sm:px-4 py-2.5 flex items-center justify-between gap-2.5 sm:gap-3 min-w-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {t.isOverdue && (
                      <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[11px] font-bold">
                        Overdue
                      </span>
                    )}
                    {t.priority !== "NORMAL" && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-bold">
                        {formatPriorityLabel(t.priority)}
                      </span>
                    )}
                    <span className="text-xs font-semibold text-neutral-900 truncate">
                      {t.title}
                    </span>
                  </div>
                  <div className="text-[11px] text-neutral-600 truncate mt-0.5">
                    {t.customerName ? `${t.customerName} • ` : ""}
                    {t.dueAt ? formatDateTimeShortIst(t.dueAt) : t.dueLabel || "Today"}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {t.conversationId && (
                    <Link
                      href={`/dashboard/inbox?chat=${encodeURIComponent(t.conversationId)}`}
                      className="cc-press inline-flex items-center min-h-11 sm:min-h-0 px-3 sm:px-2 py-1 rounded-md border border-neutral-200 bg-white hover:bg-neutral-50 text-[11px] font-medium text-neutral-700"
                    >
                      Chat
                    </Link>
                  )}
                  <button
                    type="button"
                    disabled={busyTaskId === t.id}
                    onClick={() => onMarkTaskDone(t.id)}
                    title="Mark done"
                    className="cc-press inline-flex items-center gap-1 min-h-11 sm:min-h-0 px-3 sm:px-2 py-1 rounded-md bg-[#008069] hover:bg-[#006b57] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Check className="w-3 h-3" />
                    <span>Done</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel
        title={`My Call Queue (${myCallQueue.length})`}
        icon={<PhoneCall className="w-4 h-4 text-sky-700" />}
        right={
          <Link
            href="/dashboard/call-queue"
            className="text-xs font-semibold text-[#008069] hover:underline"
          >
            Open queue
          </Link>
        }
      >
        {myCallQueue.length === 0 ? (
          <div className="px-4 py-4 text-xs text-neutral-600 flex items-center justify-between gap-2">
            <span>No pending customer calls in your queue.</span>
            <Link
              href="/dashboard/call-queue"
              className="text-[#008069] font-semibold hover:underline shrink-0"
            >
              View queue
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-neutral-100 max-h-64 overflow-y-auto">
            {myCallQueue.map((c) => (
              <div
                key={c.id}
                className="px-3.5 sm:px-4 py-2.5 flex items-center justify-between gap-2.5 sm:gap-3 min-w-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {c.priority !== "NORMAL" && (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${
                          c.priority === "URGENT"
                            ? "bg-rose-100 text-rose-800"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {formatPriorityLabel(c.priority)}
                      </span>
                    )}
                    <span className="text-xs font-semibold text-neutral-900 truncate">
                      {c.customerName}
                    </span>
                    <span className="text-[11px] text-neutral-500">
                      {ago(c.createdAt)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-600 mt-0.5 min-w-0">
                    {c.customerPhone && (
                      <a
                        href={`tel:${c.customerPhone}`}
                        className="inline-flex items-center gap-1 font-medium text-[#008069] hover:underline shrink-0"
                      >
                        <Phone className="w-3 h-3" />
                        <span>{c.customerPhone}</span>
                      </a>
                    )}
                    {c.productTopic && <span className="truncate max-w-full">• {c.productTopic}</span>}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {c.conversationId && (
                    <Link
                      href={`/dashboard/inbox?chat=${encodeURIComponent(c.conversationId)}`}
                      className="cc-press inline-flex items-center min-h-11 sm:min-h-0 px-3 sm:px-2 py-1 rounded-md border border-neutral-200 bg-white hover:bg-neutral-50 text-[11px] font-medium text-neutral-700"
                    >
                      Chat
                    </Link>
                  )}
                  <Link
                    href="/dashboard/call-queue"
                    className="cc-press inline-flex items-center min-h-11 sm:min-h-0 px-3 sm:px-2 py-1 rounded-md bg-neutral-900 hover:bg-neutral-800 text-white text-[11px] font-semibold"
                  >
                    Handle
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
});
