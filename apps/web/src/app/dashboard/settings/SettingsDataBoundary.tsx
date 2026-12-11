import React from "react";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadPlatformSettingsPayload } from "@/lib/loaders/operations";
import { SettingsClient } from "./SettingsClient";

export async function SettingsDataBoundary() {
  const initialData = await fetchGoApiOnServer("/api/settings", () =>
    loadPlatformSettingsPayload()
  );
  return <SettingsClient initialData={initialData} />;
}
