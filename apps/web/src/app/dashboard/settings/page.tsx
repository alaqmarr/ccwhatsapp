import React, { Suspense } from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import SettingsLoading from "./loading";
import { SettingsDataBoundary } from "./SettingsDataBoundary";

export const dynamic = "force-dynamic";

export default async function SettingsDashboardPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login");
  }
  if (!hasPermission(user.role, "settings:organization", user.status)) {
    redirect("/dashboard/inbox");
  }

  return (
    <Suspense fallback={<SettingsLoading />}>
      <SettingsDataBoundary />
    </Suspense>
  );
}
