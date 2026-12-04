import React from "react";
import type { AuthenticatedUser } from "@cc/auth";
import { loadUtmAnalyticsPayload } from "@/lib/loaders/utm-analytics";
import { UtmAnalyticsClient } from "./UtmAnalyticsClient";

export async function UtmAnalyticsDataBoundary({
  user,
}: {
  user: AuthenticatedUser;
}) {
  const initialData = await loadUtmAnalyticsPayload({
    range: "30d",
    brand: "ALL",
    includeBots: false,
  });

  return (
    <UtmAnalyticsClient
      initialData={initialData}
      userRole={user.role}
    />
  );
}
