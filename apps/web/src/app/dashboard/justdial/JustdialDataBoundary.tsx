import React from "react";
import {
  ensureDatabasesBootstrapped,
  ensureJustdialLeadsTable,
  getJustdialLeadsStats,
  listActiveNonClientStaff,
  listJustdialLeads,
  type JustdialLeadRecord,
  type JustdialLeadsStats,
} from "@cc/database";
import { isSuperAdminCapable, type UserRole } from "@cc/rbac";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { JustdialClient } from "./JustdialClient";

export async function JustdialDataBoundary({
  currentUserId,
  currentUserRole,
}: {
  currentUserId: string;
  currentUserRole: UserRole;
}) {
  const canManageApiFallback =
    isSuperAdminCapable(currentUserRole) ||
    currentUserRole === "ADMIN" ||
    currentUserRole === "MANAGER";

  const payload = await fetchGoApiOnServer<{
    ok: true;
    leads: JustdialLeadRecord[];
    stats: JustdialLeadsStats;
    staffList: Array<{ id: string; name: string; role: string }>;
    canManageApi: boolean;
    integration: {
      endpointUrl: string;
      guidePdfUrl: string;
      feedbackEmail: string;
    };
  }>("/api/justdial?limit=300", async () => {
    await ensureDatabasesBootstrapped();
    await ensureJustdialLeadsTable();

    const [leads, stats, allStaff] = await Promise.all([
      listJustdialLeads({ limit: 300 }),
      getJustdialLeadsStats(),
      listActiveNonClientStaff().catch(() => []),
    ]);

    return {
      ok: true as const,
      leads,
      stats,
      staffList: allStaff.filter((s) => s.role !== "DEV" || currentUserRole === "DEV"),
      canManageApi: canManageApiFallback,
      integration: {
        endpointUrl: "https://api.ccapl.cc/v1/justdial/leads",
        guidePdfUrl: "/downloads/Classic-Concepts-Justdial-Leads-API-Guide.pdf",
        feedbackEmail:
          process.env.JUSTDIAL_FEEDBACK_EMAIL || "sales@classicconcepts.in",
      },
    };
  });

  return (
    <JustdialClient
      currentUserId={currentUserId}
      currentUserRole={currentUserRole}
      initialLeads={payload.leads}
      initialStats={payload.stats}
      staffList={payload.staffList}
      canManageApi={payload.canManageApi}
      integration={payload.integration}
    />
  );
}
