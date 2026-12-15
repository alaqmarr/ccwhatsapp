import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { AutomationsDataBoundary } from "./AutomationsDataBoundary";

export const dynamic = "force-dynamic";

export default async function AutomationsPage() {
  await requireActiveDashboardAccess("automations:manage");

  return <AutomationsDataBoundary />;
}
