import React from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { MarketingDataBoundary } from "./MarketingDataBoundary";

export const dynamic = "force-dynamic";

export default async function MarketingAndLinksPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login");
  }
  if (!hasPermission(user.role, "inbox:view", user.status)) {
    redirect("/dashboard/inbox");
  }

  return <MarketingDataBoundary user={user} />;
}
