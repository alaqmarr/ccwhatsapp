import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { TemplatesDataBoundary } from "./TemplatesDataBoundary";

export const dynamic = "force-dynamic";

export default async function TemplatesStudioPage() {
  const user = await requireActiveDashboardAccess("templates:manage");

  return <TemplatesDataBoundary user={user} />;
}
