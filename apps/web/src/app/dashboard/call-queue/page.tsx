import React from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { CallQueueDataBoundary } from "./CallQueueDataBoundary";

export const dynamic = "force-dynamic";

export default async function CallQueuePage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }
  if (user.status !== "ACTIVE") {
    redirect("/onboarding");
  }
  if (!hasPermission(user.role, "call_queue:view", user.status)) {
    redirect(user.role === "CLIENT" ? "/dashboard/pricing" : "/dashboard/inbox");
  }

  return <CallQueueDataBoundary user={user} />;
}
