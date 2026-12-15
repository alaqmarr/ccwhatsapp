import React from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { TeamsDataBoundary } from "./TeamsDataBoundary";

export const dynamic = "force-dynamic";

export default async function TeamsAndEscalationPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }
  if (!hasPermission(user.role, "inbox:view", user.status)) {
    redirect("/onboarding");
  }

  const canManage = ["DEV", "SUPERADMIN", "ADMIN", "MANAGER"].includes(user.role);

  return <TeamsDataBoundary canManage={canManage} />;
}
