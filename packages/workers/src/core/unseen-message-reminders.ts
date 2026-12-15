import { analyzeChatBeforeAcrioAction } from "@cc/connections";
import { ensureDatabasesBootstrapped, getRawLibSqlClient } from "@cc/database";
import {
  autoScheduleFollowUpIfSafe,
  formatSafeCustomerDisplayName,
  loadFullConversationContextForAcrio,
  postAcrioTeamNoteWithMention,
} from "./acrio-chat-context";
import {
  computeWorkingMinutesBetweenIst,
  isWithinWorkingHoursIst,
} from "./time-ist";

export const UNSEEN_REMINDER_THRESHOLD_WORKING_MINUTES = 60;

let unseenCheckRunning = false;

const CLOSING_ACK_RE =
  /^(?:ok+|okay|kk?|okey|sure|done|noted|fine|thanks|thank\s*you|tq|ty|thx|great|cool|good|nice|ji|yes|yep|sare|sari|theek(?:\s+hai)?|thik(?:\s+hai)?|acha+|accha+|hnji|haan|ok\s+sir|ok\s+madam|ok\s+mam|thanks\s+sir|thank\s+you\s+sir|[👍👌🙏🤝✅❤️😊🙂]+)[.!]*$/i;

function isClosingAckOnlyBurst(msgs: { body?: string; voiceTranscript?: string }[]): boolean {
  if (msgs.length === 0) return false;
  return msgs.every((m) => {
    if (m.voiceTranscript && m.voiceTranscript.trim()) return false;
    const body = String(m.body || "").trim();
    if (!body) return false;
    return CLOSING_ACK_RE.test(body);
  });
}

/**
 * Checks open, human-assigned customer conversations during Classic Concepts working hours
 * (Mon-Sat 10:00 AM to 7:00 PM IST, Sunday closed).
 * When a customer message has been unseen (`unread_count > 0` and no reply) for 60+ minutes
 * inside working hours, ACRIO reads the full recent chat, tags the assigned person (`@StaffName`)
 * with a clear summary of what the client is waiting on, and auto-schedules a follow-up if needed.
 */
