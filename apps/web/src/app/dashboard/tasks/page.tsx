import React, { Suspense } from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { TasksDataBoundary } from "./TasksDataBoundary";
import TasksLoading from "./loading";

export const dynamic = "force-dynamic";

export default async function TasksPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login");
  }
  if (!hasPermission(user.role, "inbox:view", user.status)) {
    redirect("/dashboard/inbox");
  }

  return (
    <Suspense fallback={<TasksLoading />}>
      <TasksDataBoundary currentUserId={user.id} currentUserName={user.name} />
    </Suspense>
  );
}
