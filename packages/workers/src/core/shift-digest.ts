import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { dispatchExpoPushToStaff } from "@cc/connections";
import {
  ensureDatabasesBootstrapped,
  ensureStaffTasksTable,
  getRawLibSqlClient,
  listActiveNonClientStaff,
} from "@cc/database";
import { createNotification } from "@cc/workers/staff-notes/notifications";
import { getCurrentIstDateAndTime } from "./time-ist";

const TZ = "Asia/Kolkata";

const globalDigestState = globalThis as unknown as {
  __ccLastShiftDigestKey?: string;
};

/**
 * Fires once at 9:45 AM IST (Morning Brief) and 6:30 PM IST (Evening Wrap-up),
 * summarizing each staff member's overdue tasks, due today tasks, awaiting replies,
 * expiring 24h windows, and pending callbacks.
 */
export async function checkAndSendDailyShiftDigest(): Promise<number> {
  const { dateKey, hour, minute } = getCurrentIstDateAndTime();
  const slot: "MORNING" | "EVENING" | null =
    hour === 9 && minute === 45
      ? "MORNING"
      : hour === 18 && minute === 30
      ? "EVENING"
      : null;
  if (!slot) return 0;

  const runKey = `${dateKey}:${slot}`;
  if (globalDigestState.__ccLastShiftDigestKey === runKey) return 0;
  globalDigestState.__ccLastShiftDigestKey = runKey;

  try {
    await ensureDatabasesBootstrapped();
    await ensureStaffTasksTable().catch(() => {});

    const staff = (await listActiveNonClientStaff()).filter((s) => s.role !== "DEV");
    if (staff.length === 0) return 0;

    const conv = getRawLibSqlClient("conversations");
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const soonIso = new Date(nowMs + 3 * 60 * 60 * 1000).toISOString();
    const zonedEnd = toZonedTime(new Date(nowMs), TZ);
    zonedEnd.setHours(23, 59, 59, 999);
    const endOfTodayIso = fromZonedTime(zonedEnd, TZ).toISOString();

    const [tasksRes, convRes, callsRes] = await Promise.all([
      conv
        .execute({
          sql: `SELECT assigned_staff_id, due_at
                FROM staff_tasks
                WHERE status = 'PENDING' AND due_at IS NOT NULL AND due_at <= ?`,
          args: [endOfTodayIso],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] })),
      conv
        .execute(
          `SELECT assigned_staff_id, waiting_since, window_expires_at
           FROM conversations
           WHERE status != 'RESOLVED'
             AND assigned_staff_id IS NOT NULL
             AND assigned_staff_id != 'ACRIO'`
        )
        .catch(() => ({ rows: [] as Record<string, unknown>[] })),
      conv
        .execute(
          `SELECT assigned_staff_id
           FROM call_dispatch_queue
           WHERE status != 'RESOLVED' AND assigned_staff_id IS NOT NULL`
        )
        .catch(() => ({ rows: [] as Record<string, unknown>[] })),
    ]);

    let sent = 0;
    for (const member of staff) {
      let overdueTasks = 0;
      let dueTodayTasks = 0;
      for (const r of tasksRes.rows) {
        if (String(r.assigned_staff_id || "") !== member.id) continue;
        const due = String(r.due_at || "");
        if (due < nowIso) overdueTasks += 1;
        else dueTodayTasks += 1;
      }

      let unansweredChats = 0;
      let expiringSoon = 0;
      for (const r of convRes.rows) {
        if (String(r.assigned_staff_id || "") !== member.id) continue;
        if (r.waiting_since) unansweredChats += 1;
        const exp = r.window_expires_at ? String(r.window_expires_at) : "";
        if (exp && exp > nowIso && exp <= soonIso) expiringSoon += 1;
      }

      let pendingCalls = 0;
      for (const r of callsRes.rows) {
        if (String(r.assigned_staff_id || "") === member.id) pendingCalls += 1;
      }

      const parts: string[] = [];
      if (overdueTasks > 0) parts.push(`${overdueTasks} overdue tasks`);
      if (dueTodayTasks > 0) parts.push(`${dueTodayTasks} tasks due today`);
      if (unansweredChats > 0) parts.push(`${unansweredChats} chats needing reply`);
      if (expiringSoon > 0) parts.push(`${expiringSoon} 24h windows expiring soon`);
      if (pendingCalls > 0) parts.push(`${pendingCalls} pending callbacks`);

      if (parts.length === 0) continue;

      const label = slot === "MORNING" ? "Morning Shift Digest" : "Shift Wrap-Up Digest";
      const summaryLine = `${label}: ${parts.join(", ")}.`;

      await createNotification({
        staffId: member.id,
        type: "TASK_REMINDER",
        conversationId: "",
        messageId: "",
        fromName: label,
        customerName: member.name,
        text: summaryLine,
      }).catch(() => {});

      void dispatchExpoPushToStaff({
        staffIds: [member.id],
        title: label,
        body: summaryLine,
        kind: "mention",
      }).catch(() => {});

      sent += 1;
    }

    return sent;
  } catch {
    return 0;
  }
}
