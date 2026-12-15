import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { SettingsDataBoundary } from "./SettingsDataBoundary";

export const dynamic = "force-dynamic";

export default async function SettingsDashboardPage() {
  await requireActiveDashboardAccess("settings:organization");

  return <SettingsDataBoundary />;
}
