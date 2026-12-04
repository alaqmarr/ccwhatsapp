import { formatInTimeZone, fromZonedTime, toZonedTime } from "date-fns-tz";
import { listAllStaffAccounts, type AuthenticatedUser } from "@cc/auth";
import {
  ensureDatabasesBootstrapped,
  ensureStaffTasksTable,
  getRawLibSqlClient,
  syncAndListEcosystemEnquiries,
} from "@cc/database";
import { hasPermission } from "@cc/rbac";
import { rememberWhatsAppCache } from "@cc/storage";
import { listCallbackRequests, listStaffNotifications } from "@cc/workers";
import type { StaffMetricsPayload } from "./setup-and-staff";

const TZ = "Asia/Kolkata";

function median(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Math.round((s[mid - 1] + s[mid]) / 2) : s[mid];
}

function average(nums: number[]): number | null {
  if (nums.length === 0) return null;
  return Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);
}

export async function loadDashboardPayload(user: AuthenticatedUser) {
  await ensureDatabasesBootstrapped();
  const conv = getRawLibSqlClient("conversations");
  const canSeeTeam = hasPermission(user.role, "analytics:view", user.status);

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const zonedNow = toZonedTime(new Date(nowMs), TZ);
  zonedNow.setHours(0, 0, 0, 0);
  const todayStartIso = fromZonedTime(zonedNow, TZ).toISOString();
  const zonedEnd = toZonedTime(new Date(nowMs), TZ);
  zonedEnd.setHours(23, 59, 59, 999);
  const todayEndIso = fromZonedTime(zonedEnd, TZ).toISOString();
  const cutoff7 = new Date(nowMs - 7 * 86400000).toISOString();
  const cutoff30 = new Date(nowMs - 30 * 86400000).toISOString();

  await ensureStaffTasksTable().catch(() => {});

  const [
    openRes,
    recentChatsRes,
    resolvedRes,
    assignRes,
    outboundRes,
    inboundRes,
    newTodayRes,
    callbacksAll,
    notif,
    accounts,
    enquiriesAll,
    myTasksRes,
    myCallQueueRes,
  ] = await Promise.all([
    conv.execute(
      `SELECT id, customer_name, customer_phone, status, priority, smart_category,
              assigned_staff_id, assigned_staff_name, assigned_team_name, waiting_since,
              unread_count, last_message_preview, last_message_at, created_at
       FROM conversations WHERE status != 'RESOLVED'
       ORDER BY last_message_at DESC LIMIT 500`
    ),
    conv.execute(
      `SELECT id, customer_name, customer_phone, status, priority, smart_category,
              assigned_staff_id, assigned_staff_name, assigned_team_name, waiting_since,
              unread_count, last_message_preview, last_message_at, created_at
       FROM conversations
       ORDER BY last_message_at DESC LIMIT 12`
    ),
    conv.execute({
      sql: `SELECT resolved_by_name,
                   COUNT(*) AS cnt_30d,
                   SUM(CASE WHEN resolved_at >= ? THEN 1 ELSE 0 END) AS cnt_7d,
                   SUM(CASE WHEN resolved_at >= ? THEN 1 ELSE 0 END) AS cnt_today
            FROM conversations
            WHERE status = 'RESOLVED' AND resolved_at >= ?
            GROUP BY resolved_by_name`,
      args: [cutoff7, todayStartIso, cutoff30],
    }),
    conv.execute({
      sql: `SELECT to_staff_id, first_response_seconds FROM conversation_assignments WHERE assigned_at >= ?`,
      args: [cutoff30],
    }),
    conv.execute({
      sql: `SELECT sender_name,
                   COUNT(*) AS cnt_7d,
                   SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS cnt_today
            FROM messages
            WHERE direction = 'OUTBOUND' AND billing_category != 'ACRIO' AND sender_name != 'ACRIO' AND created_at >= ?
            GROUP BY sender_name`,
      args: [todayStartIso, cutoff7],
    }),
    conv.execute({
      sql: `SELECT strftime('%Y-%m-%d', created_at, '+330 minutes') AS ist_day,
                   COUNT(*) AS cnt
            FROM messages
            WHERE direction = 'INBOUND' AND created_at >= ?
            GROUP BY ist_day`,
      args: [cutoff7],
    }),
    conv.execute({
      sql: `SELECT COUNT(*) AS c FROM conversations WHERE created_at >= ?`,
      args: [todayStartIso],
    }),
    listCallbackRequests(),
    listStaffNotifications(user.id, 8),
    listAllStaffAccounts(),
    rememberWhatsAppCache("dashboard:enquiries:50", ["customer-history"], 30, () =>
      syncAndListEcosystemEnquiries({ limit: 50 }).catch(() => [])
    ),
    conv
      .execute({
        sql: `SELECT id, conversation_id, customer_name, customer_phone, title,
                     priority, due_at, due_label, auto_send_to_client
              FROM staff_tasks
              WHERE assigned_staff_id = ?
                AND status = 'PENDING'
                AND due_at IS NOT NULL
                AND due_at <= ?
              ORDER BY due_at ASC
              LIMIT 8`,
        args: [user.id, todayEndIso],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] })),
    conv
      .execute({
        sql: `SELECT id, customer_name, customer_phone, source, product_topic,
                     priority, status, conversation_id, created_at
              FROM call_dispatch_queue
              WHERE status != 'RESOLVED'
                AND (assigned_staff_id = ? OR assigned_staff_id IS NULL OR assigned_staff_id = '')
              ORDER BY CASE priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 ELSE 2 END, created_at DESC
              LIMIT 6`,
        args: [user.id],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] })),
  ]);

  const staff = accounts.filter((a) => a.status === "ACTIVE" && a.role !== "CLIENT");
  const nameById = new Map(staff.map((s) => [s.id, s.name]));

  const metricsByStaff = new Map<string, StaffMetricsPayload>();
  const ensure = (id: string, name: string, role: string) => {
    let m = metricsByStaff.get(id);
    if (!m) {
      m = {
        staffId: id,
        name,
        role,
        openChats: 0,
        waitingChats: 0,
        resolvedToday: 0,
        resolved7d: 0,
        resolved30d: 0,
        avgFirstResponseSec: null,
        medianFirstResponseSec: null,
        repliesToday: 0,
        replies7d: 0,
        assignments30d: 0,
        callbacksDone30d: 0,
      };
      metricsByStaff.set(id, m);
    }
    return m;
  };
  for (const s of staff) ensure(s.id, s.name, s.role);
  const byName = new Map(staff.map((s) => [s.name, s.id]));

  for (const r of openRes.rows) {
    const sid = String(r.assigned_staff_id || "");
    if (!sid || sid === "ACRIO") continue;
    const m = ensure(sid, nameById.get(sid) || String(r.assigned_staff_name || sid), "STAFF");
    m.openChats += 1;
    if (r.waiting_since) m.waitingChats += 1;
  }

  for (const r of resolvedRes.rows) {
    const sid = byName.get(String(r.resolved_by_name || ""));
    if (!sid) continue;
    const m = metricsByStaff.get(sid)!;
    m.resolved30d += Number(r.cnt_30d ?? 0);
    m.resolved7d += Number(r.cnt_7d ?? 0);
    m.resolvedToday += Number(r.cnt_today ?? 0);
  }

  const responseByStaff = new Map<string, number[]>();
  for (const r of assignRes.rows) {
    const sid = String(r.to_staff_id || "");
    if (!sid || sid === "ACRIO") continue;
    const m = ensure(sid, nameById.get(sid) || sid, "STAFF");
    m.assignments30d += 1;
    if (r.first_response_seconds !== null && r.first_response_seconds !== undefined) {
      const arr = responseByStaff.get(sid) || [];
      arr.push(Number(r.first_response_seconds));
      responseByStaff.set(sid, arr);
    }
  }
  for (const [sid, arr] of responseByStaff) {
    const m = metricsByStaff.get(sid)!;
    m.avgFirstResponseSec = average(arr);
    m.medianFirstResponseSec = median(arr);
  }

  for (const r of outboundRes.rows) {
    const sid = byName.get(String(r.sender_name || ""));
    if (!sid) continue;
    const m = metricsByStaff.get(sid)!;
    m.replies7d += Number(r.cnt_7d ?? 0);
    m.repliesToday += Number(r.cnt_today ?? 0);
  }

  const callbacks = callbacksAll as Record<string, unknown>[];
  for (const c of callbacks) {
    if (String(c.status) !== "DONE") continue;
    const sid = byName.get(String(c.handled_by || ""));
    if (!sid) continue;
    if (String(c.updated_at || "") >= cutoff30) metricsByStaff.get(sid)!.callbacksDone30d += 1;
  }

  const myMetrics = metricsByStaff.get(user.id) || ensure(user.id, user.name, user.role);

  const pendingCallbacks = callbacks.filter((c) => String(c.status) === "PENDING");
  const callbackConvIds = new Set(pendingCallbacks.map((c) => String(c.conversation_id)));
  const openLeads = openRes.rows.map((r) => {
    const id = String(r.id);
    const waitingSince = r.waiting_since ? String(r.waiting_since) : null;
    const owner = String(r.assigned_staff_name || "ACRIO");
    const teamName = String(r.assigned_team_name || "");
    const pinged = /Sales Pinged|Callback/i.test(teamName);
    const hasCallback = callbackConvIds.has(id);
    const priority = String(r.priority || "NORMAL");
    const heat: "HOT" | "WARM" | "NEW" =
      hasCallback || priority === "URGENT" || priority === "HIGH" || pinged
        ? "HOT"
        : waitingSince
        ? "WARM"
        : "NEW";
    return {
      id,
      customerName: String(r.customer_name || r.customer_phone),
      customerPhone: String(r.customer_phone || ""),
      category: String(r.smart_category || "General Enquiry"),
      priority,
      owner,
      ownerId: String(r.assigned_staff_id || ""),
      isMine: String(r.assigned_staff_id || "") === user.id,
      isAcrio: String(r.assigned_staff_id || "ACRIO") === "ACRIO",
      waitingSince,
      waitingSeconds: waitingSince
        ? Math.max(0, Math.floor((nowMs - new Date(waitingSince).getTime()) / 1000))
        : null,
      unread: Number(r.unread_count || 0),
      lastMessage: String(r.last_message_preview || "").slice(0, 140),
      lastMessageAt: String(r.last_message_at || ""),
      hasCallback,
      heat,
    };
  });
  const heatRank: Record<string, number> = { HOT: 0, WARM: 1, NEW: 2 };
  openLeads.sort(
    (a, b) =>
      heatRank[a.heat] - heatRank[b.heat] ||
      (b.waitingSeconds ?? -1) - (a.waitingSeconds ?? -1) ||
      b.lastMessageAt.localeCompare(a.lastMessageAt)
  );

  const convById = new Map(openLeads.map((l) => [l.id, l]));
  const callRequests = pendingCallbacks
    .map((c) => {
      const convOwner = convById.get(String(c.conversation_id))?.owner || "ACRIO";
      const assignedStaffName = String(
        c.assigned_staff_name || (convOwner !== "ACRIO" ? convOwner : "")
      ).trim();
      return {
        id: String(c.id),
        conversationId: String(c.conversation_id),
        customerName: String(c.customer_name || ""),
        customerPhone: String(c.customer_phone || ""),
        slot: String(c.preferred_slot || ""),
        topic: String(c.topic || ""),
        createdAt: String(c.created_at),
        ownerName: convOwner,
        assignedStaffName: assignedStaffName || "Pending assignment",
        ageSeconds: Math.max(
          0,
          Math.floor((nowMs - new Date(String(c.created_at)).getTime()) / 1000)
        ),
      };
    })
    .sort((a, b) => b.ageSeconds - a.ageSeconds);
  const callbacksDoneToday = callbacks.filter(
    (c) => String(c.status) === "DONE" && String(c.updated_at || "") >= todayStartIso
  ).length;

  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    days.push(formatInTimeZone(new Date(nowMs - i * 86400000), TZ, "yyyy-MM-dd"));
  }
  const inboundByDay = new Map<string, number>(days.map((d) => [d, 0]));
  for (const r of inboundRes.rows) {
    const k = String(r.ist_day || "");
    if (inboundByDay.has(k)) {
      inboundByDay.set(k, (inboundByDay.get(k) || 0) + Number(r.cnt ?? 0));
    }
  }

  const recentChats = recentChatsRes.rows.map((r) => {
    const id = String(r.id);
    const waitingSince = r.waiting_since ? String(r.waiting_since) : null;
    const owner = String(r.assigned_staff_name || "ACRIO");
    const status = String(r.status || "OPEN");
    return {
      id,
      customerName: String(r.customer_name || r.customer_phone),
      customerPhone: String(r.customer_phone || ""),
      category: String(r.smart_category || "General Enquiry"),
      priority: String(r.priority || "NORMAL"),
      status,
      owner,
      isMine: String(r.assigned_staff_id || "") === user.id,
      isAcrio: String(r.assigned_staff_id || "ACRIO") === "ACRIO",
      waitingSeconds: waitingSince
        ? Math.max(0, Math.floor((nowMs - new Date(waitingSince).getTime()) / 1000))
        : null,
      unread: Number(r.unread_count || 0),
      lastMessage: String(r.last_message_preview || "").slice(0, 140),
      lastMessageAt: String(r.last_message_at || ""),
      hasCallback: callbackConvIds.has(id),
      heat: (status === "RESOLVED" ? "NEW" : "WARM") as "HOT" | "WARM" | "NEW",
    };
  });

  const categoryCounts = new Map<string, number>();
  for (const l of openLeads) {
    categoryCounts.set(l.category, (categoryCounts.get(l.category) || 0) + 1);
  }
  if (categoryCounts.size === 0) {
    for (const c of recentChats) {
      categoryCounts.set(c.category, (categoryCounts.get(c.category) || 0) + 1);
    }
    for (const eq of enquiriesAll) {
      const cat = eq.productName
        ? eq.productName
        : eq.brand === "CLASSIC_EDGE_53"
        ? "Classic Edge 53"
        : "Website Enquiry";
      categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + 1);
    }
  }

  const waitingForHuman = openLeads.filter(
    (l) => !l.isAcrio && l.waitingSeconds !== null
  ).length;
  const acrioOpen = openLeads.filter((l) => l.isAcrio).length;
  const unreadTotal = openLeads.reduce((n, l) => n + l.unread, 0);

  const team = canSeeTeam
    ? Array.from(metricsByStaff.values()).sort(
        (a, b) => b.resolved30d - a.resolved30d || b.openChats - a.openChats
      )
    : [];

  const recentEnquiries = enquiriesAll.slice(0, 6).map((e) => ({
    id: e.id,
    brand: e.brand,
    customerName: e.customerName,
    customerEmail: e.customerEmail,
    customerPhone: e.customerPhone,
    productName: e.productName,
    message: e.message.slice(0, 140),
    status: e.status,
    createdAt: e.createdAt,
    repliedByName: e.repliedByName,
  }));
  const newEnquiriesCount = enquiriesAll.filter((e) => e.status === "New").length;

  const myTasks = myTasksRes.rows.map((r) => {
    const dueAt = r.due_at ? String(r.due_at) : null;
    const dueMs = dueAt ? Date.parse(dueAt) : Number.NaN;
    return {
      id: String(r.id),
      conversationId: r.conversation_id ? String(r.conversation_id) : null,
      customerName: String(r.customer_name || r.customer_phone || ""),
      customerPhone: String(r.customer_phone || ""),
      title: String(r.title || ""),
      priority: String(r.priority || "NORMAL"),
      dueAt,
      dueLabel: String(r.due_label || ""),
      isOverdue: !Number.isNaN(dueMs) && dueMs < nowMs,
      autoSendToClient: Number(r.auto_send_to_client || 0) !== 0,
    };
  });

  const myCallQueue = myCallQueueRes.rows.map((r) => ({
    id: String(r.id),
    customerName: String(r.customer_name || r.customer_phone || "Caller"),
    customerPhone: String(r.customer_phone || ""),
    source: String(r.source || "Direct Call"),
    productTopic: String(r.product_topic || ""),
    priority: String(r.priority || "NORMAL"),
    status: String(r.status || "PENDING"),
    conversationId: r.conversation_id ? String(r.conversation_id) : null,
    createdAt: String(r.created_at || nowIso),
  }));

  return {
    ok: true as const,
    generatedAt: nowIso,
    viewer: { id: user.id, name: user.name, role: user.role },
    canSeeTeam,
    me: myMetrics,
    snapshot: {
      openChats: openLeads.length,
      newChatsToday: Number(newTodayRes.rows[0]?.c || 0),
      waitingForHuman,
      acrioHandling: acrioOpen,
      unreadMessages: unreadTotal,
      callbacksPending: callRequests.length,
      callbacksDoneToday,
      hotLeads: openLeads.filter((l) => l.heat === "HOT").length,
      websiteEnquiriesNew: newEnquiriesCount,
      websiteEnquiriesTotal: enquiriesAll.length,
    },
    openLeads: openLeads.slice(0, 60),
    recentChats,
    recentEnquiries,
    callRequests,
    myTasks,
    myCallQueue,
    team,
    notifications: notif.notifications,
    unreadNotifications: notif.unreadCount,
    inboundLast7Days: days.map((d) => ({ day: d, count: inboundByDay.get(d) || 0 })),
    leadsByCategory: Array.from(categoryCounts.entries())
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count),
  };
}
