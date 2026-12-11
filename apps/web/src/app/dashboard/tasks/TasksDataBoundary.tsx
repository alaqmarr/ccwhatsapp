import React from "react";
import {
  ensureDatabasesBootstrapped,
  listActiveNonClientStaff,
  listStaffTasks,
  type StaffTaskRecord,
} from "@cc/database";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { TasksClient } from "./TasksClient";

export async function TasksDataBoundary({
  currentUserId,
  currentUserName,
}: {
  currentUserId: string;
  currentUserName: string;
}) {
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
      currentUserId={currentUserId}
      currentUserName={currentUserName}
      serverNowMs={Date.now()}
      initialTasks={payload.tasks}
      staffList={payload.staffList}
    />
  );
}
