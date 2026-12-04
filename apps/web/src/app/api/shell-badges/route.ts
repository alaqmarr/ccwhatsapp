import { NextResponse } from "next/server";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import {
  ensureDatabasesBootstrapped,
  ensureEcosystemEnquiriesTable,
  ensureJustdialLeadsTable,
  ensureStaffTasksTable,
  getRawLibSqlClient,
} from "@cc/database";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const TZ = "Asia/Kolkata";

export async function GET() {
  const user = await getCurrentUser().catch(() => null);
  if (!user || user.status !== "ACTIVE" || user.role === "CLIENT") {
    return NextResponse.json({
      ok: true,
      unreadChats: 0,
      dueTasks: 0,
      pendingCalls: 0,
      newEnquiries: 0,
      newJustdialLeads: 0,
    });
  }

  await ensureDatabasesBootstrapped();
  await Promise.all([
    ensureStaffTasksTable().catch(() => {}),
    ensureEcosystemEnquiriesTable().catch(() => {}),
    ensureJustdialLeadsTable().catch(() => {}),
  ]);

  const conv = getRawLibSqlClient("conversations");
  const crm = getRawLibSqlClient("crm_orders");

  const zonedEnd = toZonedTime(new Date(), TZ);
  zonedEnd.setHours(23, 59, 59, 999);
  const endOfTodayIso = fromZonedTime(zonedEnd, TZ).toISOString();

  const isLeadOrAdmin = ["DEV", "SUPERADMIN", "ADMIN", "MANAGER"].includes(
    user.role
  );

  const [unreadRes, tasksRes, callsRes, enquiriesRes, justdialRes] =
    await Promise.all([
      isLeadOrAdmin
        ? conv
            .execute(
              `SELECT COUNT(*) AS cnt FROM conversations WHERE status != 'RESOLVED' AND COALESCE(unread_count, 0) > 0`
            )
            .catch(() => ({ rows: [{ cnt: 0 }] }))
        : conv
            .execute({
              sql: `SELECT COUNT(*) AS cnt FROM conversations
                    WHERE status != 'RESOLVED'
                      AND COALESCE(unread_count, 0) > 0
                      AND (assigned_staff_id = ? OR assigned_staff_id = 'ACRIO' OR assigned_staff_id IS NULL OR assigned_staff_id = '')`,
              args: [user.id],
            })
            .catch(() => ({ rows: [{ cnt: 0 }] })),
      conv
        .execute({
          sql: `SELECT COUNT(*) AS cnt FROM staff_tasks
                WHERE assigned_staff_id = ?
                  AND status = 'PENDING'
                  AND due_at IS NOT NULL
                  AND due_at <= ?`,
          args: [user.id, endOfTodayIso],
        })
        .catch(() => ({ rows: [{ cnt: 0 }] })),
      conv
        .execute({
          sql: `SELECT COUNT(*) AS cnt FROM call_dispatch_queue
                WHERE status != 'RESOLVED'
                  AND (assigned_staff_id = ? OR assigned_staff_id IS NULL OR assigned_staff_id = '')`,
          args: [user.id],
        })
        .catch(() => ({ rows: [{ cnt: 0 }] })),
      crm
        .execute(
          `SELECT COUNT(*) AS cnt FROM ecosystem_enquiries WHERE status = 'New'`
        )
        .catch(() => ({ rows: [{ cnt: 0 }] })),
      crm
        .execute(
          `SELECT COUNT(*) AS cnt FROM justdial_leads WHERE status = 'New'`
        )
        .catch(() => ({ rows: [{ cnt: 0 }] })),
    ]);

  return NextResponse.json({
    ok: true,
    unreadChats: Number(unreadRes.rows[0]?.cnt || 0),
    dueTasks: Number(tasksRes.rows[0]?.cnt || 0),
    pendingCalls: Number(callsRes.rows[0]?.cnt || 0),
    newEnquiries: Number(enquiriesRes.rows[0]?.cnt || 0),
    newJustdialLeads: Number(justdialRes.rows[0]?.cnt || 0),
  });
}
