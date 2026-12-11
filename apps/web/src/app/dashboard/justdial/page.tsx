import React, { Suspense } from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { JustdialDataBoundary } from "./JustdialDataBoundary";
import JustdialLoading from "./loading";

export const dynamic = "force-dynamic";

export default async function JustdialLeadsPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login");
  }
  if (!hasPermission(user.role, "inbox:view", user.status)) {
    redirect("/dashboard/pricing");
  }

  return (
    <Suspense fallback={<JustdialLoading />}>
      <JustdialDataBoundary
        currentUserId={user.id}
        currentUserRole={user.role}
      />
    </Suspense>
  );
}
