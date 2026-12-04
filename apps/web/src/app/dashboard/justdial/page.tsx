import React from "react";
import { redirect } from "next/navigation";
import {
  ensureDatabasesBootstrapped,
  ensureJustdialLeadsTable,
  getJustdialLeadsStats,
  listActiveNonClientStaff,
  listJustdialLeads,
} from "@cc/database";
import { hasPermission, isSuperAdminCapable } from "@cc/rbac";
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

  await ensureDatabasesBootstrapped();
  await ensureJustdialLeadsTable();

  const [leads, stats, allStaff] = await Promise.all([
    listJustdialLeads({ limit: 300 }),
    getJustdialLeadsStats(),
    listActiveNonClientStaff().catch(() => []),
  ]);

  const staffList = allStaff.filter(
    (s) => s.role !== "DEV" || user.role === "DEV"
  );
  const canManageApi =
    isSuperAdminCapable(user.role) ||
    user.role === "ADMIN" ||
    user.role === "MANAGER";

  return (
    <JustdialClient
      currentUserId={user.id}
      currentUserRole={user.role}
      initialLeads={leads}
      initialStats={stats}
      staffList={staffList}
      canManageApi={canManageApi}
      integration={{
        endpointUrl: "https://api.ccapl.cc/v1/justdial/leads",
        guidePdfUrl: "/downloads/Classic-Concepts-Justdial-Leads-API-Guide.pdf",
        feedbackEmail:
          process.env.JUSTDIAL_FEEDBACK_EMAIL || "sales@classicconcepts.in",
      }}
    />
  );
}
