import React from "react";
import type { AuthenticatedUser } from "@cc/auth";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadDashboardPayload } from "@/lib/loaders/core";
import { DashboardClient } from "./DashboardClient";

export async function DashboardDataBoundary({
  user,
}: {
  user: AuthenticatedUser;
}) {
  const initialData = await fetchGoApiOnServer("/api/dashboard", () =>
    loadDashboardPayload(user)
  );
  return <DashboardClient initialData={initialData} />;
}
