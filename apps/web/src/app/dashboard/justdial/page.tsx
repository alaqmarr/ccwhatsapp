import React, { Suspense } from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { JustdialDataBoundary } from "./JustdialDataBoundary";
import JustdialLoading from "./loading";

export const dynamic = "force-dynamic";

export default async function JustdialLeadsPage() {
  const user = await requireActiveDashboardAccess("inbox:view");

  return (
    <Suspense fallback={<JustdialLoading />}>
      <JustdialDataBoundary
        currentUserId={user.id}
        currentUserRole={user.role}
      />
    </Suspense>
  );
}
