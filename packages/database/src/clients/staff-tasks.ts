import crypto from "node:crypto";
import { formatInTimeZone, toZonedTime } from "date-fns-tz";
import { getRawLibSqlClient } from "./handles";

export const TASK_IST_TZ = "Asia/Kolkata";

export type StaffTaskStatus = "PENDING" | "DONE" | "CANCELLED";
export type StaffTaskPriority = "URGENT" | "HIGH" | "NORMAL";
export type StaffTaskType =
  | "FOLLOW_UP"
  | "CALL"
  | "QUOTE"
  | "SEND_DETAILS"
  | "GENERAL";

export interface StaffTaskScheduledAttachment {
  mediaId?: string;
  waMediaId?: string;
  mediaType: "DOCUMENT" | "IMAGE" | "VIDEO" | "AUDIO";
  url: string;
  fileName?: string;
  mimeType?: string;
  title?: string;
  companyDocId?: string;
}

export interface StaffTaskScheduledAction {
  type: "ASSIGN_STAFF" | "RESOLVE_CHAT" | "RETURN_TO_ACRIO" | "SET_PRIORITY";
  staffId?: string;
  staffName?: string;
  summary?: string;
  priority?: "URGENT" | "HIGH" | "NORMAL";
  label?: string;
}

export interface StaffTaskRecord {
  id: string;
  conversationId: string | null;
  customerPhone: string;
  customerName: string;
  title: string;
  description: string;
  taskType: StaffTaskType;
  priority: StaffTaskPriority;
  status: StaffTaskStatus;
  dueAt: string | null;
  dueLabel: string;
  assignedStaffId: string | null;
  assignedStaffName: string;
  createdById: string | null;
  createdByName: string;
  source: string;
  sourceNoteId: string | null;
  scheduledMessageText: string;
  scheduledAttachment: StaffTaskScheduledAttachment | null;
  scheduledAction: StaffTaskScheduledAction | null;
  autoSendToClient: boolean;
  sentAt: string | null;
  sentMessageId: string | null;
  sendError: string;
  reminderSentAt: string | null;
  completedAt: string | null;
  completedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

let staffTasksTableReady = false;

export async function ensureStaffTasksTable(): Promise<void> {
  if (staffTasksTableReady) return;
  const conv = getRawLibSqlClient("conversations");
  await conv.batch(
    [
      `CREATE TABLE IF NOT EXISTS staff_tasks (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        customer_phone TEXT NOT NULL DEFAULT '',
        customer_name TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        task_type TEXT NOT NULL DEFAULT 'FOLLOW_UP',
        priority TEXT NOT NULL DEFAULT 'NORMAL',
        status TEXT NOT NULL DEFAULT 'PENDING',
        due_at TEXT,
        due_label TEXT NOT NULL DEFAULT '',
        assigned_staff_id TEXT,
        assigned_staff_name TEXT NOT NULL DEFAULT '',
        created_by_id TEXT,
        created_by_name TEXT NOT NULL DEFAULT 'ACRIO',
        source TEXT NOT NULL DEFAULT 'ACRIO_NOTE',
        source_note_id TEXT,
        scheduled_message_text TEXT NOT NULL DEFAULT '',
        scheduled_attachment_json TEXT NOT NULL DEFAULT '',
        scheduled_action_json TEXT NOT NULL DEFAULT '',
        auto_send_to_client INTEGER NOT NULL DEFAULT 0,
        sent_at TEXT,
        sent_message_id TEXT,
        send_error TEXT NOT NULL DEFAULT '',
        reminder_sent_at TEXT,
        completed_at TEXT,
        completed_by_name TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_staff_tasks_status_due ON staff_tasks (status, due_at)`,
      `CREATE INDEX IF NOT EXISTS idx_staff_tasks_assignee ON staff_tasks (assigned_staff_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_staff_tasks_conv ON staff_tasks (conversation_id, status)`,
    ],
    "write"
  );
  for (const ddl of [
    `ALTER TABLE staff_tasks ADD COLUMN scheduled_message_text TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE staff_tasks ADD COLUMN scheduled_attachment_json TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE staff_tasks ADD COLUMN scheduled_action_json TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE staff_tasks ADD COLUMN auto_send_to_client INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE staff_tasks ADD COLUMN sent_at TEXT`,
    `ALTER TABLE staff_tasks ADD COLUMN sent_message_id TEXT`,
    `ALTER TABLE staff_tasks ADD COLUMN send_error TEXT NOT NULL DEFAULT ''`,
  ]) {
    await conv.execute(ddl).catch(() => {});
  }
  staffTasksTableReady = true;
}

export function formatTaskDueLabelIst(dueAtIso: string | null, now: Date = new Date()): string {
  if (!dueAtIso) return "";
  const dt = new Date(dueAtIso);
  if (Number.isNaN(dt.getTime())) return "";
  const dueKey = formatInTimeZone(dt, TASK_IST_TZ, "yyyy-MM-dd");
  const todayKey = formatInTimeZone(now, TASK_IST_TZ, "yyyy-MM-dd");
  const tomorrowKey = formatInTimeZone(
    new Date(now.getTime() + 86400000),
    TASK_IST_TZ,
    "yyyy-MM-dd"
  );
  const clock = formatInTimeZone(dt, TASK_IST_TZ, "h:mm a");
  if (dueKey === todayKey) return `Today, ${clock} IST`;
  if (dueKey === tomorrowKey) return `Tomorrow, ${clock} IST`;
  return formatInTimeZone(dt, TASK_IST_TZ, "dd MMM yyyy, h:mm a 'IST'");
}

function buildIstIsoFromYmdHm(year: number, month1To12: number, day: number, hour24: number, minute: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const istString = `${year}-${pad(month1To12)}-${pad(day)}T${pad(hour24)}:${pad(minute)}:00+05:30`;
  return new Date(istString).toISOString();
}

const WEEKDAY_INDEX: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

/**
 * Resolves either a pre-computed ISO timestamp or natural-language IST due expression
 * (e.g. "by 4pm today", "tomorrow 11am", "in 2 hours", "Monday morning") into UTC ISO + friendly IST label.
 */
export function resolveTaskDueAtIst(input: {
  dueAtIso?: string | null;
  dueText?: string | null;
  now?: Date;
}): { dueAtIso: string | null; dueLabel: string } {
  const now = input.now || new Date();

  if (input.dueAtIso && String(input.dueAtIso).trim()) {
    const raw = String(input.dueAtIso).trim();
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      const iso = parsed.toISOString();
      return {
        dueAtIso: iso,
        dueLabel: formatTaskDueLabelIst(iso, now),
      };
    }
  }

