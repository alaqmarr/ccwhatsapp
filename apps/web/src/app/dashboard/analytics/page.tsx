import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { AnalyticsDataBoundary } from "./AnalyticsDataBoundary";

export const dynamic = "force-dynamic";

export default async function AnalyticsDashboardPage() {
  const user = await requireActiveDashboardAccess("analytics:view");

  return <AnalyticsDataBoundary user={user} />;
}
