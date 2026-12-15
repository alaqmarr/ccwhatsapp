import crypto from "node:crypto";
import {
  analyzeChatBeforeAcrioAction,
  isWhatsAppServiceWindowOpen,
} from "@cc/connections";
import {
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  listActiveNonClientStaff,
  listDueUnremindedStaffTasks,
  markStaffTaskAutoSent,
  markStaffTaskReminded,
  markStaffTaskSendError,
  updateStaffTask,
  type StaffTaskRecord,
} from "@cc/database";
import { socketHub } from "@cc/sockets";
import {
  loadFullConversationContextForAcrio,
  postAcrioTeamNoteWithMention,
} from "./acrio-chat-context";
import {
  closeActiveAssignmentOnResolve,
  logConversationAssignment,
} from "./assignment-tracking";
import {
  alertStaffOutsideApp,
  createNotification,
} from "@cc/workers/staff-notes/notifications";
import {
  dispatchStaffCustomerReply,
  syncScheduledTaskNoteState,
} from "@cc/workers/staff-notes/pending-actions";

let reminderCheckRunning = false;

export async function executeScheduledStaffTask(
  task: StaffTaskRecord,
  opts?: {
    actorStaffId?: string;
    actorStaffName?: string;
    isManualTrigger?: boolean;
    skipAi?: boolean;
  }
): Promise<{
  ok: boolean;
  executed: boolean;
  messageId?: string;
  summary?: string;
  error?: string;
  windowClosed?: boolean;
}> {
  const conv = getRawLibSqlClient("conversations");
  const nowIso = new Date().toISOString();
  const actorName =
    opts?.actorStaffName ||
    task.assignedStaffName ||
    task.createdByName ||
    "ACRIO";
  const actorId =
    opts?.actorStaffId || task.assignedStaffId || task.createdById || "ACRIO";
  const usePlainActor = Boolean(
    opts?.actorStaffName ||
      (task.assignedStaffName && task.assignedStaffName !== "ACRIO")
  );

  // Branch A: Scheduled CRM workflow action (assign, resolve, return to ACRIO, priority)
  if (task.scheduledAction && task.conversationId) {
    const act = task.scheduledAction;
    const convRes = await conv
      .execute({
        sql: `SELECT status, priority, customer_name, customer_phone, assigned_staff_id, assigned_staff_name, assigned_team_name
              FROM conversations WHERE id = ? LIMIT 1`,
        args: [task.conversationId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const cRow = convRes.rows[0];
    let actionSummary = act.label || task.title;
    const curStatus = cRow?.status ? String(cRow.status) : "OPEN";
    const curStaffId = cRow?.assigned_staff_id ? String(cRow.assigned_staff_id) : "";
    const curPriority = cRow?.priority ? String(cRow.priority) : "NORMAL";

    if (act.type === "ASSIGN_STAFF" && act.staffId) {
      const targetName = act.staffName || "Staff";
      if (curStaffId === act.staffId && curStatus !== "RESOLVED") {
        actionSummary = `Chat was already assigned to *${targetName}* (no change needed)`;
      } else {
        await conv.execute({
          sql: `UPDATE conversations
                SET status = 'ASSIGNED',
                    assigned_staff_id = ?,
                    assigned_staff_name = ?,
                    assigned_team_id = COALESCE(assigned_team_id, 'team_sales'),
                    assigned_team_name = CASE
                      WHEN assigned_team_name IS NULL OR assigned_team_name = 'System (ACRIO)' THEN 'Sales Team'
                      ELSE assigned_team_name
                    END
                WHERE id = ?`,
          args: [act.staffId, targetName, task.conversationId],
        });
        await logConversationAssignment({
          conversationId: task.conversationId,
          customerPhone: String(cRow?.customer_phone || task.customerPhone || ""),
          customerName: String(cRow?.customer_name || task.customerName || ""),
          fromStaffId: cRow?.assigned_staff_id ? String(cRow.assigned_staff_id) : null,
          fromStaffName: cRow?.assigned_staff_name ? String(cRow.assigned_staff_name) : null,
          fromTeamName: cRow?.assigned_team_name ? String(cRow.assigned_team_name) : null,
          toStaffId: act.staffId,
          toStaffName: targetName,
          toTeamId: "team_sales",
          toTeamName: "Sales Team",
          escalationLevel: "P0",
          assignmentSource: "MANUAL_ASSIGN",
          assignedByName: actorName,
          reason: `Scheduled task: ${task.title}`,
          assignedAt: nowIso,
        }).catch(() => {});
        socketHub.emit("conversation:assigned", {
          conversationId: task.conversationId,
          staffName: targetName,
        });
        actionSummary = `Assigned chat to *${targetName}*`;
      }
    } else if (act.type === "RESOLVE_CHAT") {
      if (curStatus === "RESOLVED") {
        actionSummary = "Chat was already marked as Done (no change needed)";
      } else {
        const resSummary = act.summary || task.title || "Resolved per scheduled task.";
        await conv.execute({
          sql: `UPDATE conversations
                SET status = 'RESOLVED',
                    waiting_since = NULL,
                    escalation_level = 'P0',
                    resolution_summary = ?,
                    resolved_by_id = ?,
                    resolved_by_name = ?,
                    resolved_at = ?
                WHERE id = ?`,
          args: [resSummary, actorId, actorName, nowIso, task.conversationId],
        });
        await closeActiveAssignmentOnResolve(task.conversationId, nowIso).catch(
          () => {}
        );
        socketHub.emit("conversation:resolved", { conversationId: task.conversationId });
        actionSummary = "Marked chat as Done";
      }
    } else if (act.type === "RETURN_TO_ACRIO") {
      if (curStaffId === "ACRIO" && curStatus === "OPEN") {
        actionSummary = "Chat was already with ACRIO (no change needed)";
      } else {
        await conv.execute({
          sql: `UPDATE conversations
                SET status = 'OPEN',
                    assigned_staff_id = 'ACRIO',
                    assigned_staff_name = 'ACRIO',
                    assigned_team_id = NULL,
                    assigned_team_name = 'System (ACRIO)',
                    escalation_level = 'P0',
                    waiting_since = NULL
                WHERE id = ?`,
          args: [task.conversationId],
        });
        await logConversationAssignment({
          conversationId: task.conversationId,
          customerPhone: String(cRow?.customer_phone || task.customerPhone || ""),
          customerName: String(cRow?.customer_name || task.customerName || ""),
          fromStaffId: curStaffId || null,
          fromStaffName: cRow?.assigned_staff_name ? String(cRow.assigned_staff_name) : null,
          fromTeamName: cRow?.assigned_team_name ? String(cRow.assigned_team_name) : null,
          toStaffId: "ACRIO",
          toStaffName: "ACRIO",
          toTeamId: null,
          toTeamName: "System (ACRIO)",
          escalationLevel: "P0",
          assignmentSource: "RETURN_TO_SYSTEM",
          assignedByName: actorName,
          reason: `Scheduled task: ${task.title}`,
          assignedAt: nowIso,
        }).catch(() => {});
        socketHub.emit("conversation:assigned", {
          conversationId: task.conversationId,
          staffName: "ACRIO",
        });
        actionSummary = "Returned chat to ACRIO";
      }
    } else if (act.type === "SET_PRIORITY" && act.priority) {
      if (curPriority === act.priority) {
        actionSummary = `Priority was already *${act.priority}* (no change needed)`;
      } else {
        await conv.execute({
          sql: `UPDATE conversations SET priority = ? WHERE id = ?`,
          args: [act.priority, task.conversationId],
        });
        socketHub.emit("conversation:updated", { conversationId: task.conversationId });
        actionSummary = `Set chat priority to *${act.priority}*`;
      }
    }

    await updateStaffTask(task.id, {
      status: "DONE",
      completedByName: actorName,
    });
    await syncScheduledTaskNoteState({
      conversationId: task.conversationId,
      taskId: task.id,
      status: "DONE",
      sentAt: nowIso,
      completedByName: actorName,
    }).catch(() => {});

    const confId = `msg_sched_act_${crypto.randomUUID().slice(0, 8)}`;
    const confBody = `${
      task.assignedStaffName ? `@${task.assignedStaffName} ` : ""
    }Scheduled task completed for *${task.customerName || "client"}*: ${actionSummary}.`;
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
          }),
          nowIso,
        ],
      })
      .catch(() => {});

    socketHub.emit("note:new", {
      conversationId: task.conversationId,
      senderName: "ACRIO",
      noteText: confBody,
    });
    if (task.assignedStaffId && !opts?.isManualTrigger) {
      await createNotification({
        staffId: task.assignedStaffId,
        type: "TASK_REMINDER",
        conversationId: task.conversationId,
        messageId: confId,
        fromName: "ACRIO",
        customerName: task.customerName || "Customer",
        text: `Scheduled task completed: ${task.title}`,
      }).catch(() => {});
    }
    socketHub.emit("task:updated", {
      conversationId: task.conversationId,
      taskId: task.id,
      assignedStaffId: task.assignedStaffId || "",
      status: "DONE",
      sent: true,
    });

    return { ok: true, executed: true, summary: actionSummary };
  }

  // Branch B: Scheduled client WhatsApp send (text, PDF, catalogue, image, video, or audio)
  const hasMessageOrMedia = Boolean(
    task.scheduledMessageText.trim() || task.scheduledAttachment?.url
  );
  if (
    (task.autoSendToClient || opts?.isManualTrigger) &&
    hasMessageOrMedia &&
    task.conversationId &&
    task.customerPhone
  ) {
    // Pre-send chat review: before ACRIO sends an automatic scheduled message, read recent chat
    // to catch new unanswered client queries or cases already handled by staff.
    if (!opts?.isManualTrigger) {
      const chatCtx = await loadFullConversationContextForAcrio(task.conversationId).catch(
        () => null
      );
      if (chatCtx) {
        const review = await analyzeChatBeforeAcrioAction({
          mode: "PRE_SEND_REVIEW",
          customerName: chatCtx.customerName || task.customerName,
          customerPhone: task.customerPhone,
          conversationStatus: chatCtx.status,
          assignedStaffName: chatCtx.assignedStaffName || task.assignedStaffName,
          hasPendingTask: true,
          chatMessages: chatCtx.transcript,
          plannedMessageText:
            task.scheduledMessageText.trim() ||
            task.scheduledAttachment?.title ||
            "(scheduled attachment)",
          taskCreatedAt: task.createdAt,
          skipAi: opts?.skipAi,
        }).catch(() => null);

        if (
          review &&
          (review.decision === "PING_ASSIGNED_STAFF" ||
            review.decision === "SKIP_ALREADY_HANDLED")
        ) {
          await updateStaffTask(task.id, {
            status: "DONE",
            completedByName: "ACRIO",
          });
          await syncScheduledTaskNoteState({
            conversationId: task.conversationId,
            taskId: task.id,
            status: "DONE",
            completedByName: "ACRIO",
          }).catch(() => {});

          const liveHumanId =
            chatCtx.assignedStaffId && chatCtx.assignedStaffId !== "ACRIO"
              ? chatCtx.assignedStaffId
              : task.assignedStaffId && task.assignedStaffId !== "ACRIO"
              ? task.assignedStaffId
              : null;
          const liveHumanName = liveHumanId
            ? chatCtx.assignedStaffName || task.assignedStaffName || "Team Member"
            : "";

          if (review.decision === "PING_ASSIGNED_STAFF") {
            const tagPrefix = liveHumanName ? `@${liveHumanName} ` : "";
            const queryDetail =
              review.staffPingSummary ||
              "Customer sent a newer message that needs a direct reply.";
            const pauseNote = `${tagPrefix}Paused scheduled follow-up (*${task.title}*) after reading recent chat because *${
              chatCtx.customerName || task.customerName || "client"
            }* sent a new message.\n\n*Client query:* ${queryDetail}`;

            await postAcrioTeamNoteWithMention({
              conversationId: task.conversationId,
              customerName: chatCtx.customerName || task.customerName || "Customer",
              body: pauseNote,
              metadata: {
                acrioReply: true,
                scheduledTaskPausedId: task.id,
                isPreSendReviewPing: true,
                isSystemStatusNote: true,
              },
              mentionStaffId: liveHumanId,
              mentionStaffName: liveHumanName,
              notificationType: "MENTION",
              notificationText: `New client query before scheduled follow-up: ${queryDetail}`,
              nowIso,
              msgPrefix: "msg_sched_ping",
            });

            socketHub.emit("task:updated", {
              conversationId: task.conversationId,
              taskId: task.id,
              assignedStaffId: liveHumanId || "",
              status: "DONE",
              sent: false,
            });
            return {
              ok: true,
              executed: true,
              summary: "Paused stale scheduled message and pinged assigned staff",
            };
          }

          const skipReason =
            review.skipReason ||
            "Chat was already handled, so scheduled follow-up was skipped.";
          const tagPrefix = liveHumanName ? `@${liveHumanName} ` : "";
          const skipNote = `${tagPrefix}Skipped scheduled follow-up (*${task.title}*) after reading recent chat: ${skipReason}`;

          await postAcrioTeamNoteWithMention({
            conversationId: task.conversationId,
            customerName: chatCtx.customerName || task.customerName || "Customer",
            body: skipNote,
            metadata: {
              acrioReply: true,
              scheduledTaskSkippedId: task.id,
              isSystemStatusNote: true,
            },
            mentionStaffId: liveHumanId,
            mentionStaffName: liveHumanName,
            notificationType: "TASK_REMINDER",
            notificationText: `Skipped scheduled follow-up: ${skipReason}`,
            nowIso,
            msgPrefix: "msg_sched_skip",
          });

          socketHub.emit("task:updated", {
            conversationId: task.conversationId,
            taskId: task.id,
            assignedStaffId: liveHumanId || "",
            status: "DONE",
            sent: false,
          });
          return {
            ok: true,
            executed: true,
            summary: skipReason,
          };
        }
      }
    }

    const convRow = await conv
      .execute({
        sql: `SELECT window_expires_at FROM conversations WHERE id = ? LIMIT 1`,
        args: [task.conversationId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const winExp = convRow.rows[0]?.window_expires_at
      ? String(convRow.rows[0].window_expires_at)
      : "";
    const winOpen = Boolean(winExp) && isWhatsAppServiceWindowOpen(winExp);

    if (!winOpen) {
      const winErrText =
        "24-hour WhatsApp chat window closed. Send an approved template to reopen this chat.";
      await markStaffTaskSendError(task.id, winErrText);
      await syncScheduledTaskNoteState({
        conversationId: task.conversationId,
        taskId: task.id,
        status: "PENDING",
        lastSendError: winErrText,
      }).catch(() => {});
      return {
        ok: false,
        executed: false,
        windowClosed: true,
        error: winErrText,
      };
    }

    const att = task.scheduledAttachment;
    const effectiveText =
      task.scheduledMessageText.trim() ||
      (att
        ? `Please find attached *${att.title || att.fileName || "document"}* for your reference. Let us know if you need anything else.`
        : "");

    const sendRes = await dispatchStaffCustomerReply({
      conversationId: task.conversationId,
      customerPhone: task.customerPhone,
      actorStaffId: actorId,
      actorStaffName: actorName,
      messageText: effectiveText,
      attachment: att
        ? {
            mediaId: att.mediaId,
            waMediaId: att.waMediaId,
            mediaType: att.mediaType,
            url: att.url,
            fileName: att.fileName,
            mimeType: att.mimeType,
          }
        : undefined,
      actionTagId: opts?.isManualTrigger
        ? "acrio_scheduled_task_manual"
        : "acrio_scheduled_task_auto",
      usePlainStaffSenderName: usePlainActor,
      deferRealtimeEmit: true,
    });

    if (sendRes.ok) {
      await markStaffTaskAutoSent(task.id, {
        sentAt: nowIso,
        sentMessageId: sendRes.messageId,
        completedByName: actorName,
      });
      await syncScheduledTaskNoteState({
        conversationId: task.conversationId,
        taskId: task.id,
        status: "DONE",
        sentAt: nowIso,
        sentMessageId: sendRes.messageId,
        completedByName: actorName,
      }).catch(() => {});

      const confId = `msg_sched_ok_${crypto.randomUUID().slice(0, 8)}`;
      const sentSubject = att
        ? `*${att.title || att.fileName || "file"}*`
        : "Scheduled message";
      const confBody = `${
        task.assignedStaffName && !opts?.isManualTrigger
          ? `@${task.assignedStaffName} `
          : ""
      }${sentSubject} sent to *${task.customerName || "client"}*.`;

      if (!opts?.isManualTrigger) {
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
            text: `Scheduled send completed: ${task.title}`,
          }).catch(() => {});
        }
      }

      socketHub.emit("message:new", {
        conversationId: task.conversationId,
        messageId: sendRes.messageId,
        senderName: usePlainActor ? actorName : `${actorName} via ACRIO`,
        text: effectiveText,
      });
      socketHub.emit("task:updated", {
        conversationId: task.conversationId,
        taskId: task.id,
        assignedStaffId: task.assignedStaffId || "",
        status: "DONE",
        sent: true,
      });

      return { ok: true, executed: true, messageId: sendRes.messageId };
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
      senderName: usePlainActor ? actorName : `${actorName} via ACRIO`,
      text: effectiveText,
    });
    return {
      ok: false,
      executed: false,
      messageId: sendRes.messageId,
      error: sendErrText,
    };
  }

  return { ok: true, executed: false };
}

