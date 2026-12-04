import crypto from "node:crypto";
import {
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  listActiveNonClientStaff,
  listDueUnremindedStaffTasks,
  markStaffTaskAutoSent,
  markStaffTaskReminded,
  markStaffTaskSendError,
} from "@cc/database";
import { socketHub } from "@cc/sockets";
import {
  alertStaffOutsideApp,
  createNotification,
} from "../staff-notes/notifications";
import {
  dispatchStaffCustomerReply,
  syncScheduledTaskNoteState,
} from "../staff-notes/pending-actions";

let reminderCheckRunning = false;

/**
 * Checks for PENDING tasks whose due time (IST) has arrived:
 * - If autoSendToClient + scheduledMessageText are set and the 24h WhatsApp window is open,
 *   delivers the scheduled message automatically and marks the task DONE.
 * - Otherwise posts a staff reminder note, bell/push alert, and email notification once.
 */
export async function checkAndSendDueTaskReminders(): Promise<number> {
  if (reminderCheckRunning) return 0;
  reminderCheckRunning = true;
  let processedCount = 0;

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
        processedCount++;

        // Scheduled client auto-send flow
        if (
          task.autoSendToClient &&
          task.scheduledMessageText.trim() &&
          task.conversationId &&
          task.customerPhone
        ) {
          const convRow = await conv
            .execute({
              sql: `SELECT window_expires_at FROM conversations WHERE id = ? LIMIT 1`,
              args: [task.conversationId],
            })
            .catch(() => ({ rows: [] as Record<string, unknown>[] }));
          const winExp = convRow.rows[0]?.window_expires_at
            ? String(convRow.rows[0].window_expires_at)
            : "";
          const winOpen = !winExp || Date.parse(winExp) > Date.now();

          if (winOpen) {
            const autoActorName =
              task.assignedStaffName || task.createdByName || "ACRIO";
            const usePlainActor = Boolean(
              task.assignedStaffName && task.assignedStaffName !== "ACRIO"
            );
            const sendRes = await dispatchStaffCustomerReply({
              conversationId: task.conversationId,
              customerPhone: task.customerPhone,
              actorStaffId:
                task.assignedStaffId || task.createdById || "ACRIO",
              actorStaffName: autoActorName,
              messageText: task.scheduledMessageText,
              actionTagId: "acrio_scheduled_followup",
              usePlainStaffSenderName: usePlainActor,
              deferRealtimeEmit: true,
            });

            if (sendRes.ok) {
              const autoSentByName = autoActorName;
              await markStaffTaskAutoSent(task.id, {
                sentAt: nowIso,
                sentMessageId: sendRes.messageId,
                completedByName: autoSentByName,
              });
              await syncScheduledTaskNoteState({
                conversationId: task.conversationId,
                taskId: task.id,
                status: "DONE",
                sentAt: nowIso,
                sentMessageId: sendRes.messageId,
                completedByName: autoSentByName,
              }).catch(() => {});

              const confId = `msg_sched_ok_${crypto.randomUUID().slice(0, 8)}`;
              const confBody = `${
                task.assignedStaffName ? `@${task.assignedStaffName} ` : ""
              }Scheduled follow-up sent to *${
                task.customerName || "client"
              }*.`;

              await conv
                .execute({
                  sql: `INSERT INTO messages (
                    id, conversation_id, direction, sender_type, sender_name, message_type,
                    billing_category, body, metadata_json, delivery_status, created_at
                  ) VALUES (?, ?, 'INTERNAL', 'ACRIO', 'ACRIO', 'INTERNAL_NOTE', 'INTERNAL', ?, ?, 'SAVED', ?)`,
                  args: [
                    confId,
                    task.conversationId,
                    confBody,
                    JSON.stringify({
                      acrioReply: true,
                      scheduledTaskSentId: task.id,
                      sentMessageId: sendRes.messageId,
                    }),
                    nowIso,
                  ],
                })
                .catch(() => {});

              socketHub.emit("message:new", {
                conversationId: task.conversationId,
                messageId: sendRes.messageId,
                senderName: usePlainActor
                  ? autoActorName
                  : `${autoActorName} via ACRIO`,
                text: task.scheduledMessageText,
              });
              socketHub.emit("note:new", {
                conversationId: task.conversationId,
                senderName: "ACRIO",
                noteText: confBody,
              });
              if (task.assignedStaffId) {
                await createNotification({
                  staffId: task.assignedStaffId,
                  type: "TASK_REMINDER",
                  conversationId: task.conversationId,
                  messageId: confId,
                  fromName: "ACRIO",
                  customerName: task.customerName || "Customer",
                  text: `Scheduled message sent: ${task.title}`,
                }).catch(() => {});
              }
              socketHub.emit("task:updated", {
                conversationId: task.conversationId,
                taskId: task.id,
                assignedStaffId: task.assignedStaffId || "",
                status: "DONE",
                sent: true,
              });
              continue;
            }

            const sendErrText =
              sendRes.error || "Could not deliver scheduled WhatsApp message.";
            await markStaffTaskSendError(task.id, sendErrText);
            await syncScheduledTaskNoteState({
              conversationId: task.conversationId,
              taskId: task.id,
              status: "PENDING",
              lastSendError: sendErrText,
            }).catch(() => {});
            socketHub.emit("message:new", {
              conversationId: task.conversationId,
              messageId: sendRes.messageId,
              senderName: usePlainActor
                ? autoActorName
                : `${autoActorName} via ACRIO`,
              text: task.scheduledMessageText,
            });
          } else {
            const winErrText =
              "24-hour WhatsApp chat window closed. Send an approved template to reopen this chat.";
            await markStaffTaskSendError(task.id, winErrText);
            await syncScheduledTaskNoteState({
              conversationId: task.conversationId,
              taskId: task.id,
              status: "PENDING",
              lastSendError: winErrText,
            }).catch(() => {});
          }
        }

        // Standard staff task reminder note & alerts (also fires if auto-send window was closed/failed)
        let reminderMsgId = "";
        if (task.conversationId) {
          reminderMsgId = `msg_task_rem_${crypto.randomUUID().slice(0, 8)}`;
          const tagTarget = task.assignedStaffName
            ? `@${task.assignedStaffName}`
            : "Team";
          const noteBody =
            task.autoSendToClient && task.scheduledMessageText.trim()
              ? `${tagTarget} Scheduled follow-up is due now (*${task.title}*) but could not auto-send (24-hour window closed or delivery paused). Draft ready:\n\n${task.scheduledMessageText}`
              : `${tagTarget} Task reminder: *${task.title}*${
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

  return processedCount;
}
