import crypto from "node:crypto";
import {
  formatWhatsAppOutboundText,
  type AcrioChatTranscriptEntry,
  type AcrioFollowUpProposal,
} from "@cc/connections";
import {
  createStaffTask,
  ensureDatabasesBootstrapped,
  ensureStaffTasksTable,
  getRawLibSqlClient,
  type StaffTaskRecord,
} from "@cc/database";
import { socketHub } from "@cc/sockets";
import { createNotification } from "@cc/workers/staff-notes/notifications";
import type { ScheduledTaskNoteMetadata } from "@cc/workers/staff-notes/types";
import { computeNextWorkingHoursSlotIst } from "./time-ist";

export function formatSafeCustomerDisplayName(
  rawName: string | null | undefined,
  phone?: string | null | undefined
): string {
  const cleaned = String(rawName || "").trim();
  if (/[\p{L}\p{N}]/u.test(cleaned)) {
    return cleaned;
  }
  const cleanPhone = String(phone || "").trim();
  return cleanPhone || "this client";
}

export interface LoadedAcrioChatContext {
  conversationId: string;
  customerPhone: string;
  customerName: string;
  status: string;
  smartCategory: string;
  assignedStaffId: string | null;
  assignedStaffName: string;
  assignedTeamName: string;
  unreadCount: number;
  windowExpiresAt: string | null;
  isInternalTeam: boolean;
  hasPendingTask: boolean;
  hasRecentAutoFollowUp: boolean;
  transcript: AcrioChatTranscriptEntry[];
}

function extractVoiceTranscriptFromMetadata(metaRaw: unknown): string {
  if (!metaRaw) return "";
  try {
    const meta = JSON.parse(String(metaRaw)) as Record<string, unknown>;
    const va = meta.voiceAnalysis as Record<string, unknown> | undefined;
    const aiTrans = meta.aiTranslation as Record<string, unknown> | undefined;
    const candidates = [
      va?.transcript,
      meta.voiceTranscript,
      aiTrans?.translatedText,
      meta.transcript,
    ];
    for (const c of candidates) {
      if (typeof c === "string" && c.trim()) {
        return c.trim();
      }
    }
  } catch {
    // ignore invalid metadata JSON
  }
  return "";
}

/**
 * Loads the conversation row, recent 20 messages (including voice note transcripts
 * and internal notes), and pending follow-up task status for ACRIO pre-action reasoning.
 */
export async function loadFullConversationContextForAcrio(
  conversationId: string
): Promise<LoadedAcrioChatContext | null> {
  if (!conversationId) return null;
  await ensureDatabasesBootstrapped();
  await ensureStaffTasksTable().catch(() => {});

  const conv = getRawLibSqlClient("conversations");
  const cutoff48hIso = new Date(Date.now() - 48 * 3600 * 1000).toISOString();

  const [convRes, msgsRes, pendingTaskRes, recentAutoRes] = await Promise.all([
    conv.execute({
      sql: `SELECT id, customer_phone, customer_name, status, smart_category,
                   assigned_staff_id, assigned_staff_name, assigned_team_name,
                   unread_count, window_expires_at
            FROM conversations
            WHERE id = ?
            LIMIT 1`,
      args: [conversationId],
    }),
    conv.execute({
      sql: `SELECT id, direction, sender_type, sender_name, message_type, body, metadata_json, created_at
            FROM messages
            WHERE conversation_id = ?
            ORDER BY created_at DESC
            LIMIT 20`,
      args: [conversationId],
    }),
    conv
      .execute({
        sql: `SELECT id FROM staff_tasks
              WHERE conversation_id = ? AND status = 'PENDING'
              LIMIT 1`,
        args: [conversationId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] })),
    conv
      .execute({
        sql: `SELECT id FROM staff_tasks
              WHERE conversation_id = ?
                AND source = 'ACRIO_AUTO_FOLLOWUP'
                AND created_at >= ?
              LIMIT 1`,
        args: [conversationId, cutoff48hIso],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] })),
  ]);

  const cRow = convRes.rows[0];
  if (!cRow) return null;

  const smartCategory = String(cRow.smart_category || "");
  const assignedTeamName = String(cRow.assigned_team_name || "");
  const isInternalTeam =
    smartCategory === "Internal Team" || assignedTeamName === "Internal Team Desk";

  const transcript: AcrioChatTranscriptEntry[] = [...msgsRes.rows]
    .reverse()
    .map((r) => {
      const msgType = String(r.message_type || "");
      const direction = String(r.direction || "INBOUND");
      const isNote = msgType === "INTERNAL_NOTE" || direction === "INTERNAL";
      return {
        id: String(r.id),
        direction,
        senderType: r.sender_type ? String(r.sender_type) : undefined,
        senderName: r.sender_name ? String(r.sender_name) : undefined,
        body: String(r.body || ""),
        isNote,
        voiceTranscript: extractVoiceTranscriptFromMetadata(r.metadata_json),
        createdAt: r.created_at ? String(r.created_at) : undefined,
      };
    });

  const rawAssignedId = cRow.assigned_staff_id ? String(cRow.assigned_staff_id) : "";

  return {
    conversationId: String(cRow.id),
    customerPhone: String(cRow.customer_phone || ""),
    customerName: String(cRow.customer_name || cRow.customer_phone || "Customer"),
    status: String(cRow.status || "OPEN"),
    smartCategory,
    assignedStaffId: rawAssignedId || null,
    assignedStaffName: String(cRow.assigned_staff_name || ""),
    assignedTeamName,
    unreadCount: Number(cRow.unread_count ?? 0),
    windowExpiresAt: cRow.window_expires_at ? String(cRow.window_expires_at) : null,
    isInternalTeam,
    hasPendingTask: pendingTaskRes.rows.length > 0,
    hasRecentAutoFollowUp: recentAutoRes.rows.length > 0,
    transcript,
  };
}

