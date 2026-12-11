import React from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { UtmAnalyticsDataBoundary } from "./UtmAnalyticsDataBoundary";

export const dynamic = "force-dynamic";

export default async function UtmAnalyticsDashboardPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login");
  }
  if (!hasPermission(user.role, "analytics:view", user.status)) {
    redirect("/dashboard/inbox");
  }

  return <UtmAnalyticsDataBoundary user={user} />;
}
