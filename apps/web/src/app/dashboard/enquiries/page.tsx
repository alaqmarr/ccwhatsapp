import React from "react";
import { redirect } from "next/navigation";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { EnquiriesDataBoundary } from "./EnquiriesDataBoundary";

export const dynamic = "force-dynamic";

export default async function UnifiedWebsiteEnquiriesPage() {
  const user = await requireActiveDashboardAccess();
  if (user.role === "CLIENT") {
    redirect("/dashboard/pricing");
  }

  return <EnquiriesDataBoundary />;
}