  const text = String(input.dueText || "").trim();
  if (!text) return { dueAtIso: null, dueLabel: "" };
  const lower = text.toLowerCase();

  // Relative durations: "in 30 mins", "in 2 hours", "after 45 minutes"
  const relMatch =
    /\b(?:in|after)\s+(\d+(?:\.\d+)?)\s*(min|mins|minute|minutes|hr|hrs|hour|hours|day|days)\b/i.exec(
      lower
    );
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      const ms = unit.startsWith("day")
        ? amount * 86400000
        : unit.startsWith("h")
        ? amount * 3600000
        : amount * 60000;
      const target = new Date(now.getTime() + Math.round(ms));
      const iso = target.toISOString();
      return { dueAtIso: iso, dueLabel: formatTaskDueLabelIst(iso, now) };
    }
  }

  const nowZoned = toZonedTime(now, TASK_IST_TZ);
  let targetDayOffset = 0;
  let explicitDaySet = false;

  if (/\btomorrow\b|\btmrw\b|\btmr\b/i.test(lower)) {
    targetDayOffset = 1;
    explicitDaySet = true;
  } else if (/\btoday\b/i.test(lower)) {
    targetDayOffset = 0;
    explicitDaySet = true;
  } else {
    const dayMatch =
      /\b(next\s+)?(monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thur|thu|friday|fri|saturday|sat|sunday|sun)\b/i.exec(
        lower
      );
    if (dayMatch) {
      const targetDow = WEEKDAY_INDEX[dayMatch[2].toLowerCase()];
      const currentDow = nowZoned.getDay();
      let delta = (targetDow - currentDow + 7) % 7;
      if (delta === 0 || dayMatch[1]) {
        delta = delta === 0 ? 7 : delta;
      }
      targetDayOffset = delta;
      explicitDaySet = true;
    }
  }

  // Parse explicit clock time such as "4pm", "4:30 pm", "16:00", "11.30am"
  let hour24: number | null = null;
  let minute = 0;

  const amPmMatch =
    /\b(\d{1,2})(?::|\.)?(\d{2})?\s*(a\.?m\.?|p\.?m\.?)\b/i.exec(lower);
  if (amPmMatch) {
    const rawH = Number(amPmMatch[1]);
    const rawM = amPmMatch[2] ? Number(amPmMatch[2]) : 0;
    const isPm = amPmMatch[3].toLowerCase().startsWith("p");
    if (rawH >= 1 && rawH <= 12 && rawM >= 0 && rawM <= 59) {
      hour24 = rawH === 12 ? (isPm ? 12 : 0) : isPm ? rawH + 12 : rawH;
      minute = rawM;
    }
  } else {
    const milMatch = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(lower);
    if (milMatch) {
      hour24 = Number(milMatch[1]);
      minute = Number(milMatch[2]);
    }
  }

  // Day-part defaults if no exact clock time was found
  if (hour24 === null) {
    if (/\bmorning\b/i.test(lower)) {
      hour24 = 10;
      minute = 0;
    } else if (/\bafternoon\b/i.test(lower)) {
      hour24 = 14;
      minute = 0;
    } else if (/\bevening\b/i.test(lower)) {
      hour24 = 17;
      minute = 30;
    } else if (/\b(?:eod|end of day|closing)\b/i.test(lower)) {
      hour24 = 18;
      minute = 0;
    } else if (explicitDaySet) {
      hour24 = 10;
      minute = 0;
    }
  }

  if (hour24 === null) {
    return { dueAtIso: null, dueLabel: "" };
  }

  const targetDateRef = new Date(now.getTime() + targetDayOffset * 86400000);
  const zonedTarget = toZonedTime(targetDateRef, TASK_IST_TZ);
  let iso = buildIstIsoFromYmdHm(
    zonedTarget.getFullYear(),
    zonedTarget.getMonth() + 1,
    zonedTarget.getDate(),
    hour24,
    minute
  );

  // If no explicit day word was used and time is already >30m past today in IST, roll to tomorrow
  if (!explicitDaySet && Date.parse(iso) < now.getTime() - 30 * 60 * 1000) {
    const nextDay = toZonedTime(new Date(now.getTime() + 86400000), TASK_IST_TZ);
    iso = buildIstIsoFromYmdHm(
      nextDay.getFullYear(),
      nextDay.getMonth() + 1,
      nextDay.getDate(),
      hour24,
      minute
    );
  }

  return {
    dueAtIso: iso,
    dueLabel: formatTaskDueLabelIst(iso, now),
  };
}

