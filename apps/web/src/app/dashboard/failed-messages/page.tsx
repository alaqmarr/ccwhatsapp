import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { FailedMessagesDataBoundary } from "./FailedMessagesDataBoundary";

export const dynamic = "force-dynamic";

export default async function FailedMessagesPage() {
  const user = await requireActiveDashboardAccess("inbox:view", {
    loginRedirect: "/login?next=/dashboard/failed-messages",
  });

  return <FailedMessagesDataBoundary user={user} />;
}