export async function checkAndRemindUnseenClientMessages(opts?: {
  nowMs?: number;
  skipAi?: boolean;
}): Promise<number> {
  const nowMs = opts?.nowMs ?? Date.now();
  if (!isWithinWorkingHoursIst(nowMs)) {
    return 0;
  }

  if (unseenCheckRunning) return 0;
  unseenCheckRunning = true;
  let remindedCount = 0;

  try {
    await ensureDatabasesBootstrapped();
    const conv = getRawLibSqlClient("conversations");
    const nowIso = new Date(nowMs).toISOString();

    const candidatesRes = await conv.execute(
      `SELECT id
       FROM conversations
       WHERE status != 'RESOLVED'
         AND unread_count > 0
         AND assigned_staff_id IS NOT NULL
         AND TRIM(assigned_staff_id) != ''
         AND assigned_staff_id != 'ACRIO'
         AND COALESCE(smart_category, '') != 'Internal Team'
         AND COALESCE(assigned_team_name, '') != 'Internal Team Desk'
       ORDER BY last_message_at ASC
       LIMIT 40`
    );

    if (candidatesRes.rows.length === 0) return 0;

    for (const row of candidatesRes.rows) {
      const convId = String(row.id || "");
      if (!convId) continue;

      try {
        const ctx = await loadFullConversationContextForAcrio(convId);
        if (
          !ctx ||
          ctx.status === "RESOLVED" ||
          ctx.unreadCount <= 0 ||
          !ctx.assignedStaffId ||
          ctx.assignedStaffId === "ACRIO" ||
          ctx.isInternalTeam
        ) {
          continue;
        }

        const nonNoteMsgs = ctx.transcript.filter((m) => !m.isNote);
        if (nonNoteMsgs.length === 0) continue;

        const latestNonNote = nonNoteMsgs[nonNoteMsgs.length - 1];
        if (!latestNonNote || latestNonNote.direction !== "INBOUND") {
          continue;
        }

        // Collect contiguous trailing INBOUND burst since the last outbound reply
        const trailingInbound = [];
        for (let i = nonNoteMsgs.length - 1; i >= 0; i -= 1) {
          const item = nonNoteMsgs[i];
          if (!item || item.direction !== "INBOUND") break;
          trailingInbound.unshift(item);
        }
        const firstUnansweredInbound = trailingInbound[0] || latestNonNote;
        const latestInbound = trailingInbound[trailingInbound.length - 1] || latestNonNote;

        const firstInboundMs = Date.parse(firstUnansweredInbound.createdAt || "");
        if (!Number.isFinite(firstInboundMs)) continue;

        const workingMinutes = computeWorkingMinutesBetweenIst(firstInboundMs, nowMs);
        if (workingMinutes < UNSEEN_REMINDER_THRESHOLD_WORKING_MINUTES) {
          continue;
        }

        // Idempotency: at most 1 reminder per unseen inbound burst or latest message ID
        const existingRemRes = await conv.execute({
          sql: `SELECT id FROM messages
                WHERE conversation_id = ?
                  AND message_type = 'INTERNAL_NOTE'
                  AND metadata_json LIKE '%"isUnseenReminder":true%'
                  AND (
                    metadata_json LIKE ?
                    OR created_at >= ?
                  )
                LIMIT 1`,
          args: [
            convId,
            `%"unseenReminderForMsgId":"${latestInbound.id || ""}"%`,
            firstUnansweredInbound.createdAt || nowIso,
          ],
        });
        if (existingRemRes.rows.length > 0) {
          continue;
        }

        const hasPriorOutbound = nonNoteMsgs.some((m) => m.direction === "OUTBOUND");
        if (hasPriorOutbound && isClosingAckOnlyBurst(trailingInbound)) {
          continue;
        }

        const safeClientName = formatSafeCustomerDisplayName(
          ctx.customerName,
          ctx.customerPhone
        );
        const advisorRes = await analyzeChatBeforeAcrioAction({
          mode: "UNSEEN_REMINDER_AND_FOLLOWUP",
          customerName: safeClientName,
          customerPhone: ctx.customerPhone,
          conversationStatus: ctx.status,
          assignedStaffName: ctx.assignedStaffName,
          hasPendingTask: ctx.hasPendingTask || ctx.hasRecentAutoFollowUp,
          chatMessages: ctx.transcript,
          windowExpiresAt: ctx.windowExpiresAt,
          nowIso,
          skipAi: opts?.skipAi,
        });

        if (
          advisorRes.decision === "NO_ACTION" ||
          advisorRes.decision === "SKIP_ALREADY_HANDLED"
        ) {
          if (
            advisorRes.followUp.needed &&
            !ctx.hasPendingTask &&
            !ctx.hasRecentAutoFollowUp
          ) {
            await autoScheduleFollowUpIfSafe({
              conversationId: convId,
              customerPhone: ctx.customerPhone,
              customerName: safeClientName,
              assignedStaffId: ctx.assignedStaffId,
              assignedStaffName: ctx.assignedStaffName || "Team Member",
              proposal: advisorRes.followUp,
              nowMs,
            }).catch(() => null);
          }
          continue;
        }

        const assignedName = ctx.assignedStaffName || "Team Member";
        const workingMinsRounded = Math.max(60, Math.floor(workingMinutes));
        const hoursText =
          workingMinsRounded >= 120
            ? `${Math.floor(workingMinsRounded / 60)} hours`
            : "1 hour";
        const waitSummary =
          advisorRes.staffPingSummary ||
          "Customer sent a message waiting for your reply.";

        const noteBody = `@${assignedName} Reminder: *${safeClientName}* sent a message over ${hoursText} ago (${workingMinsRounded} min during working hours) and it has not been seen yet.\n\n*What the client is waiting on:* ${waitSummary}`;

        await postAcrioTeamNoteWithMention({
          conversationId: convId,
          customerName: safeClientName,
          body: noteBody,
          metadata: {
            acrioReply: true,
            isUnseenReminder: true,
            isSystemStatusNote: true,
            unseenReminderForMsgId: latestInbound.id || "",
            forStaffId: ctx.assignedStaffId,
            forStaffName: assignedName,
            workingMinutesUnseen: workingMinsRounded,
          },
          mentionStaffId: ctx.assignedStaffId,
          mentionStaffName: assignedName,
          notificationType: "MENTION",
          notificationText: `Unseen 1h+ client message: ${waitSummary}`,
          nowIso,
          msgPrefix: "msg_unseen_rem",
        });

        if (
          advisorRes.followUp.needed &&
          !ctx.hasPendingTask &&
          !ctx.hasRecentAutoFollowUp
        ) {
          await autoScheduleFollowUpIfSafe({
            conversationId: convId,
            customerPhone: ctx.customerPhone,
            customerName: safeClientName,
            assignedStaffId: ctx.assignedStaffId,
            assignedStaffName: assignedName,
            proposal: advisorRes.followUp,
            nowMs,
          }).catch(() => null);
        }

        remindedCount += 1;
      } catch (err) {
        console.warn(
          "[unseen-message-reminders] Failed evaluating conversation:",
          convId,
          (err as Error)?.message || err
        );
      }
    }
  } finally {
    unseenCheckRunning = false;
  }

  return remindedCount;
}
