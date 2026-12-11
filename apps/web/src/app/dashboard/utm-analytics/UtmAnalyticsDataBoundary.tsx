import React from "react";
import type { AuthenticatedUser } from "@cc/auth";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadUtmAnalyticsPayload } from "@/lib/loaders/utm-analytics";
import { UtmAnalyticsClient } from "./UtmAnalyticsClient";

export async function UtmAnalyticsDataBoundary({
  user,
}: {
  user: AuthenticatedUser;
}) {
  const initialData = await fetchGoApiOnServer(
    "/api/utm-analytics?range=30d&brand=ALL&includeBots=0",
    () =>
      loadUtmAnalyticsPayload({
        range: "30d",
        brand: "ALL",
        includeBots: false,
      })
  );

  return (
    <UtmAnalyticsClient
      initialData={initialData}
      userRole={user.role}
    />
  );
}