function mapStaffTaskRow(r: Record<string, unknown>): StaffTaskRecord {
  const rawStatus = String(r.status || "PENDING").toUpperCase();
  const status: StaffTaskStatus =
    rawStatus === "DONE" || rawStatus === "CANCELLED"
      ? (rawStatus as StaffTaskStatus)
      : "PENDING";

  const rawPriority = String(r.priority || "NORMAL").toUpperCase();
  const priority: StaffTaskPriority =
    rawPriority === "URGENT" || rawPriority === "HIGH"
      ? (rawPriority as StaffTaskPriority)
      : "NORMAL";

  const rawType = String(r.task_type || "FOLLOW_UP").toUpperCase();
  const taskType: StaffTaskType = (
    ["FOLLOW_UP", "CALL", "QUOTE", "SEND_DETAILS", "GENERAL"].includes(rawType)
      ? rawType
      : "FOLLOW_UP"
  ) as StaffTaskType;

  const dueAt = r.due_at ? String(r.due_at) : null;
  const dueLabel =
    dueAt ? formatTaskDueLabelIst(dueAt) : String(r.due_label || "");

  let scheduledAttachment: StaffTaskScheduledAttachment | null = null;
  if (r.scheduled_attachment_json) {
    try {
      const parsedAtt = JSON.parse(String(r.scheduled_attachment_json));
      if (parsedAtt && typeof parsedAtt === "object" && parsedAtt.url) {
        scheduledAttachment = parsedAtt as StaffTaskScheduledAttachment;
      }
    } catch {
      scheduledAttachment = null;
    }
  }

  let scheduledAction: StaffTaskScheduledAction | null = null;
  if (r.scheduled_action_json) {
    try {
      const parsedAct = JSON.parse(String(r.scheduled_action_json));
      if (parsedAct && typeof parsedAct === "object" && parsedAct.type) {
        scheduledAction = parsedAct as StaffTaskScheduledAction;
      }
    } catch {
      scheduledAction = null;
    }
  }

  return {
    id: String(r.id),
    conversationId: r.conversation_id ? String(r.conversation_id) : null,
    customerPhone: String(r.customer_phone || ""),
    customerName: String(r.customer_name || ""),
    title: String(r.title || ""),
    description: String(r.description || ""),
    taskType,
    priority,
    status,
    dueAt,
    dueLabel,
    assignedStaffId: r.assigned_staff_id ? String(r.assigned_staff_id) : null,
    assignedStaffName: String(r.assigned_staff_name || ""),
    createdById: r.created_by_id ? String(r.created_by_id) : null,
    createdByName: String(r.created_by_name || "ACRIO"),
    source: String(r.source || "ACRIO_NOTE"),
    sourceNoteId: r.source_note_id ? String(r.source_note_id) : null,
    scheduledMessageText: String(r.scheduled_message_text || ""),
    scheduledAttachment,
    scheduledAction,
    autoSendToClient: Number(r.auto_send_to_client ?? 0) === 1,
    sentAt: r.sent_at ? String(r.sent_at) : null,
    sentMessageId: r.sent_message_id ? String(r.sent_message_id) : null,
    sendError: String(r.send_error || ""),
    reminderSentAt: r.reminder_sent_at ? String(r.reminder_sent_at) : null,
    completedAt: r.completed_at ? String(r.completed_at) : null,
    completedByName: r.completed_by_name ? String(r.completed_by_name) : null,
    createdAt: String(r.created_at || ""),
    updatedAt: String(r.updated_at || ""),
  };
}

