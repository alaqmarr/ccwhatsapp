import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { AiTrainingDataBoundary } from "./AiTrainingDataBoundary";

export const dynamic = "force-dynamic";

export default async function AiTrainingPage() {
  const user = await requireActiveDashboardAccess("inbox:view");

  return <AiTrainingDataBoundary user={user} />;
}
