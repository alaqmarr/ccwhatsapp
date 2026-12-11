import React from "react";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadAutomationsPayload } from "@/lib/loaders/operations";
import { AutomationsClient } from "./AutomationsClient";

export async function AutomationsDataBoundary() {
  const initialData = await fetchGoApiOnServer("/api/automations", () =>
    loadAutomationsPayload()
  );
  return (
    <AutomationsClient
      initialData={
        initialData as React.ComponentProps<typeof AutomationsClient>["initialData"]
      }
    />
  );
}
