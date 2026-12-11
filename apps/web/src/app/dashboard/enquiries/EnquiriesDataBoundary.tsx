import type React from "react";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadEnquiriesPayload } from "@/lib/loaders/operations";
import { EnquiriesClient } from "./EnquiriesClient";

export async function EnquiriesDataBoundary() {
  const initialData = await fetchGoApiOnServer("/api/enquiries?limit=300", () =>
    loadEnquiriesPayload({ limit: 300 })
  );
  return (
    <EnquiriesClient
      initialData={
        initialData as React.ComponentProps<typeof EnquiriesClient>["initialData"]
      }
    />
  );
}
