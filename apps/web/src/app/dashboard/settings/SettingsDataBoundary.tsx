import React from "react";
import { loadPlatformSettingsPayload } from "@/lib/loaders/operations";
import { SettingsClient } from "./SettingsClient";

export async function SettingsDataBoundary() {
  const initialData = await loadPlatformSettingsPayload();
  return <SettingsClient initialData={initialData} />;
}
