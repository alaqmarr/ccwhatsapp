"use client";

import React from "react";
import Link from "next/link";
import { Mail, Trophy } from "lucide-react";
import { ClassicConceptsMark, ClassicEdgeMark } from "@cc/ui";
import { useIsDesktopMd } from "@/lib/use-media-query";
import { Panel } from "./DashboardPrimitives";
import { ago, fmtDuration, type Metrics, type RecentEnquiry } from "./types";

function formatRoleLabel(role: string): string {
  switch (role) {
    case "DEV":
      return "Developer";
    case "SUPERADMIN":
      return "Superadmin";
    case "MANAGER":
      return "Manager";
    case "ADMIN":
      return "Admin";
    case "STAFF":
      return "Staff";
    case "CLIENT":
      return "Client";
    default:
      return role;
  }
}

export const DashboardEnquiriesAndTeam = React.memo(function DashboardEnquiriesAndTeam({
  recentEnquiries,
  websiteEnquiriesTotal,
  canSeeTeam,
  team,
  viewerId,
}: {
  recentEnquiries: RecentEnquiry[];
  websiteEnquiriesTotal?: number;
  canSeeTeam: boolean;
  team: Metrics[];
  viewerId: string;
}) {
  const isDesktopMd = useIsDesktopMd();
  return (
    <>
      {/* Website Enquiries across Classic Concepts & Classic Edge 53 */}
      <Panel
        title="Recent website enquiries (CC + CE53)"
        icon={<Mail className="w-4 h-4 text-[#008069]" />}
        right={
          <Link
            href="/dashboard/enquiries"
            className="text-xs font-semibold text-[#008069] hover:underline"
          >
            Manage & reply ({websiteEnquiriesTotal ?? recentEnquiries.length}) →
          </Link>
        }
      >
        {recentEnquiries.length === 0 ? (
          <p className="p-4 text-center text-xs text-neutral-600">
            No website enquiries synced yet.
          </p>
        ) : (
          <div className="divide-y divide-neutral-100 max-h-72 overflow-y-auto">
            {recentEnquiries.map((eq) => (
              <Link
                key={eq.id}
                href="/dashboard/enquiries"
                className="px-3.5 sm:px-4 py-2.5 flex items-start justify-between gap-2.5 sm:gap-3 hover:bg-neutral-50 min-w-0 w-full overflow-hidden"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold ${
                        eq.brand === "CLASSIC_EDGE_53"
                          ? "bg-sky-100 text-sky-800"
                          : "bg-[#e8f5f0] text-[#008069]"
                      }`}
                    >
                      {eq.brand === "CLASSIC_EDGE_53" ? (
                        <ClassicEdgeMark size={12} />
                      ) : (
                        <ClassicConceptsMark size={12} />
                      )}
                      <span>{eq.brand === "CLASSIC_EDGE_53" ? "CE53" : "CC"}</span>
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${
                        eq.status === "Replied"
                          ? "bg-neutral-100 text-neutral-600"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {eq.status}
                    </span>
                    <span className="text-sm font-semibold text-neutral-900 truncate">
                      {eq.customerName}
                    </span>
                    {eq.productName && (
                      <span className="text-xs text-neutral-600 truncate">
                        • {eq.productName}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-neutral-600 truncate mt-0.5">{eq.message}</div>
                </div>
                <span className="text-[11px] text-neutral-500 shrink-0">{ago(eq.createdAt)}</span>
              </Link>
            ))}
          </div>
        )}
      </Panel>

      {/* Team performance: placed directly inside the main column to use vertical space cleanly */}
      {canSeeTeam && (
        <Panel title="Team performance" icon={<Trophy className="w-4 h-4 text-amber-600" />}>
          {!isDesktopMd ? (
            <div className="divide-y divide-neutral-100">
              {team.map((t) => (
                <div
                  key={t.staffId}
                  className={`p-3.5 space-y-2.5 min-w-0 ${t.staffId === viewerId ? "bg-emerald-50/40" : ""}`}
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-neutral-900 truncate">{t.name}</div>
                      <div className="text-[11px] text-neutral-600">{formatRoleLabel(t.role)}</div>
                    </div>
                    <span className="text-[11px] font-semibold text-[#008069] tabular-nums shrink-0">
                      {t.openChats} open
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 sm:gap-2 text-[11px] text-neutral-600 min-w-0">
                    <div className="min-w-0 rounded-lg bg-neutral-50/90 border border-neutral-100 px-2 py-1.5">
                      <div className="text-[10px] text-neutral-500 truncate">Today / 30d</div>
                      <div className="font-semibold text-neutral-900 tabular-nums truncate">
                        {t.resolvedToday} / {t.resolved30d}
                      </div>
                    </div>
                    <div className="min-w-0 rounded-lg bg-neutral-50/90 border border-neutral-100 px-2 py-1.5">
                      <div className="text-[10px] text-neutral-500 truncate">Avg reply</div>
                      <div className="font-semibold text-neutral-900 tabular-nums truncate">
                        {fmtDuration(t.avgFirstResponseSec)}
                      </div>
                    </div>
                    <div className="min-w-0 rounded-lg bg-neutral-50/90 border border-neutral-100 px-2 py-1.5">
                      <div className="text-[10px] text-neutral-500 truncate">7d / Calls</div>
                      <div className="font-semibold text-neutral-900 tabular-nums truncate">
                        {t.replies7d} / {t.callbacksDone30d}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs min-w-[540px]">
                <thead>
                  <tr className="text-left text-xs text-neutral-600 bg-neutral-50">
                    <th className="px-3.5 py-2 font-semibold">Teammate</th>
                    <th className="px-2 py-2 font-semibold text-right">Open</th>
                    <th className="px-2 py-2 font-semibold text-right">Today</th>
                    <th className="px-2 py-2 font-semibold text-right">30d</th>
                    <th className="px-2 py-2 font-semibold text-right">Avg 1st reply</th>
                    <th className="px-2 py-2 font-semibold text-right">Replies 7d</th>
                    <th className="px-2 py-2 font-semibold text-right">Assigned</th>
                    <th className="px-3.5 py-2 font-semibold text-right">Calls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {team.map((t) => (
                    <tr key={t.staffId} className={t.staffId === viewerId ? "bg-emerald-50/40" : ""}>
                      <td className="px-3.5 py-2">
                        <div className="font-semibold text-neutral-900">{t.name}</div>
                        <div className="text-[11px] text-neutral-600">{formatRoleLabel(t.role)}</div>
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">{t.openChats}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{t.resolvedToday}</td>
                      <td className="px-2 py-2 text-right tabular-nums font-semibold">{t.resolved30d}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{fmtDuration(t.avgFirstResponseSec)}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{t.replies7d}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{t.assignments30d}</td>
                      <td className="px-3.5 py-2 text-right tabular-nums">{t.callbacksDone30d}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
    </>
  );
});
