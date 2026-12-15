import React from "react";
import { redirect } from "next/navigation";
import { isDevRole } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { DevDataBoundary } from "./DevDataBoundary";

export const dynamic = "force-dynamic";

export default async function DevProfitAndOpsPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }
  if (user.status !== "ACTIVE") {
    redirect("/onboarding");
  }
  if (!isDevRole(user.role)) {
    redirect(user.role === "CLIENT" ? "/dashboard/pricing" : "/dashboard/inbox");
  }

  return <DevDataBoundary user={user} />;
}
