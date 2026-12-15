import React, { Suspense } from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import { TasksDataBoundary } from "./TasksDataBoundary";
import TasksLoading from "./loading";

export const dynamic = "force-dynamic";

export default async function TasksPage() {
  const user = await requireActiveDashboardAccess("inbox:view");

  return (
    <Suspense fallback={<TasksLoading />}>
      <TasksDataBoundary currentUserId={user.id} currentUserName={user.name} />
    </Suspense>
  );
}
