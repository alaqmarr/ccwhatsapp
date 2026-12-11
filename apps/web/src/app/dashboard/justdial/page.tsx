import React from "react";
import { redirect } from "next/navigation";
import {
  ensureDatabasesBootstrapped,
  ensureJustdialLeadsTable,
  getJustdialLeadsStats,
  listActiveNonClientStaff,
  listJustdialLeads,
  type JustdialLeadRecord,
  type JustdialLeadsStats,
} from "@cc/database";
import { hasPermission, isSuperAdminCapable } from "@cc/rbac";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { getCurrentUser } from "@/lib/session";
import { JustdialClient } from "./JustdialClient";

export const dynamic = "force-dynamic";

export default async function JustdialLeadsPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login");
  }
  if (!hasPermission(user.role, "inbox:view", user.status)) {
    redirect("/dashboard/pricing");
  }

  const canManageApiFallback =
    isSuperAdminCapable(user.role) ||
    user.role === "ADMIN" ||
    user.role === "MANAGER";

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
      staffList: allStaff.filter((s) => s.role !== "DEV" || user.role === "DEV"),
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
      currentUserId={user.id}
      currentUserRole={user.role}
      initialLeads={payload.leads}
      initialStats={payload.stats}
      staffList={payload.staffList}
      canManageApi={payload.canManageApi}
      integration={payload.integration}
    />
  );
}
