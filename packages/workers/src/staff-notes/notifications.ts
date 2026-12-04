import crypto from "node:crypto";
import {
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  pickNextSequentialStaffAtoZ,
  resolveRequestedOrPreferredStaffForInbound,
} from "@cc/database";
import {
  sendCallbackRequestAlertTemplate,
  sendStaffAlertEmail,
  sendStaffWhatsAppAlert,
} from "@cc/connections";
import { socketHub } from "@cc/sockets";
import type { MentionableStaff, StaffNotification } from "./types";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let tableReady = false;
export async function ensureStaffNotificationsTable(): Promise<void> {
  if (tableReady) return;
  await ensureDatabasesBootstrapped();
  const conv = getRawLibSqlClient("conversations");
  await conv.execute(`CREATE TABLE IF NOT EXISTS staff_notifications (
    id TEXT PRIMARY KEY,
    staff_id TEXT NOT NULL,
    type TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    message_id TEXT NOT NULL DEFAULT '',
    from_name TEXT NOT NULL DEFAULT '',
    customer_name TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT '',
    is_read INTEGER NOT NULL DEFAULT 0,
    is_archived INTEGER NOT NULL DEFAULT 0,
    archived_at TEXT,
    created_at TEXT NOT NULL
  )`);
  await conv
    .execute(`ALTER TABLE staff_notifications ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0`)
    .catch(() => {});
  await conv
    .execute(`ALTER TABLE staff_notifications ADD COLUMN archived_at TEXT`)
    .catch(() => {});
  await conv.execute(
    `CREATE INDEX IF NOT EXISTS idx_staff_notif_staff ON staff_notifications (staff_id, is_read, created_at)`
  );
  await conv.execute(
    `CREATE INDEX IF NOT EXISTS idx_staff_notif_staff_arch ON staff_notifications (staff_id, is_archived, created_at)`
  );
  tableReady = true;
}

/**
 * Finds "@Name" mentions of teammates and "@ACRIO" in a note.
 * Matches full names first, then a unique first name, then the email name before the @.
 */
export function parseNoteMentions(
  text: string,
  staff: MentionableStaff[]
): { mentions: MentionableStaff[]; askAcrio: boolean } {
  const lead = "(^|[\\s(,.;:!?])";
  const tail = "(?![A-Za-z0-9_])";
  const askAcrio = new RegExp(`${lead}@acrio${tail}`, "i").test(text);

  const firstNameCounts = new Map<string, number>();
  for (const s of staff) {
    const first = s.name.trim().split(/\s+/)[0]?.toLowerCase();
    if (first) firstNameCounts.set(first, (firstNameCounts.get(first) || 0) + 1);
  }

  const found = new Map<string, MentionableStaff>();
  const byLongestName = [...staff].sort((a, b) => b.name.length - a.name.length);
  let remaining = text;
  for (const s of byLongestName) {
    const candidates: string[] = [s.name.trim()];
    const first = s.name.trim().split(/\s+/)[0];
    if (first && (firstNameCounts.get(first.toLowerCase()) || 0) === 1) candidates.push(first);
    const emailName = (s.email || "").split("@")[0];
    if (emailName) candidates.push(emailName);
    for (const c of candidates) {
      const re = new RegExp(`${lead}@${escapeRe(c)}${tail}`, "i");
      if (re.test(remaining)) {
        found.set(s.id, s);
        // Remove it so a shorter name inside a longer one is not matched twice.
        remaining = remaining.replace(new RegExp(`@${escapeRe(c)}${tail}`, "ig"), " ");
        break;
      }
    }
  }
  return { mentions: Array.from(found.values()), askAcrio };
}