/**
 * Inserts an ACRIO internal team note, emits live socket update, and sends an in-app mention
 * notification when a valid human staff member is tagged.
 */
export async function postAcrioTeamNoteWithMention(params: {
  conversationId: string;
  customerName: string;
  body: string;
  metadata: Record<string, unknown>;
  mentionStaffId?: string | null;
  mentionStaffName?: string;
  notificationType?: "MENTION" | "TASK_REMINDER";
  notificationText?: string;
  nowIso?: string;
  msgPrefix?: string;
}): Promise<string> {
  const conv = getRawLibSqlClient("conversations");
  const nowIso = params.nowIso || new Date().toISOString();
  const msgId = `${params.msgPrefix || "msg_acrio_note"}_${crypto
    .randomUUID()
    .slice(0, 8)}`;

  await conv.execute({
    sql: `INSERT INTO messages (
      id, conversation_id, direction, sender_type, sender_name, message_type,
      billing_category, body, metadata_json, delivery_status, created_at
    ) VALUES (?, ?, 'INTERNAL', 'ACRIO', 'ACRIO', 'INTERNAL_NOTE', 'INTERNAL', ?, ?, 'SAVED', ?)`,
    args: [
      msgId,
      params.conversationId,
      params.body,
      JSON.stringify(params.metadata),
      nowIso,
    ],
  });

  socketHub.emit("note:new", {
    conversationId: params.conversationId,
    messageId: msgId,
    senderName: "ACRIO",
    noteText: params.body,
  });

  if (params.mentionStaffId && params.mentionStaffId !== "ACRIO") {
    await createNotification({
      staffId: params.mentionStaffId,
      type: params.notificationType || "MENTION",
      conversationId: params.conversationId,
      messageId: msgId,
      fromName: "ACRIO",
      customerName: params.customerName || "Customer",
      text: (params.notificationText || params.body).slice(0, 320),
    }).catch(() => {});
  }

  return msgId;
}

/**
 * Automatically schedules a working-hours IST follow-up task and client message when the chat
 * indicates a pending follow-up and no active or recent auto-follow-up exists.
 */
