import crypto from "node:crypto";
import {
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  listActiveNonClientStaff,
  listDueUnremindedStaffTasks,
  markStaffTaskReminded,
} from "@cc/database";
import { socketHub } from "@cc/sockets";
import {
  alertStaffOutsideApp,
  createNotification,
} from "../staff-notes/notifications";

let reminderCheckRunning = false;

/**
 * Checks for PENDING tasks whose due time (IST) has arrived and sends
 * an in-chat ACRIO internal note reminder, in-app bell/push notification,
 * and email/WhatsApp alert once per due task.
 */
export async function checkAndSendDueTaskReminders(): Promise<number> {
  if (reminderCheckRunning) return 0;
  reminderCheckRunning = true;
  let remindedCount = 0;

  try {
    await ensureDatabasesBootstrapped();
    const nowIso = new Date().toISOString();
    const dueTasks = await listDueUnremindedStaffTasks(nowIso, 25);
    if (dueTasks.length === 0) return 0;

    const staffList = await listActiveNonClientStaff().catch(() => []);
    const conv = getRawLibSqlClient("conversations");

    for (const task of dueTasks) {
      try {
        await markStaffTaskReminded(task.id, nowIso);
        remindedCount++;

        let reminderMsgId = "";
        if (task.conversationId) {
          reminderMsgId = `msg_task_rem_${crypto.randomUUID().slice(0, 8)}`;
          const tagTarget = task.assignedStaffName
            ? `@${task.assignedStaffName}`
            : "Team";
          const noteBody = `${tagTarget} Task reminder: *${task.title}*${
            task.dueLabel ? ` (${task.dueLabel})` : ""
          }.${task.description ? `\n${task.description}` : ""}`;

          await conv
            .execute({
              sql: `INSERT INTO messages (
                id, conversation_id, direction, sender_type, sender_name, message_type,
                billing_category, body, metadata_json, delivery_status, created_at
              ) VALUES (?, ?, 'INTERNAL', 'ACRIO', 'ACRIO', 'INTERNAL_NOTE', 'INTERNAL', ?, ?, 'SAVED', ?)`,
              args: [
                reminderMsgId,
                task.conversationId,
                noteBody,
                JSON.stringify({
                  acrioReply: true,
                  taskReminderId: task.id,
                  forStaffId: task.assignedStaffId || "",
                  forStaffName: task.assignedStaffName || "",
                }),
                nowIso,
              ],
            })
            .catch(() => {});

          socketHub.emit("note:new", {
            conversationId: task.conversationId,
            senderName: "ACRIO",
            noteText: noteBody,
          });
        }

        if (task.assignedStaffId) {
          await createNotification({
            staffId: task.assignedStaffId,
            type: "TASK_REMINDER",
            conversationId: task.conversationId || "",
            messageId: reminderMsgId || task.id,
            fromName: "ACRIO",
            customerName: task.customerName || "Customer",
            text: `Due now: ${task.title}${
              task.dueLabel ? ` (${task.dueLabel})` : ""
            }`,
          }).catch(() => {});

          const staffMember = staffList.find(
            (s) => s.id === task.assignedStaffId
          );
          if (staffMember) {
            void alertStaffOutsideApp({
              staff: {
                id: staffMember.id,
                name: staffMember.name,
                email: staffMember.email,
              },
              type: "STAFF_TASK",
              subject: `Task due: ${task.title}`,
              headline: "Follow-up task due now",
              detail: `${task.title}${
                task.customerName
                  ? ` (${task.customerName}${
                      task.customerPhone ? `, ${task.customerPhone}` : ""
                    })`
                  : ""
              }${task.description ? `\n${task.description}` : ""}`,
              conversationId: task.conversationId || "",
            });
          }
        }

        socketHub.emit("task:updated", {
          conversationId: task.conversationId || "",
          taskId: task.id,
          assignedStaffId: task.assignedStaffId || "",
          status: "PENDING",
          reminded: true,
        });
      } catch (err) {
        console.warn(
          "[task-reminders] Failed processing due task reminder:",
          task.id,
          (err as Error)?.message || err
        );
      }
    }
  } finally {
    reminderCheckRunning = false;
  }

  return remindedCount;
}