/**
 * Checks for PENDING tasks whose due time (IST) has arrived:
 * - Automatically executes scheduled client messages, PDFs/catalogues/media, and CRM actions.
 * - Falls back to staff reminder notifications for manual human tasks or when auto-send fails.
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
        const claimed = await markStaffTaskReminded(task.id, nowIso);
        if (!claimed) continue;
        processedCount++;

        const execRes = await executeScheduledStaffTask(task);
        if (execRes.ok && execRes.executed) {
          continue;
        }

        // Standard staff task reminder note & alerts (also fires if auto-send window was closed/failed)
        let reminderMsgId = "";
        if (task.conversationId) {
          reminderMsgId = `msg_task_rem_${crypto.randomUUID().slice(0, 8)}`;
          const tagTarget = task.assignedStaffName
            ? `@${task.assignedStaffName}`
            : "Team";
          const noteBody =
            task.autoSendToClient &&
            (task.scheduledMessageText.trim() || task.scheduledAttachment?.url)
              ? `${tagTarget} Scheduled item is due now (*${task.title}*) but could not auto-send because the 24-hour freeform window closed or delivery is paused. Use an approved Utility template (such as \`cc_enquiry_followup_update\`) to reopen the conversation.${
                  task.scheduledMessageText.trim()
                    ? `\n\nDraft ready:\n\n${task.scheduledMessageText}`
                    : ""
                }`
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
