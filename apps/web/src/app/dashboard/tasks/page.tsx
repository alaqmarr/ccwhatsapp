import React from "react";
import { redirect } from "next/navigation";
import {
  ensureDatabasesBootstrapped,
  listActiveNonClientStaff,
  listStaffTasks,
  type StaffTaskRecord,
} from "@cc/database";
import { hasPermission } from "@cc/rbac";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { getCurrentUser } from "@/lib/session";
import { TasksClient } from "./TasksClient";

export const dynamic = "force-dynamic";

export default async function TasksPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login");
  }
  if (!hasPermission(user.role, "inbox:view", user.status)) {
    redirect("/dashboard/inbox");
  }

  const payload = await fetchGoApiOnServer<{
    ok: true;
    tasks: StaffTaskRecord[];
    staffList: Array<{
      id: string;
      name: string;
      role: string;
      department: string;
    }>;
  }>("/api/tasks?status=ALL&includeStaff=1", async () => {
    await ensureDatabasesBootstrapped();
    const [tasks, staffRows] = await Promise.all([
      listStaffTasks({ status: "ALL", limit: 250 }),
      listActiveNonClientStaff().catch(() => []),
    ]);
    return {
      ok: true as const,
      tasks,
      staffList: staffRows.map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
        department: s.department,
      })),
    };
  });

  return (
    <TasksClient
      currentUserId={user.id}
      currentUserName={user.name}
      serverNowMs={Date.now()}
      initialTasks={payload.tasks}
      staffList={payload.staffList}
    />
  );
}
