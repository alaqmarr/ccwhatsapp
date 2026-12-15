import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { MarketingDataBoundary } from "./MarketingDataBoundary";

export const dynamic = "force-dynamic";

export default async function MarketingAndLinksPage() {
  const user = await requireActiveDashboardAccess("inbox:view");

  return <MarketingDataBoundary user={user} />;
}
