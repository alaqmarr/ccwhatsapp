import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { UtmAnalyticsDataBoundary } from "./UtmAnalyticsDataBoundary";

export const dynamic = "force-dynamic";

export default async function UtmAnalyticsDashboardPage() {
  const user = await requireActiveDashboardAccess("analytics:view");

  return <UtmAnalyticsDataBoundary user={user} />;
}
