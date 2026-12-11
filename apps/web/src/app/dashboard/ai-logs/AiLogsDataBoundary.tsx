import React from "react";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadAiLogsPayload } from "@/lib/loaders/operations";
import { AiLogsClient } from "./AiLogsClient";

export async function AiLogsDataBoundary() {
  const initialData = await fetchGoApiOnServer("/api/dev/ai-logs?limit=200", () =>
    loadAiLogsPayload({ limit: 200 })
  );
  return (
    <AiLogsClient
      initialData={initialData as React.ComponentProps<typeof AiLogsClient>["initialData"]}
    />
  );
}
