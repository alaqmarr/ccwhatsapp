import React from "react";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadTrackingPayload } from "@/lib/loaders/operations";
import { TrackingClient } from "./TrackingClient";

export async function TrackingDataBoundary() {
  const initialData = await fetchGoApiOnServer("/api/tracking?limit=300", () =>
    loadTrackingPayload({ limit: 300 })
  );
  return (
    <TrackingClient
      initialData={
        initialData as React.ComponentProps<typeof TrackingClient>["initialData"]
      }
    />
  );
}
