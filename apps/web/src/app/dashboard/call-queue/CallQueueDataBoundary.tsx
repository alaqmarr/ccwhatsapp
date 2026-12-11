import React from "react";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadCallQueuePayload } from "@/lib/loaders/operations";
import { CallQueueClient } from "./CallQueueClient";

type CallQueueUser = Parameters<typeof loadCallQueuePayload>[0];

export async function CallQueueDataBoundary({ user }: { user: CallQueueUser }) {
  const initialData = await fetchGoApiOnServer("/api/call-queue", () =>
    loadCallQueuePayload(user)
  );
  return (
    <CallQueueClient
      initialData={
        initialData as React.ComponentProps<typeof CallQueueClient>["initialData"]
      }
    />
  );
}
