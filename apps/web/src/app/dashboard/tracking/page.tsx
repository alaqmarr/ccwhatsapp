import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { TrackingDataBoundary } from "./TrackingDataBoundary";

export const dynamic = "force-dynamic";

export default async function OrderTrackingDashboardPage() {
  await requireActiveDashboardAccess("crm:view_customer_360");

  return <TrackingDataBoundary />;
}
