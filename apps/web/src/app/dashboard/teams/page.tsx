import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { TeamsDataBoundary } from "./TeamsDataBoundary";

export const dynamic = "force-dynamic";

export default async function TeamsAndEscalationPage() {
  const user = await requireActiveDashboardAccess("inbox:view");

  const canManage = ["DEV", "SUPERADMIN", "ADMIN", "MANAGER"].includes(user.role);

  return <TeamsDataBoundary canManage={canManage} />;
}