export async function createNotification(params: {
  staffId: string;
  type: StaffNotification["type"];
  conversationId: string;
  messageId: string;
  fromName: string;
  customerName: string;
  text: string;
}): Promise<void> {
  await ensureStaffNotificationsTable();
  const conv = getRawLibSqlClient("conversations");
  const createdAt = new Date().toISOString();
  await conv.execute({
    sql: `INSERT INTO staff_notifications (id, staff_id, type, conversation_id, message_id, from_name, customer_name, text, is_read, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    args: [
      `ntf_${crypto.randomUUID().slice(0, 10)}`,
      params.staffId,
      params.type,
      params.conversationId,
      params.messageId,
      params.fromName,
      params.customerName,
      params.text.slice(0, 400),
      createdAt,
    ],
  });
  socketHub.emit("staff:mention", {
    staffId: params.staffId,
    type: params.type,
    conversationId: params.conversationId,
    fromName: params.fromName,
    customerName: params.customerName,
    text: params.text.slice(0, 200),
  });
}

/** Emails (and optionally WhatsApps) a teammate. Never throws and never blocks the caller. */
export async function alertStaffOutsideApp(params: {
  staff: MentionableStaff;
  type: "STAFF_MENTION" | "STAFF_CALLBACK" | "STAFF_TASK";
  subject: string;
  headline: string;
  detail: string;
  conversationId: string;
}): Promise<void> {
  try {
    if (params.staff.email) {
      await sendStaffAlertEmail({
        staffId: params.staff.id,
        staffEmail: params.staff.email,
        staffName: params.staff.name,
        subject: params.subject,
        headline: params.headline,
        detail: params.detail,
        conversationId: params.conversationId,
        ctaLabel:
          params.type === "STAFF_CALLBACK"
            ? "Open the chat"
            : params.type === "STAFF_TASK"
            ? "Open task chat"
            : "Open chat",
        dispatchType: params.type === "STAFF_TASK" ? "STAFF_CALLBACK" : params.type,
      });
    }
    if (params.staff.whatsappNumber) {
      await sendStaffWhatsAppAlert({
        toPhone: params.staff.whatsappNumber,
        staffName: params.staff.name,
        headline: params.headline,
        detail: params.detail,
      });
    }
  } catch (err) {
    console.warn("[notify] staff alert failed:", (err as Error)?.message || err);
  }
}

/** Tells the assigned sales handler (or preferred/sequential sales member if unassigned) about a callback request and stores assigned staff on callback_requests. */
export async function notifyCallbackRequest(params: {
  conversationId: string;
  customerName: string;
  customerPhone: string;
  slot: string;
  topic: string;
  requestId: string;
  onlyAssignIfUnset?: boolean;
}): Promise<{ assignedStaffId: string; assignedStaffName: string } | null> {
  try {
    await ensureDatabasesBootstrapped();
    const conv = getRawLibSqlClient("conversations");
    const auth = getRawLibSqlClient("core_auth");

    if (params.onlyAssignIfUnset) {
      const existingAssignee = await conv
        .execute({
          sql: `SELECT assigned_staff_id, assigned_staff_name FROM callback_requests WHERE id = ? LIMIT 1`,
          args: [params.requestId],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] }));
      const eid = String(existingAssignee.rows[0]?.assigned_staff_id || "").trim();
      const ename = String(existingAssignee.rows[0]?.assigned_staff_name || "").trim();
      if (eid && ename) {
        return { assignedStaffId: eid, assignedStaffName: ename };
      }
    }

    // 1. If the chat is already assigned to a specific human teammate, assign callback to them.
    const convRes = await conv
      .execute({
        sql: `SELECT assigned_staff_id, assigned_staff_name FROM conversations WHERE id = ? LIMIT 1`,
        args: [params.conversationId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const currentAssignedId =
      convRes.rows[0]?.assigned_staff_id &&
      String(convRes.rows[0].assigned_staff_id) !== "ACRIO"
        ? String(convRes.rows[0].assigned_staff_id)
        : "";

    let targetStaff: {
      id: string;
      name: string;
      email: string;
      whatsappNumber: string;
    } | null = null;

    if (currentAssignedId) {
      const uRes = await auth
        .execute({
          sql: `SELECT id, name, email, whatsapp_number, status
                FROM users WHERE id = ? LIMIT 1`,
          args: [currentAssignedId],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] }));
      const u = uRes.rows[0];
      if (u && String(u.status) === "ACTIVE") {
        targetStaff = {
          id: String(u.id),
          name: String(u.name || convRes.rows[0]?.assigned_staff_name || "Team Member"),
          email: String(u.email || ""),
          whatsappNumber: String(u.whatsapp_number || ""),
        };
      }
    }

    // 2. Check if this existing client already has a preferred staff member or previous handler.
    if (!targetStaff && params.customerPhone) {
      const prefMatch = await resolveRequestedOrPreferredStaffForInbound({
        customerPhone: params.customerPhone,
        conversationId: params.conversationId,
        allowAnyActivePreferred: true,
      }).catch(() => null);
      if (prefMatch) {
        const uRes = await auth
          .execute({
            sql: `SELECT id, name, email, whatsapp_number, status FROM users WHERE id = ? LIMIT 1`,
            args: [prefMatch.staffId],
          })
          .catch(() => ({ rows: [] as Record<string, unknown>[] }));
        const u = uRes.rows[0];
        if (!u || String(u.status) === "ACTIVE") {
          targetStaff = {
            id: prefMatch.staffId,
            name: String(u?.name || prefMatch.staffName),
            email: String(u?.email || ""),
            whatsappNumber: String(u?.whatsapp_number || ""),
          };
        }
      }
    }

    // 3. Otherwise pick ONE Sales Team responder in A-to-Z sequence (never blast the entire team).
    if (!targetStaff) {
      const [members, devRes] = await Promise.all([
        conv.execute(
          `SELECT staff_id, staff_name, staff_email, tier
           FROM team_members
           WHERE team_id = 'team_sales' AND is_available = 1
           ORDER BY tier ASC, staff_name ASC`
        ),
        auth.execute(
          `SELECT id FROM users WHERE role = 'DEV' OR COALESCE(assignments_enabled, 1) = 0`
        ),
      ]);
      const devIds = new Set(devRes.rows.map((d) => String(d.id)));
      const nonDev = members.rows.filter((m) => !devIds.has(String(m.staff_id)));
      const p0Pool = nonDev.filter((m) => String(m.tier || "P0") === "P0");
      const activePool = p0Pool.length > 0 ? p0Pool : nonDev.length > 0 ? nonDev : members.rows;
      const seqPick = await pickNextSequentialStaffAtoZ(
        activePool.map((m) => ({
          id: String(m.staff_id),
          name: String(m.staff_name || m.staff_id || ""),
          row: m,
        })),
        "callback_request_sales"
      );
      const chosen = seqPick ? seqPick.chosen.row : activePool[0];
      if (chosen) {
        const sid = String(chosen.staff_id);
        const uRes = await auth
          .execute({
            sql: `SELECT name, email, whatsapp_number, status FROM users WHERE id = ? LIMIT 1`,
            args: [sid],
          })
          .catch(() => ({ rows: [] as Record<string, unknown>[] }));
        const u = uRes.rows[0];
        if (!u || String(u.status) === "ACTIVE") {
          targetStaff = {
            id: sid,
            name: String(u?.name || chosen.staff_name || "Sales Team"),
            email: String(u?.email || chosen.staff_email || ""),
            whatsappNumber: String(u?.whatsapp_number || ""),
          };
        }
      }
    }

    if (!targetStaff) return null;

    await conv
      .execute({
        sql: `UPDATE callback_requests
              SET assigned_staff_id = ?, assigned_staff_name = ?, updated_at = ?
              WHERE id = ?`,
        args: [targetStaff.id, targetStaff.name, new Date().toISOString(), params.requestId],
      })
      .catch(() => {});

    socketHub.emit("callback:new", {
      conversationId: params.conversationId,
      requestId: params.requestId,
      assignedStaffId: targetStaff.id,
      assignedStaffName: targetStaff.name,
    });

    if (params.onlyAssignIfUnset) {
      return { assignedStaffId: targetStaff.id, assignedStaffName: targetStaff.name };
    }

    const detail = `${params.customerName} (${params.customerPhone}) wants a call in the ${params.slot}.\nInterested in: ${params.topic}.\nAssigned to: ${targetStaff.name}.`;
    await createNotification({
      staffId: targetStaff.id,
      type: "CALLBACK",
      conversationId: params.conversationId,
      messageId: params.requestId,
      fromName: "ACRIO",
      customerName: params.customerName,
      text: detail,
    }).catch(() => {});

    if (targetStaff.email) {
      void sendStaffAlertEmail({
        staffId: targetStaff.id,
        staffEmail: targetStaff.email,
        staffName: targetStaff.name,
        subject: `Callback request: ${params.customerName} (${params.customerPhone})`,
        headline: "New callback request",
        detail,
        conversationId: params.conversationId,
        ctaLabel: "Open the chat",
        dispatchType: "STAFF_CALLBACK",
      }).catch(() => {});
    }

    if (targetStaff.whatsappNumber) {
      void sendCallbackRequestAlertTemplate({
        toPhone: targetStaff.whatsappNumber,
        staffId: targetStaff.id,
        staffName: targetStaff.name,
        customerName: params.customerName,
        customerPhone: params.customerPhone,
        preferredTime: params.slot || "As soon as possible",
      }).catch(() => {});
    }
    return { assignedStaffId: targetStaff.id, assignedStaffName: targetStaff.name };
  } catch (err) {
    console.warn("[notify] callback notification failed:", (err as Error)?.message || err);
    return null;
  }
}

function rowToNotification(r: Record<string, unknown>): StaffNotification {
  return {
    id: String(r.id),
    staffId: String(r.staff_id),
    type: String(r.type) as StaffNotification["type"],
    conversationId: String(r.conversation_id),
    messageId: String(r.message_id || ""),
    fromName: String(r.from_name || ""),
    customerName: String(r.customer_name || ""),
    text: String(r.text || ""),
    isRead: Number(r.is_read) === 1,
    isArchived: Number(r.is_archived || 0) === 1,
    archivedAt: r.archived_at ? String(r.archived_at) : null,
    createdAt: String(r.created_at),
  };
}

export async function listStaffNotifications(
  staffId: string,
  limit = 30,
  opts?: { archived?: boolean }
): Promise<{
  notifications: StaffNotification[];
  unreadCount: number;
  archivedCount: number;
}> {
  await ensureStaffNotificationsTable();
  const conv = getRawLibSqlClient("conversations");
  const showArchived = Boolean(opts?.archived);
  const [list, unread, archived] = await Promise.all([
    conv.execute({
      sql: showArchived
        ? `SELECT * FROM staff_notifications
           WHERE staff_id = ? AND COALESCE(is_archived, 0) = 1
           ORDER BY COALESCE(archived_at, created_at) DESC LIMIT ?`
        : `SELECT * FROM staff_notifications
           WHERE staff_id = ? AND COALESCE(is_archived, 0) = 0
           ORDER BY created_at DESC LIMIT ?`,
      args: [staffId, limit],
    }),
    conv.execute({
      sql: `SELECT COUNT(*) AS c FROM staff_notifications
            WHERE staff_id = ? AND is_read = 0 AND COALESCE(is_archived, 0) = 0`,
      args: [staffId],
    }),
    conv.execute({
      sql: `SELECT COUNT(*) AS c FROM staff_notifications
            WHERE staff_id = ? AND COALESCE(is_archived, 0) = 1`,
      args: [staffId],
    }),
  ]);
  return {
    notifications: list.rows.map((r) => rowToNotification(r as Record<string, unknown>)),
    unreadCount: Number(unread.rows[0]?.c || 0),
    archivedCount: Number(archived.rows[0]?.c || 0),
  };
}

export async function markStaffNotificationsRead(staffId: string, ids?: string[]): Promise<number> {
  await ensureStaffNotificationsTable();
  const conv = getRawLibSqlClient("conversations");
  let res;
  if (ids && ids.length > 0) {
    const marks = ids.map(() => "?").join(",");
    res = await conv.execute({
      sql: `UPDATE staff_notifications SET is_read = 1 WHERE staff_id = ? AND id IN (${marks})`,
      args: [staffId, ...ids],
    });
  } else {
    res = await conv.execute({
      sql: `UPDATE staff_notifications SET is_read = 1 WHERE staff_id = ? AND COALESCE(is_archived, 0) = 0`,
      args: [staffId],
    });
  }
  socketHub.emit("staff:mention", { staffId, action: "read", silent: true });
  return Number(res.rowsAffected ?? 0);
}

export async function archiveStaffNotifications(
  staffId: string,
  ids?: string[],
  restore = false
): Promise<number> {
  await ensureStaffNotificationsTable();
  const conv = getRawLibSqlClient("conversations");
  const nowIso = new Date().toISOString();
  let res;
  if (restore) {
    if (ids && ids.length > 0) {
      const marks = ids.map(() => "?").join(",");
      res = await conv.execute({
        sql: `UPDATE staff_notifications SET is_archived = 0, archived_at = NULL WHERE staff_id = ? AND id IN (${marks})`,
        args: [staffId, ...ids],
      });
    } else {
      res = await conv.execute({
        sql: `UPDATE staff_notifications SET is_archived = 0, archived_at = NULL WHERE staff_id = ? AND COALESCE(is_archived, 0) = 1`,
        args: [staffId],
      });
    }
  } else if (ids && ids.length > 0) {
    const marks = ids.map(() => "?").join(",");
    res = await conv.execute({
      sql: `UPDATE staff_notifications SET is_archived = 1, is_read = 1, archived_at = ? WHERE staff_id = ? AND id IN (${marks})`,
      args: [nowIso, staffId, ...ids],
    });
  } else {
    res = await conv.execute({
      sql: `UPDATE staff_notifications SET is_archived = 1, is_read = 1, archived_at = ? WHERE staff_id = ? AND COALESCE(is_archived, 0) = 0`,
      args: [nowIso, staffId],
    });
  }
  socketHub.emit("staff:mention", {
    staffId,
    action: restore ? "restored" : "archived",
    silent: true,
  });
  return Number(res.rowsAffected ?? 0);
}

export async function deleteStaffNotifications(
  staffId: string,
  opts?: { ids?: string[]; scope?: "ACTIVE" | "ARCHIVED" | "ALL" }
): Promise<number> {
  await ensureStaffNotificationsTable();
  const conv = getRawLibSqlClient("conversations");
  const ids = opts?.ids?.filter(Boolean) || [];
  let res;
  if (ids.length > 0) {
    const marks = ids.map(() => "?").join(",");
    res = await conv.execute({
      sql: `DELETE FROM staff_notifications WHERE staff_id = ? AND id IN (${marks})`,
      args: [staffId, ...ids],
    });
  } else if (opts?.scope === "ARCHIVED") {
    res = await conv.execute({
      sql: `DELETE FROM staff_notifications WHERE staff_id = ? AND COALESCE(is_archived, 0) = 1`,
      args: [staffId],
    });
  } else if (opts?.scope === "ACTIVE") {
    res = await conv.execute({
      sql: `DELETE FROM staff_notifications WHERE staff_id = ? AND COALESCE(is_archived, 0) = 0`,
      args: [staffId],
    });
  } else {
    res = await conv.execute({
      sql: `DELETE FROM staff_notifications WHERE staff_id = ?`,
      args: [staffId],
    });
  }
  socketHub.emit("staff:mention", { staffId, action: "deleted", silent: true });
  return Number(res.rowsAffected ?? 0);
}
