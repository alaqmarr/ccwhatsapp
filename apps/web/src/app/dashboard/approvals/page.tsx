import React from "react";
import { redirect } from "next/navigation";
import { isSuperAdminCapable } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { ApprovalsDataBoundary } from "./ApprovalsDataBoundary";

export const dynamic = "force-dynamic";

export default async function StaffApprovalsPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login");
  }
  if (!isSuperAdminCapable(user.role)) {
    redirect("/dashboard/inbox");
  }

  return <ApprovalsDataBoundary user={user} />;
}
