import React from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { FailedMessagesDataBoundary } from "./FailedMessagesDataBoundary";

export const dynamic = "force-dynamic";

export default async function FailedMessagesPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login?next=/dashboard/failed-messages");
  }
  if (!hasPermission(user.role, "inbox:view", user.status)) {
    redirect("/dashboard/inbox");
  }

  return <FailedMessagesDataBoundary user={user} />;
}
