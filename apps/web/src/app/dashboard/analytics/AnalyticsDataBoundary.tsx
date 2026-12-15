import type React from "react";
import type { AuthenticatedUser } from "@cc/auth";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadAnalyticsPayload } from "@/lib/loaders/analytics";
import { AnalyticsClient } from "./AnalyticsClient";

export async function AnalyticsDataBoundary({
  user,
}: {
  user: AuthenticatedUser;
}) {
  const initialData = await fetchGoApiOnServer(
    "/api/analytics?range=30d&teamId=ALL",
    () =>
      loadAnalyticsPayload(user, {
        range: "30d",
        teamId: "ALL",
      })
  );
  return (
    <AnalyticsClient
      isDev={user.role === "DEV"}
      isClient={user.role === "CLIENT"}
      initialData={
        initialData as React.ComponentProps<typeof AnalyticsClient>["initialData"]
      }
    />
  );
}
