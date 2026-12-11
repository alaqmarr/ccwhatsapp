import type React from "react";
import type { AuthenticatedUser } from "@cc/auth";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadMarketingPayload } from "@/lib/loaders/crm";
import { MarketingClient } from "./MarketingClient";

export async function MarketingDataBoundary({
  user,
}: {
  user: AuthenticatedUser;
}) {
  const initialData = await fetchGoApiOnServer("/api/marketing", () =>
    loadMarketingPayload(user)
  );
  return (
    <MarketingClient
      initialData={
        initialData as React.ComponentProps<typeof MarketingClient>["initialData"]
      }
    />
  );
}