export async function autoScheduleFollowUpIfSafe(params: {
  conversationId: string;
  customerPhone: string;
  customerName: string;
  assignedStaffId?: string | null;
  assignedStaffName?: string;
  proposal: AcrioFollowUpProposal;
  nowMs?: number;
}): Promise<StaffTaskRecord | null> {
  if (
    !params.conversationId ||
    !params.proposal.needed ||
    !params.proposal.draftMessage ||
    params.proposal.draftMessage.trim().length < 8
  ) {
    return null;
  }

  await ensureDatabasesBootstrapped();
  await ensureStaffTasksTable().catch(() => {});
  const conv = getRawLibSqlClient("conversations");
  const nowMs = params.nowMs ?? Date.now();
  const cutoff48hIso = new Date(nowMs - 48 * 3600 * 1000).toISOString();

  // Re-verify latest DB guards right before creating the follow-up task
  const [convRes, pendingRes, recentAutoRes] = await Promise.all([
    conv.execute({
      sql: `SELECT status, smart_category, assigned_team_name, assigned_staff_id, assigned_staff_name, window_expires_at
            FROM conversations WHERE id = ? LIMIT 1`,
      args: [params.conversationId],
    }),
    conv
      .execute({
        sql: `SELECT id FROM staff_tasks
              WHERE conversation_id = ? AND status = 'PENDING'
              LIMIT 1`,
        args: [params.conversationId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] })),
    conv
      .execute({
        sql: `SELECT id FROM staff_tasks
              WHERE conversation_id = ?
                AND source = 'ACRIO_AUTO_FOLLOWUP'
                AND created_at >= ?
              LIMIT 1`,
        args: [params.conversationId, cutoff48hIso],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] })),
  ]);

  const cRow = convRes.rows[0];
  if (!cRow) return null;

  const status = String(cRow.status || "OPEN");
  const smartCat = String(cRow.smart_category || "");
  const teamName = String(cRow.assigned_team_name || "");
  if (
    status === "RESOLVED" ||
    smartCat === "Internal Team" ||
    teamName === "Internal Team Desk"
  ) {
    return null;
  }
  if (pendingRes.rows.length > 0 || recentAutoRes.rows.length > 0) {
    return null;
  }

  const liveStaffId =
    (cRow.assigned_staff_id ? String(cRow.assigned_staff_id) : "") ||
    (params.assignedStaffId || "");
  const liveStaffName =
    (cRow.assigned_staff_name ? String(cRow.assigned_staff_name) : "") ||
    (params.assignedStaffName || "");
  const humanStaffId = liveStaffId && liveStaffId !== "ACRIO" ? liveStaffId : null;
  const humanStaffName = humanStaffId
    ? liveStaffName || "Team Member"
    : "ACRIO";

  const rawWinExp = cRow.window_expires_at ? String(cRow.window_expires_at) : "";
  const winExpMs = rawWinExp ? Date.parse(rawWinExp) : Number.NaN;
  const slot = computeNextWorkingHoursSlotIst(nowMs, params.proposal.offsetHours, {
    windowExpiresAtMs: Number.isFinite(winExpMs) ? winExpMs : null,
  });
  const canAutoSend = slot.fitsIn24hWindow;
  const safeClientName = formatSafeCustomerDisplayName(
    params.customerName,
    params.customerPhone
  );
  const cleanDraft = formatWhatsAppOutboundText(params.proposal.draftMessage).trim();

  const createdTask = await createStaffTask({
    conversationId: params.conversationId,
    customerPhone: params.customerPhone,
    customerName: safeClientName,
    title: params.proposal.title || "Follow up with customer",
    description:
      params.proposal.reason ||
      "Automatically scheduled by ACRIO after reading the chat.",
    taskType: "FOLLOW_UP",
    priority: "NORMAL",
    dueAt: slot.dueAtIso,
    dueLabel: slot.dueLabel,
    assignedStaffId: humanStaffId,
    assignedStaffName: humanStaffName,
    createdById: "ACRIO",
    createdByName: "ACRIO",
    source: "ACRIO_AUTO_FOLLOWUP",
    scheduledMessageText: cleanDraft,
    autoSendToClient: canAutoSend,
  });

  const taskMeta: ScheduledTaskNoteMetadata = {
    id: createdTask.id,
    title: createdTask.title,
    status: "PENDING",
    dueAt: createdTask.dueAt,
    dueLabel: createdTask.dueLabel,
    scheduledMessageText: createdTask.scheduledMessageText,
    assignedStaffName: createdTask.assignedStaffName,
    customerName: safeClientName,
  };

  const tagPrefix = humanStaffId ? `@${humanStaffName} ` : "";
  const noteBody = canAutoSend
    ? `${tagPrefix}Auto-scheduled a follow-up for *${safeClientName}* (${createdTask.dueLabel}) within the 24-hour chat window so you do not have to track it manually.\n\n*Reason:* ${
        params.proposal.reason || "Customer is awaiting follow-up."
      }`
    : `${tagPrefix}Created a follow-up reminder for *${safeClientName}* (${createdTask.dueLabel}). Auto-send was turned off because the 24-hour window closes before the next working-hours slot. Please send an approved Utility template (such as \`cc_enquiry_followup_update\`) if needed.\n\n*Reason:* ${
        params.proposal.reason || "Customer is awaiting follow-up."
      }`;

  await postAcrioTeamNoteWithMention({
    conversationId: params.conversationId,
    customerName: safeClientName,
    body: noteBody,
    metadata: {
      acrioReply: true,
      isAutoFollowUpNote: true,
      isSystemStatusNote: true,
      scheduledTask: taskMeta,
      scheduledTasks: [taskMeta],
    },
    mentionStaffId: humanStaffId,
    mentionStaffName: humanStaffName,
    notificationType: "TASK_REMINDER",
    notificationText: `Auto-scheduled follow-up (${createdTask.dueLabel}): ${createdTask.title}`,
    msgPrefix: "msg_auto_fu",
  });

  socketHub.emit("task:updated", {
    conversationId: params.conversationId,
    taskId: createdTask.id,
    assignedStaffId: humanStaffId || "",
    status: "PENDING",
    created: true,
  });

  return createdTask;
}