export async function createStaffTask(params: {
  conversationId?: string | null;
  customerPhone?: string;
  customerName?: string;
  title: string;
  description?: string;
  taskType?: StaffTaskType;
  priority?: StaffTaskPriority;
  dueAt?: string | null;
  dueLabel?: string;
  assignedStaffId?: string | null;
  assignedStaffName?: string;
  createdById?: string | null;
  createdByName?: string;
  source?: string;
  sourceNoteId?: string | null;
  scheduledMessageText?: string;
  scheduledAttachment?: StaffTaskScheduledAttachment | null;
  scheduledAction?: StaffTaskScheduledAction | null;
  autoSendToClient?: boolean;
}): Promise<StaffTaskRecord> {
  await ensureStaffTasksTable();
  const conv = getRawLibSqlClient("conversations");
  const nowIso = new Date().toISOString();
  const id = `tsk_${crypto.randomUUID().slice(0, 10)}`;
  const dueLabel = params.dueAt
    ? params.dueLabel || formatTaskDueLabelIst(params.dueAt)
    : params.dueLabel || "";
  const scheduledText = String(params.scheduledMessageText || "").trim();
  const scheduledAttJson = params.scheduledAttachment
    ? JSON.stringify(params.scheduledAttachment)
    : "";
  const scheduledActJson = params.scheduledAction
    ? JSON.stringify(params.scheduledAction)
    : "";
  const autoSend = params.autoSendToClient ? 1 : 0;

  await conv.execute({
    sql: `INSERT INTO staff_tasks (
      id, conversation_id, customer_phone, customer_name, title, description,
      task_type, priority, status, due_at, due_label,
      assigned_staff_id, assigned_staff_name, created_by_id, created_by_name,
      source, source_note_id, scheduled_message_text, scheduled_attachment_json,
      scheduled_action_json, auto_send_to_client,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      params.conversationId || null,
      String(params.customerPhone || "").trim(),
      String(params.customerName || "").trim(),
      String(params.title || "Follow up with customer").trim().slice(0, 220),
      String(params.description || "").trim().slice(0, 2000),
      params.taskType || "FOLLOW_UP",
      params.priority || "NORMAL",
      params.dueAt || null,
      dueLabel,
      params.assignedStaffId || null,
      String(params.assignedStaffName || "").trim(),
      params.createdById || null,
      String(params.createdByName || "ACRIO").trim(),
      String(params.source || "ACRIO_NOTE"),
      params.sourceNoteId || null,
      scheduledText,
      scheduledAttJson,
      scheduledActJson,
      autoSend,
      nowIso,
      nowIso,
    ],
  });

  const created = await getStaffTaskById(id);
  if (created) return created;
  return {
    id,
    conversationId: params.conversationId || null,
    customerPhone: String(params.customerPhone || ""),
    customerName: String(params.customerName || ""),
    title: String(params.title || ""),
    description: String(params.description || ""),
    taskType: params.taskType || "FOLLOW_UP",
    priority: params.priority || "NORMAL",
    status: "PENDING",
    dueAt: params.dueAt || null,
    dueLabel,
    assignedStaffId: params.assignedStaffId || null,
    assignedStaffName: String(params.assignedStaffName || ""),
    createdById: params.createdById || null,
    createdByName: String(params.createdByName || "ACRIO"),
    source: String(params.source || "ACRIO_NOTE"),
    sourceNoteId: params.sourceNoteId || null,
    scheduledMessageText: scheduledText,
    scheduledAttachment: params.scheduledAttachment || null,
    scheduledAction: params.scheduledAction || null,
    autoSendToClient: Boolean(params.autoSendToClient),
    sentAt: null,
    sentMessageId: null,
    sendError: "",
    reminderSentAt: null,
    completedAt: null,
    completedByName: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function getStaffTaskById(id: string): Promise<StaffTaskRecord | null> {
  await ensureStaffTasksTable();
  const conv = getRawLibSqlClient("conversations");
  const res = await conv.execute({
    sql: `SELECT * FROM staff_tasks WHERE id = ? LIMIT 1`,
    args: [id],
  });
  return res.rows[0]
    ? mapStaffTaskRow(res.rows[0] as Record<string, unknown>)
    : null;
}

export async function listStaffTasks(filters?: {
  status?: string;
  assignedStaffId?: string;
  conversationId?: string;
  limit?: number;
}): Promise<StaffTaskRecord[]> {
  await ensureStaffTasksTable();
  const conv = getRawLibSqlClient("conversations");
  const clauses: string[] = [];
  const args: (string | number)[] = [];

  if (filters?.status && filters.status !== "ALL") {
    clauses.push("status = ?");
    args.push(filters.status.toUpperCase());
  }
  if (filters?.assignedStaffId) {
    clauses.push("assigned_staff_id = ?");
    args.push(filters.assignedStaffId);
  }
  if (filters?.conversationId) {
    clauses.push("conversation_id = ?");
    args.push(filters.conversationId);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const lim = Math.min(400, Math.max(1, filters?.limit ?? 200));
  args.push(lim);

  const res = await conv.execute({
    sql: `SELECT * FROM staff_tasks
          ${whereSql}
          ORDER BY
            CASE status WHEN 'PENDING' THEN 0 WHEN 'DONE' THEN 1 ELSE 2 END,
            CASE WHEN due_at IS NULL THEN 1 ELSE 0 END,
            due_at ASC,
            created_at DESC
          LIMIT ?`,
    args,
  });
  return res.rows.map((r) => mapStaffTaskRow(r as Record<string, unknown>));
}

export async function updateStaffTask(
  id: string,
  patch: {
    status?: StaffTaskStatus;
    title?: string;
    description?: string;
    priority?: StaffTaskPriority;
    dueAt?: string | null;
    dueLabel?: string;
    assignedStaffId?: string | null;
    assignedStaffName?: string;
    completedByName?: string | null;
    scheduledMessageText?: string;
    scheduledAttachment?: StaffTaskScheduledAttachment | null;
    scheduledAction?: StaffTaskScheduledAction | null;
    autoSendToClient?: boolean;
    resetReminder?: boolean;
  }
): Promise<StaffTaskRecord | null> {
  await ensureStaffTasksTable();
  const conv = getRawLibSqlClient("conversations");
  const nowIso = new Date().toISOString();
  const sets: string[] = ["updated_at = ?"];
  const args: (string | number | null)[] = [nowIso];

  if (patch.status) {
    sets.push("status = ?");
    args.push(patch.status);
    if (patch.status === "DONE") {
      sets.push("completed_at = ?", "completed_by_name = ?");
      args.push(nowIso, patch.completedByName || "Staff");
    } else if (patch.status === "PENDING") {
      sets.push("completed_at = NULL", "completed_by_name = NULL");
    }
  }
  if (typeof patch.title === "string" && patch.title.trim()) {
    sets.push("title = ?");
    args.push(patch.title.trim().slice(0, 220));
  }
  if (typeof patch.description === "string") {
    sets.push("description = ?");
    args.push(patch.description.trim().slice(0, 2000));
  }
  if (patch.priority) {
    sets.push("priority = ?");
    args.push(patch.priority);
  }
  if (patch.dueAt !== undefined) {
    sets.push("due_at = ?", "due_label = ?");
    const lbl = patch.dueAt
      ? patch.dueLabel || formatTaskDueLabelIst(patch.dueAt)
      : patch.dueLabel || "";
    args.push(patch.dueAt, lbl);
  } else if (patch.dueLabel !== undefined) {
    sets.push("due_label = ?");
    args.push(patch.dueLabel);
  }
  if (patch.resetReminder) {
    sets.push("reminder_sent_at = NULL", "send_error = ''");
  }
  if (typeof patch.scheduledMessageText === "string") {
    sets.push("scheduled_message_text = ?");
    args.push(patch.scheduledMessageText.trim());
  }
  if (patch.scheduledAttachment !== undefined) {
    sets.push("scheduled_attachment_json = ?");
    args.push(
      patch.scheduledAttachment ? JSON.stringify(patch.scheduledAttachment) : ""
    );
  }
  if (patch.scheduledAction !== undefined) {
    sets.push("scheduled_action_json = ?");
    args.push(patch.scheduledAction ? JSON.stringify(patch.scheduledAction) : "");
  }
  if (typeof patch.autoSendToClient === "boolean") {
    sets.push("auto_send_to_client = ?");
    args.push(patch.autoSendToClient ? 1 : 0);
  }
  if (patch.assignedStaffId !== undefined) {
    sets.push("assigned_staff_id = ?", "assigned_staff_name = ?");
    args.push(patch.assignedStaffId, patch.assignedStaffName || "");
  }

  args.push(id);
  await conv.execute({
    sql: `UPDATE staff_tasks SET ${sets.join(", ")} WHERE id = ?`,
    args,
  });

  return getStaffTaskById(id);
}

export async function deleteStaffTask(id: string): Promise<void> {
  await ensureStaffTasksTable();
  const conv = getRawLibSqlClient("conversations");
  await conv.execute({
    sql: `DELETE FROM staff_tasks WHERE id = ?`,
    args: [id],
  });
}

export async function listDueUnremindedStaffTasks(
  nowIso: string,
  limit = 25
): Promise<StaffTaskRecord[]> {
  await ensureStaffTasksTable();
  const conv = getRawLibSqlClient("conversations");
  const res = await conv.execute({
    sql: `SELECT * FROM staff_tasks
          WHERE status = 'PENDING'
            AND due_at IS NOT NULL
            AND due_at != ''
            AND due_at <= ?
            AND (reminder_sent_at IS NULL OR reminder_sent_at = '')
          ORDER BY due_at ASC
          LIMIT ?`,
    args: [nowIso, limit],
  });
  return res.rows.map((r) => mapStaffTaskRow(r as Record<string, unknown>));
}

export async function markStaffTaskReminded(
  id: string,
  nowIso: string
): Promise<boolean> {
  await ensureStaffTasksTable();
  const conv = getRawLibSqlClient("conversations");
  const res = await conv.execute({
    sql: `UPDATE staff_tasks
          SET reminder_sent_at = ?, updated_at = ?
          WHERE id = ? AND status = 'PENDING' AND (reminder_sent_at IS NULL OR reminder_sent_at = '')`,
    args: [nowIso, nowIso, id],
  });
  return (res.rowsAffected ?? 0) > 0;
}

export async function markStaffTaskAutoSent(
  id: string,
  params: {
    sentAt: string;
    sentMessageId: string;
    completedByName: string;
  }
): Promise<StaffTaskRecord | null> {
  await ensureStaffTasksTable();
  const conv = getRawLibSqlClient("conversations");
  await conv.execute({
    sql: `UPDATE staff_tasks
          SET status = 'DONE',
              sent_at = ?,
              sent_message_id = ?,
              send_error = '',
              completed_at = ?,
              completed_by_name = ?,
              reminder_sent_at = ?,
              updated_at = ?
          WHERE id = ?`,
    args: [
      params.sentAt,
      params.sentMessageId,
      params.sentAt,
      params.completedByName || "ACRIO",
      params.sentAt,
      params.sentAt,
      id,
    ],
  });
  return getStaffTaskById(id);
}

export async function markStaffTaskSendError(
  id: string,
  errorText: string
): Promise<void> {
  await ensureStaffTasksTable();
  const conv = getRawLibSqlClient("conversations");
  const nowIso = new Date().toISOString();
  await conv.execute({
    sql: `UPDATE staff_tasks SET send_error = ?, updated_at = ? WHERE id = ?`,
    args: [String(errorText || "Delivery failed").slice(0, 500), nowIso, id],
  });
}
