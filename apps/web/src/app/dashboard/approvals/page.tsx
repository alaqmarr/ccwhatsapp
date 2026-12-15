import React from "react";
import { redirect } from "next/navigation";
import { isSuperAdminCapable } from "@cc/rbac";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { ApprovalsDataBoundary } from "./ApprovalsDataBoundary";

export const dynamic = "force-dynamic";

export default async function StaffApprovalsPage() {
  const user = await requireActiveDashboardAccess();
  if (!isSuperAdminCapable(user.role)) {
    redirect(user.role === "CLIENT" ? "/dashboard/pricing" : "/dashboard/inbox");
  }

  return <ApprovalsDataBoundary user={user} />;
}
