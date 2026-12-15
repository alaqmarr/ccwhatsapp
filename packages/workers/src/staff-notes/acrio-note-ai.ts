import crypto from "node:crypto";
import {
  addConversationCollaborators,
  createStaffTask,
  ensureDatabasesBootstrapped,
  findMatchingEcosystemDocuments,
  getRawLibSqlClient,
  listActiveNonClientStaff,
  resolveRequestedOrPreferredStaffForInbound,
  resolveStaffMemberByQuery,
  resolveTaskDueAtIst,
  upsertSyncedContact,
  type StaffTaskScheduledAction,
  type StaffTaskScheduledAttachment,
} from "@cc/database";
import {
  formatWhatsAppOutboundText,
  runAcrioStaffQuestion,
  sendStaffAssignmentEmailNotification,
} from "@cc/connections";
import { claimPendingJobs, completeJob, failJob } from "@cc/queue";
import { socketHub } from "@cc/sockets";
import {
  closeActiveAssignmentOnResolve,
  logConversationAssignment,
} from "@cc/workers/core/assignment-tracking";
import { smartAssignConversation } from "@cc/workers/core/routing-and-escalation";
import { assignLeadFromOwner } from "@cc/workers/owner-desk/lead-assign";
import { createNotification } from "./notifications";
import {
  dispatchStaffCustomerReply,
  executeAcrioPendingNoteAction,
} from "./pending-actions";
import {
  STAFF_NOTE_QUEUE,
  type MissingCompanyDocPrompt,
  type NoteAttachmentPayload,
  type PendingAcrioNoteAction,
  type ScheduledTaskNoteMetadata,
} from "./types";

async function ensureCallbackRequestsTableInline(): Promise<void> {
  const conv = getRawLibSqlClient("conversations");
  await conv.execute(`CREATE TABLE IF NOT EXISTS callback_requests (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_name TEXT NOT NULL DEFAULT '',
    preferred_slot TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'PENDING',
    assigned_staff_id TEXT,
    assigned_staff_name TEXT,
    handled_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  await conv
    .execute(`ALTER TABLE callback_requests ADD COLUMN assigned_staff_id TEXT`)
    .catch(() => {});
  await conv
    .execute(`ALTER TABLE callback_requests ADD COLUMN assigned_staff_name TEXT`)
    .catch(() => {});
}

async function answerAcrioNote(params: {
  conversationId: string;
  noteId: string;
  question: string;
  author: { id: string; name: string };
  customerName: string;
  customerPhone: string;
  noteAttachment?: NoteAttachmentPayload | null;
}): Promise<void> {
  const conv = getRawLibSqlClient("conversations");

  // Already answered (for example the job was retried after a restart)? Then do nothing.
  const already = await conv.execute({
    sql: `SELECT id FROM messages WHERE conversation_id = ? AND sender_name = 'ACRIO'
          AND message_type = 'INTERNAL_NOTE' AND metadata_json LIKE ? LIMIT 1`,
    args: [params.conversationId, `%"inReplyToNoteId":"${params.noteId}"%`],
  });
  if (already.rows[0]) return;

  // Check whether teammate is confirming, choosing option #N, or cancelling a pending ACRIO customer action via text reply
  const trimmedCmd = String(params.question || "").trim();
  const isTextConfirm =
    /^(yes|yep|yeah|confirm|confirmed|approve|approved|go ahead|ok|okay|proceed|send|send it|share|share it|do it)\b(?:\s*(?:#|option\s*)?(\d+))?[.!]?$/i.exec(
      trimmedCmd
    );
  const numberOnlyPick = /^(?:#|option\s*)?(\d+)$/i.exec(trimmedCmd);
  const isTextCancel =
    /^(cancel|no|nope|stop|dont send|don't send|abort)\b[.!]?$/i.test(trimmedCmd);
  if (isTextConfirm || numberOnlyPick || isTextCancel) {
    const pendingNotes = await conv.execute({
      sql: `SELECT id, metadata_json FROM messages
            WHERE conversation_id = ? AND sender_name = 'ACRIO' AND message_type = 'INTERNAL_NOTE'
            ORDER BY created_at DESC LIMIT 12`,
      args: [params.conversationId],
    });
    for (const r of pendingNotes.rows) {
      let parsedMeta: Record<string, unknown> = {};
      try {
        parsedMeta = JSON.parse(String(r.metadata_json || "{}"));
      } catch {
        parsedMeta = {};
      }
      const p = parsedMeta.pendingAction as PendingAcrioNoteAction | undefined;
      if (
        p &&
        (p.status === "PENDING_CONFIRMATION" || p.status === "FAILED")
      ) {
        const idxRaw = isTextConfirm?.[2] || numberOnlyPick?.[1];
        const chosenIdx = idxRaw ? Number(idxRaw) - 1 : -1;
        const selectedOptionId =
          chosenIdx >= 0 && Array.isArray(p.candidateOptions) && p.candidateOptions[chosenIdx]
            ? p.candidateOptions[chosenIdx].id
            : undefined;
        await executeAcrioPendingNoteAction({
          conversationId: params.conversationId,
          noteMessageId: String(r.id),
          actorStaffId: params.author.id,
          actorStaffName: params.author.name,
          decision: isTextCancel ? "CANCEL" : "CONFIRM",
          selectedOptionId,
          inReplyToNoteId: params.noteId,
        });
        return;
      }
    }
  }

  const [msgRes, convRes, availableStaff] = await Promise.all([
    conv.execute({
      sql: `SELECT direction, sender_name, message_type, body FROM messages
            WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 30`,
      args: [params.conversationId],
    }),
    conv.execute({
      sql: `SELECT status, assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name, escalation_level, collaborators_json, priority, smart_category, customer_id
            FROM conversations WHERE id = ? LIMIT 1`,
      args: [params.conversationId],
    }),
    listActiveNonClientStaff().catch(() => []),
  ]);

  const cRow = convRes.rows[0] as Record<string, unknown> | undefined;
  let parsedCollaborators: { staffId: string; staffName: string }[] = [];
  try {
    const rawCollab = JSON.parse(String(cRow?.collaborators_json || "[]"));
    if (Array.isArray(rawCollab)) {
      parsedCollaborators = rawCollab
        .filter((c) => c && typeof c === "object" && c.staffId)
        .map((c) => ({
          staffId: String(c.staffId),
          staffName: String(c.staffName || c.staffId),
        }));
    }
  } catch {
    parsedCollaborators = [];
  }

  const liveState = {
    status: cRow?.status ? String(cRow.status) : "OPEN",
    assignedStaffId: cRow?.assigned_staff_id ? String(cRow.assigned_staff_id) : "ACRIO",
    assignedStaffName: cRow?.assigned_staff_name ? String(cRow.assigned_staff_name) : "ACRIO",
    assignedTeamId: cRow?.assigned_team_id ? String(cRow.assigned_team_id) : null,
    assignedTeamName: cRow?.assigned_team_name ? String(cRow.assigned_team_name) : "System (ACRIO)",
    priority: cRow?.priority ? String(cRow.priority) : "NORMAL",
    smartCategory: cRow?.smart_category ? String(cRow.smart_category) : "General Enquiry",
    collaboratorIds: new Set(parsedCollaborators.map((c) => c.staffId)),
  };

  const chatMessages = [...msgRes.rows].reverse().map((m) => ({
    direction: String(m.direction),
    senderName: String(m.sender_name || ""),
    body: String(m.body || ""),
    isNote: String(m.message_type) === "INTERNAL_NOTE",
  }));

  const result = await runAcrioStaffQuestion({
    question: params.question,
    staffName: params.author.name,
    customerName: params.customerName,
    customerPhone: params.customerPhone,
    chatMessages,
    availableStaff: availableStaff.map((s) => ({
      id: s.id,
      name: s.name,
      role: s.role,
      department: s.department,
    })),
    currentOwnerId: liveState.assignedStaffId,
    currentOwnerName: liveState.assignedStaffName,
    currentCollaboratorNames: parsedCollaborators.map((c) => c.staffName),
    conversationStatus: liveState.status,
    currentPriority: liveState.priority,
    currentCategory: liveState.smartCategory,
    noteAttachment: params.noteAttachment || null,
  });

  const executedSummaries: string[] = [];
  const guardNotices: string[] = [];
  const nowActionIso = new Date().toISOString();
  let pendingAction: PendingAcrioNoteAction | null = null;
  let missingCompanyDoc: MissingCompanyDocPrompt | null = null;
  const createdScheduledTasks: ScheduledTaskNoteMetadata[] = [];

  for (const act of result.actions || []) {
    try {
      if (act.type === "assign_staff" && act.staffQuery) {
        const isInternalDeskThread =
          liveState.smartCategory === "Internal Team" ||
          liveState.assignedTeamName === "Internal Team Desk";
        if (/^(acrio|system|ai)$/i.test(act.staffQuery.trim())) {
          if (liveState.assignedStaffId === "ACRIO" && liveState.status === "OPEN") {
            guardNotices.push("This chat is already handled by System (ACRIO). No change was needed.");
          } else {
            await conv.execute({
              sql: `UPDATE conversations SET status = 'OPEN', assigned_staff_id = 'ACRIO', assigned_staff_name = 'ACRIO', assigned_team_id = NULL, assigned_team_name = 'System (ACRIO)', escalation_level = 'P0', waiting_since = NULL WHERE id = ?`,
              args: [params.conversationId],
            });
            await logConversationAssignment({
              conversationId: params.conversationId,
              customerPhone: params.customerPhone,
              customerName: params.customerName,
              fromStaffId: liveState.assignedStaffId || null,
              fromStaffName: liveState.assignedStaffName || null,
              fromTeamName: liveState.assignedTeamName || null,
              toStaffId: "ACRIO",
              toStaffName: "ACRIO",
              toTeamId: null,
              toTeamName: "System (ACRIO)",
              escalationLevel: "P0",
              assignmentSource: "RETURN_TO_SYSTEM",
              assignedByName: params.author.name,
              reason: `Returned to ACRIO via @ACRIO note by ${params.author.name}`,
              assignedAt: nowActionIso,
            }).catch(() => {});
            liveState.status = "OPEN";
            liveState.assignedStaffId = "ACRIO";
            liveState.assignedStaffName = "ACRIO";
            liveState.assignedTeamId = null;
            liveState.assignedTeamName = "System (ACRIO)";
            executedSummaries.push("Assigned chat back to System (ACRIO)");
            socketHub.emit("conversation:assigned", { conversationId: params.conversationId, staffName: "ACRIO" });
          }
        } else {
          let target =
            /^AUTO_PREFERRED$/i.test(act.staffQuery.trim())
              ? null
              : resolveStaffMemberByQuery(act.staffQuery, availableStaff);
          let assignReasonSuffix = "";
          if (!target && /^AUTO_PREFERRED$/i.test(act.staffQuery.trim()) && params.customerPhone) {
            const prefMatch = await resolveRequestedOrPreferredStaffForInbound({
              customerPhone: params.customerPhone,
              inboundText: params.question,
              conversationId: params.conversationId,
              allowAnyActivePreferred: true,
            }).catch(() => null);
            if (prefMatch) {
              target =
                availableStaff.find((s) => s.id === prefMatch.staffId) || {
                  id: prefMatch.staffId,
                  name: prefMatch.staffName,
                  email: "",
                  role: "STAFF",
                  department: "Sales Team",
                  assignmentsEnabled: true,
                };
              assignReasonSuffix = ` (${prefMatch.reason})`;
            }
          }
          if (target && isInternalDeskThread) {
            const hubBase =
              process.env.NEXT_PUBLIC_APP_URL || "https://chat.ccapl.cc";
            const fwd = await assignLeadFromOwner(
              {
                found: true,
                targetQuery: target.name,
                generic: false,
                verb: "assign",
                leadText: "",
              },
              {
                conversationId: params.conversationId,
                ownerPhone: params.customerPhone,
                ownerName: params.author.name,
                text: params.question,
                hubBase,
                logAssignment: logConversationAssignment,
                targetStaffIdOverride: target.id,
                isStaffForwarder: true,
              }
            );
            executedSummaries.push(
              fwd.assignedStaffName
                ? `Forwarded lead from ${params.author.name} to ${fwd.assignedStaffName}`
                : fwd.reply
            );
          } else if (target) {
            if (liveState.assignedStaffId === target.id && liveState.status !== "RESOLVED") {
              guardNotices.push(`This chat is already assigned to *${target.name}*. No change was needed.`);
            } else {
              const targetTeamId = liveState.assignedTeamId || "team_sales";
              const targetTeamName =
                liveState.assignedTeamName &&
                !liveState.assignedTeamName.startsWith("System (ACRIO)") &&
                liveState.assignedTeamName !== "ACRIO Assistant" &&
                liveState.assignedTeamName !== "Internal Team Desk"
                  ? liveState.assignedTeamName
                  : "Sales Team";
              const tailMsgRes = await conv
                .execute({
                  sql: `SELECT direction FROM messages
                        WHERE conversation_id = ? AND direction IN ('INBOUND', 'OUTBOUND')
                        ORDER BY created_at DESC LIMIT 1`,
                  args: [params.conversationId],
                })
                .catch(() => ({ rows: [] as Record<string, unknown>[] }));
              const isAwaitingReply = Boolean(
                tailMsgRes.rows[0] && String(tailMsgRes.rows[0].direction) === "INBOUND"
              );
              await conv.execute({
                sql: `UPDATE conversations
                      SET status = 'ASSIGNED',
                          assigned_staff_id = ?,
                          assigned_staff_name = ?,
                          assigned_team_id = COALESCE(assigned_team_id, 'team_sales'),
                          assigned_team_name = COALESCE(NULLIF(assigned_team_name, 'System (ACRIO)'), 'Sales Team'),
                          escalation_level = 'P0',
                          waiting_since = CASE WHEN ? = 1 THEN COALESCE(waiting_since, ?) ELSE NULL END
                      WHERE id = ?`,
                args: [
                  target.id,
                  target.name,
                  isAwaitingReply ? 1 : 0,
                  nowActionIso,
                  params.conversationId,
                ],
              });
              await logConversationAssignment({
                conversationId: params.conversationId,
                customerPhone: params.customerPhone,
                customerName: params.customerName,
                fromStaffId: liveState.assignedStaffId || null,
                fromStaffName: liveState.assignedStaffName || null,
                fromTeamName: liveState.assignedTeamName || null,
                toStaffId: target.id,
                toStaffName: target.name,
                toTeamId: targetTeamId,
                toTeamName: targetTeamName,
                escalationLevel: "P0",
                assignmentSource: "MANUAL_ASSIGN",
                assignedByName: params.author.name,
                reason: `Assigned via @ACRIO note by ${params.author.name}${assignReasonSuffix}`,
                assignedAt: nowActionIso,
              }).catch(() => {});
              liveState.status = "ASSIGNED";
              liveState.assignedStaffId = target.id;
              liveState.assignedStaffName = target.name;
              liveState.assignedTeamId = targetTeamId;
              liveState.assignedTeamName = targetTeamName;
              executedSummaries.push(`Assigned chat to ${target.name}${assignReasonSuffix}`);
              socketHub.emit("conversation:assigned", { conversationId: params.conversationId, staffName: target.name });
              if (target.id !== params.author.id) {
                void sendStaffAssignmentEmailNotification({
                  staffId: target.id,
                  staffName: target.name,
                  customerName: params.customerName,
                  customerPhone: params.customerPhone,
                  smartCategory: liveState.smartCategory,
                  priority: liveState.priority,
                  teamName: targetTeamName,
                  reason: `Assigned by @ACRIO (requested by ${params.author.name})${assignReasonSuffix}`,
                  latestMessage: params.question,
                  conversationId: params.conversationId,
                }).catch(() => {});
              }
            }
          } else if (/^AUTO_PREFERRED$/i.test(act.staffQuery.trim())) {
            if (isInternalDeskThread) {
              const hubBase =
                process.env.NEXT_PUBLIC_APP_URL || "https://chat.ccapl.cc";
              const fwd = await assignLeadFromOwner(
                {
                  found: true,
                  targetQuery: "",
                  generic: true,
                  verb: "assign",
                  leadText: "",
                },
                {
                  conversationId: params.conversationId,
                  ownerPhone: params.customerPhone,
                  ownerName: params.author.name,
                  text: params.question,
                  hubBase,
                  logAssignment: logConversationAssignment,
                  isStaffForwarder: true,
                }
              );
              executedSummaries.push(
                fwd.assignedStaffName
                  ? `Forwarded lead from ${params.author.name} to ${fwd.assignedStaffName}`
                  : fwd.reply
              );
            } else {
              const autoRes = await smartAssignConversation({
                conversationId: params.conversationId,
                inboundText: params.question,
                preferredTeamId: "team_sales",
                onlyIfUnassigned: false,
                startWaitingTimer: true,
                triggeredByName: params.author.name,
                handoffReasonFromAcrio: `Assigned via @ACRIO note by ${params.author.name}`,
              });
              if (autoRes.assignedStaffId && autoRes.assignedStaffName) {
                if (autoRes.assignedStaffId === liveState.assignedStaffId && liveState.status !== "RESOLVED") {
                  guardNotices.push(`This chat is already assigned to *${autoRes.assignedStaffName}*. No change was needed.`);
                } else {
                  liveState.status = "ASSIGNED";
                  liveState.assignedStaffId = autoRes.assignedStaffId;
                  liveState.assignedStaffName = autoRes.assignedStaffName;
                  executedSummaries.push(`Assigned chat to ${autoRes.assignedStaffName}`);
                }
              }
            }
          } else {
            guardNotices.push(`Could not find an active team member matching "${act.staffQuery}". No assignment change was made.`);
          }
        }
      } else if (act.type === "add_collaborator" && act.staffQuery) {
        const target = resolveStaffMemberByQuery(act.staffQuery, availableStaff);
        if (!target) {
          guardNotices.push(`Could not find an active team member matching "${act.staffQuery}".`);
        } else if (target.id === liveState.assignedStaffId && liveState.status !== "RESOLVED") {
          guardNotices.push(`*${target.name}* is already the main owner of this chat, so they already have full access.`);
        } else if (liveState.collaboratorIds.has(target.id)) {
          guardNotices.push(`*${target.name}* already has shared access to this chat.`);
        } else {
          await addConversationCollaborators({
            conversationId: params.conversationId,
            members: [{ staffId: target.id, staffName: target.name }],
            addedBy: `ACRIO (requested by ${params.author.name})`,
          });
          liveState.collaboratorIds.add(target.id);
          executedSummaries.push(`Granted dual access to ${target.name}`);
          socketHub.emit("conversation:updated", { conversationId: params.conversationId });
          if (target.id !== params.author.id) {
            void sendStaffAssignmentEmailNotification({
              staffId: target.id,
              staffName: target.name,
              customerName: params.customerName,
              customerPhone: params.customerPhone,
              smartCategory: liveState.smartCategory,
              priority: liveState.priority,
              teamName: "Sales Team (Co-handler)",
              reason: `Added as co-handler by @ACRIO (${params.author.name})`,
              latestMessage: params.question,
              conversationId: params.conversationId,
            }).catch(() => {});
          }
        }
      } else if (act.type === "set_priority" && act.priority) {
        const pri = ["URGENT", "HIGH", "NORMAL"].includes(act.priority) ? act.priority : "NORMAL";
        if (liveState.priority === pri) {
          guardNotices.push(`Chat priority is already *${pri}*.`);
        } else {
          await conv.execute({
            sql: `UPDATE conversations SET priority = ? WHERE id = ?`,
            args: [pri, params.conversationId],
          });
          liveState.priority = pri;
          executedSummaries.push(`Priority set to ${pri}`);
          socketHub.emit("conversation:updated", { conversationId: params.conversationId });
        }
      } else if (act.type === "set_category" && act.category) {
        if (liveState.smartCategory.toLowerCase() === act.category.trim().toLowerCase()) {
          guardNotices.push(`Chat category is already *${liveState.smartCategory}*.`);
        } else {
          await conv.execute({
            sql: `UPDATE conversations SET smart_category = ? WHERE id = ?`,
            args: [act.category, params.conversationId],
          });
          liveState.smartCategory = act.category;
          executedSummaries.push(`Category set to ${act.category}`);
          socketHub.emit("conversation:updated", { conversationId: params.conversationId });
        }
      } else if (act.type === "resolve_chat") {
        if (liveState.status === "RESOLVED") {
          guardNotices.push("This chat is already marked Resolved. No change was needed.");
        } else {
          const summary = act.summary?.trim() || `Resolved via ACRIO by ${params.author.name}.`;
          await conv.execute({
            sql: `UPDATE conversations SET status = 'RESOLVED', waiting_since = NULL, resolution_summary = ?, resolved_by_id = ?, resolved_by_name = ?, resolved_at = ? WHERE id = ?`,
            args: [summary, params.author.id, params.author.name, nowActionIso, params.conversationId],
          });
          await closeActiveAssignmentOnResolve(params.conversationId, nowActionIso).catch(() => {});
          liveState.status = "RESOLVED";
          executedSummaries.push("Marked chat Resolved");
          socketHub.emit("conversation:resolved", { conversationId: params.conversationId, resolvedBy: params.author.name });
        }
      } else if (act.type === "reopen_chat") {
        if (liveState.status !== "RESOLVED") {
          guardNotices.push(
            liveState.assignedStaffId && liveState.assignedStaffId !== "ACRIO" && liveState.assignedStaffName
              ? `This chat is already open and assigned to *${liveState.assignedStaffName}*.`
              : "This chat is already open."
          );
        } else {
          const nextOwnerId =
            liveState.assignedStaffId && liveState.assignedStaffId !== "ACRIO"
              ? liveState.assignedStaffId
              : params.author.id;
          const nextOwnerName =
            liveState.assignedStaffId && liveState.assignedStaffId !== "ACRIO"
              ? liveState.assignedStaffName
              : params.author.name;
          await conv.execute({
            sql: `UPDATE conversations SET status = 'ASSIGNED', resolved_at = NULL, assigned_staff_id = ?, assigned_staff_name = ? WHERE id = ?`,
            args: [nextOwnerId, nextOwnerName, params.conversationId],
          });
          await logConversationAssignment({
            conversationId: params.conversationId,
            customerPhone: params.customerPhone,
            customerName: params.customerName,
            fromStaffId: liveState.assignedStaffId || null,
            fromStaffName: liveState.assignedStaffName || null,
            fromTeamName: liveState.assignedTeamName || null,
            toStaffId: nextOwnerId,
            toStaffName: nextOwnerName,
            toTeamId: liveState.assignedTeamId || "team_sales",
            toTeamName: liveState.assignedTeamName || "Sales Team",
            escalationLevel: "P0",
            assignmentSource: "REOPEN",
            assignedByName: params.author.name,
            reason: `Reopened via @ACRIO note by ${params.author.name}`,
            assignedAt: nowActionIso,
          }).catch(() => {});
          liveState.status = "ASSIGNED";
          liveState.assignedStaffId = nextOwnerId;
          liveState.assignedStaffName = nextOwnerName;
          executedSummaries.push("Reopened chat");
          socketHub.emit("conversation:updated", { conversationId: params.conversationId });
        }
      } else if (act.type === "update_customer" && params.customerPhone) {
        const prefStaff = act.preferredStaffQuery
          ? resolveStaffMemberByQuery(act.preferredStaffQuery, availableStaff)
          : null;
        await upsertSyncedContact({
          phone: params.customerPhone,
          companyName: act.companyName || undefined,
          city: act.city || undefined,
          notes: act.notes || undefined,
          preferredStaffId: prefStaff ? prefStaff.id : undefined,
          preferredStaffName: prefStaff ? prefStaff.name : undefined,
        });
        executedSummaries.push("Updated customer CRM profile");
        socketHub.emit("conversation:updated", { conversationId: params.conversationId });
      } else if (act.type === "create_callback" && params.customerPhone) {
        await ensureCallbackRequestsTableInline();
        const cbId = `cb_${crypto.randomUUID().slice(0, 8)}`;
        const assigneeId =
          cRow?.assigned_staff_id && String(cRow.assigned_staff_id) !== "ACRIO"
            ? String(cRow.assigned_staff_id)
            : params.author.id;
        const assigneeName =
          cRow?.assigned_staff_id && String(cRow.assigned_staff_id) !== "ACRIO"
            ? String(cRow.assigned_staff_name || params.author.name)
            : params.author.name;
        await conv.execute({
          sql: `INSERT INTO callback_requests (id, conversation_id, customer_phone, customer_name, preferred_slot, topic, status, assigned_staff_id, assigned_staff_name, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
          args: [
            cbId,
            params.conversationId,
            params.customerPhone,
            params.customerName,
            act.callbackSlot || "Morning (10 AM to 1 PM)",
            act.callbackTopic || "Customer enquiry",
            assigneeId,
            assigneeName,
            nowActionIso,
            nowActionIso,
          ],
        });
        executedSummaries.push(
          `Created callback request (${act.callbackSlot || "Morning"}, assigned to ${assigneeName})`
        );
        socketHub.emit("callback:new", {
          conversationId: params.conversationId,
          requestId: cbId,
          assignedStaffId: assigneeId,
          assignedStaffName: assigneeName,
        });
      } else if (act.type === "create_task") {
        const namedAssignee = act.taskAssigneeQuery
          ? resolveStaffMemberByQuery(act.taskAssigneeQuery, availableStaff)
          : null;
        const assigneeId = namedAssignee
          ? namedAssignee.id
          : cRow?.assigned_staff_id && String(cRow.assigned_staff_id) !== "ACRIO"
          ? String(cRow.assigned_staff_id)
          : params.author.id;
        const assigneeName = namedAssignee
          ? namedAssignee.name
          : cRow?.assigned_staff_id && String(cRow.assigned_staff_id) !== "ACRIO"
          ? String(cRow.assigned_staff_name || params.author.name)
          : params.author.name;

        const parsedDue = resolveTaskDueAtIst({
          dueAtIso: act.taskDueAt || null,
          dueText: act.taskDueText || params.question,
        });
        const cleanTitle =
          String(act.taskTitle || "").trim() ||
          `Follow up with ${params.customerName}`;
        const cleanDesc =
          String(act.taskDescription || "").trim() ||
          params.question.replace(/@acrio\b/gi, "").trim();
        const taskType = (
          ["FOLLOW_UP", "CALL", "QUOTE", "SEND_DETAILS", "GENERAL"].includes(
            String(act.taskType || "").toUpperCase()
          )
            ? String(act.taskType).toUpperCase()
            : "FOLLOW_UP"
        ) as "FOLLOW_UP" | "CALL" | "QUOTE" | "SEND_DETAILS" | "GENERAL";
        const taskPriority = (
          ["URGENT", "HIGH", "NORMAL"].includes(
            String(act.taskPriority || "").toUpperCase()
          )
            ? String(act.taskPriority).toUpperCase()
            : "NORMAL"
        ) as "URGENT" | "HIGH" | "NORMAL";

        let scheduledAttachment: StaffTaskScheduledAttachment | null = null;
        if (act.mediaUrl) {
          const upperMedia = String(act.mediaType || "DOCUMENT").toUpperCase();
          scheduledAttachment = {
            mediaId: act.mediaId || undefined,
            waMediaId: act.waMediaId || undefined,
            mediaType: (["DOCUMENT", "IMAGE", "VIDEO", "AUDIO"].includes(upperMedia)
              ? upperMedia
              : "DOCUMENT") as StaffTaskScheduledAttachment["mediaType"],
            url: act.mediaUrl,
            fileName: act.fileName || act.companyDocTitle || "Document.pdf",
            mimeType: act.mimeType || "application/pdf",
            title: act.companyDocTitle || act.fileName || undefined,
            companyDocId: act.companyDocId || undefined,
          };
        } else if (
          params.noteAttachment?.url &&
          /\b(send|share|attach|forward|catalogue|catalog|pdf|file|photo|image|video|voice)\b/i.test(
            `${cleanTitle} ${cleanDesc} ${params.question}`
          )
        ) {
          const upperMedia = String(params.noteAttachment.mediaType || "DOCUMENT").toUpperCase();
          scheduledAttachment = {
            mediaId: params.noteAttachment.mediaId || undefined,
            waMediaId: params.noteAttachment.waMediaId || undefined,
            mediaType: (["DOCUMENT", "IMAGE", "VIDEO", "AUDIO"].includes(upperMedia)
              ? upperMedia
              : "DOCUMENT") as StaffTaskScheduledAttachment["mediaType"],
            url: params.noteAttachment.url,
            fileName: params.noteAttachment.fileName || "Attachment",
            mimeType: params.noteAttachment.mimeType || "application/pdf",
          };
        } else if (
          act.companyDocId ||
          act.companyDocTitle ||
          /\b(share|send|forward|attach)\b.*\b(catalogue|catalog|brochure|pdf|certificate|gst|iso|msme|udyam|document)\b/i.test(
            `${cleanTitle} ${cleanDesc}`
          )
        ) {
          const matchedDocs = await findMatchingEcosystemDocuments(
            `${act.companyDocTitle || ""} ${cleanTitle} ${cleanDesc}`.trim()
          ).catch(() => []);
          const exactDoc =
            (act.companyDocId
              ? matchedDocs.find((d) => d.id === act.companyDocId)
              : null) || (matchedDocs.length >= 1 ? matchedDocs[0] : null);
          if (exactDoc) {
            scheduledAttachment = {
              mediaId: exactDoc.mediaId || undefined,
              waMediaId: exactDoc.waMediaId || undefined,
              mediaType: exactDoc.mediaType,
              url: exactDoc.mediaUrl,
              fileName: exactDoc.fileName,
              mimeType: exactDoc.mimeType,
              title: exactDoc.title,
              companyDocId: exactDoc.id,
            };
          }
        }

        let scheduledAction: StaffTaskScheduledAction | null = null;
        if (act.scheduledActionType) {
          const rawType = String(act.scheduledActionType).toUpperCase();
          if (rawType === "ASSIGN_STAFF") {
            const targetStaff = act.scheduledActionStaffQuery
              ? resolveStaffMemberByQuery(act.scheduledActionStaffQuery, availableStaff)
              : null;
            if (targetStaff) {
              scheduledAction = {
                type: "ASSIGN_STAFF",
                staffId: targetStaff.id,
                staffName: targetStaff.name,
                label: `Assign chat to ${targetStaff.name}`,
              };
            }
          } else if (rawType === "RESOLVE_CHAT") {
            scheduledAction = {
              type: "RESOLVE_CHAT",
              summary: act.summary || cleanTitle || "Resolved per scheduled task",
              label: "Mark chat as Done",
            };
          } else if (rawType === "RETURN_TO_ACRIO") {
            scheduledAction = {
              type: "RETURN_TO_ACRIO",
              label: "Return chat to ACRIO",
            };
          } else if (rawType === "SET_PRIORITY" && act.priority) {
            scheduledAction = {
              type: "SET_PRIORITY",
              priority: act.priority,
              label: `Set priority to ${act.priority}`,
            };
          }
        }

        let scheduledMessageText = act.scheduledMessageText
          ? formatWhatsAppOutboundText(String(act.scheduledMessageText)).trim()
          : "";
        if (scheduledAttachment && !scheduledMessageText) {
          scheduledMessageText = `Please find attached *${
            scheduledAttachment.title || scheduledAttachment.fileName || "document"
          }* for your reference. Let us know if you need anything else.`;
        }
        const autoSendToClient = Boolean(
          parsedDue.dueAtIso &&
            (scheduledAttachment || (act.autoSendToClient && scheduledMessageText))
        );

        const createdTask = await createStaffTask({
          conversationId: params.conversationId,
          customerPhone: params.customerPhone,
          customerName: params.customerName,
          title: cleanTitle,
          description: cleanDesc,
          taskType: scheduledAttachment ? "SEND_DETAILS" : taskType,
          priority: taskPriority,
          dueAt: parsedDue.dueAtIso,
          dueLabel: parsedDue.dueLabel,
          assignedStaffId: assigneeId,
          assignedStaffName: assigneeName,
          createdById: params.author.id,
          createdByName: params.author.name,
          source: "ACRIO_NOTE",
          sourceNoteId: params.noteId,
          scheduledMessageText,
          scheduledAttachment,
          scheduledAction,
          autoSendToClient,
        });

        if (autoSendToClient || Boolean(scheduledAction)) {
          createdScheduledTasks.push({
            id: createdTask.id,
            title: createdTask.title,
            status: "PENDING",
            dueAt: createdTask.dueAt,
            dueLabel: createdTask.dueLabel,
            scheduledMessageText: createdTask.scheduledMessageText,
            scheduledAttachment: createdTask.scheduledAttachment,
            scheduledAction: createdTask.scheduledAction
              ? {
                  type: createdTask.scheduledAction.type,
                  label: createdTask.scheduledAction.label,
                }
              : null,
            actionKindLabel: scheduledAttachment
              ? `Scheduled ${scheduledAttachment.title || scheduledAttachment.fileName || "file"}`
              : scheduledAction?.label
              ? `Scheduled action: ${scheduledAction.label}`
              : undefined,
            assignedStaffName: assigneeName,
            customerName: params.customerName,
          });
        }

        const itemLabel = scheduledAttachment
          ? scheduledAttachment.title || scheduledAttachment.fileName || cleanTitle
          : scheduledAction?.label || cleanTitle;
        executedSummaries.push(
          autoSendToClient
            ? `Scheduled "${itemLabel}" to auto-send to ${params.customerName}${
                createdTask.dueLabel ? ` (${createdTask.dueLabel})` : ""
              }`
            : scheduledAction
            ? `Scheduled "${itemLabel}"${createdTask.dueLabel ? ` (${createdTask.dueLabel})` : ""}`
            : `Created task "${createdTask.title}"${
                createdTask.dueLabel ? ` (${createdTask.dueLabel})` : ""
              }, assigned to ${assigneeName}`
        );

        socketHub.emit("task:updated", {
          conversationId: params.conversationId,
          taskId: createdTask.id,
          assignedStaffId: assigneeId,
          assignedStaffName: assigneeName,
          status: "PENDING",
        });

        if (assigneeId && assigneeId !== params.author.id) {
          await createNotification({
            staffId: assigneeId,
            type: "TASK_ASSIGNED",
            conversationId: params.conversationId,
            messageId: params.noteId,
            fromName: params.author.name,
            customerName: params.customerName,
            text: `${createdTask.title}${
              createdTask.dueLabel ? ` (${createdTask.dueLabel})` : ""
            }`,
          }).catch(() => {});
        }
      } else if (act.type === "send_customer_reply" && (act.messageText || act.mediaUrl) && params.customerPhone) {
        const attachmentPayload: NoteAttachmentPayload | null = act.mediaUrl
          ? {
              mediaId: act.mediaId || undefined,
              waMediaId: act.waMediaId || undefined,
              mediaType: (["DOCUMENT", "IMAGE", "VIDEO", "AUDIO"].includes(
                String(act.mediaType || "").toUpperCase()
              )
                ? String(act.mediaType).toUpperCase()
                : "DOCUMENT") as NoteAttachmentPayload["mediaType"],
              url: act.mediaUrl,
              fileName: act.fileName || act.companyDocTitle || "Document.pdf",
              mimeType: act.mimeType || "application/pdf",
            }
          : null;
        const msgText =
          String(act.messageText || "").trim() ||
          (attachmentPayload?.fileName
            ? `Please find attached *${attachmentPayload.fileName}* for your reference.`
            : "");
        if (
          act.autoExecute &&
          (act.shareKind === "PRODUCT_DATA" || act.shareKind === "DOCUMENT")
        ) {
          const isDocAuto = act.shareKind === "DOCUMENT";
          const sentAuto = await dispatchStaffCustomerReply({
            conversationId: params.conversationId,
            customerPhone: params.customerPhone,
            actorStaffId: params.author.id,
            actorStaffName: params.author.name,
            messageText: msgText,
            attachment: attachmentPayload,
            actionTagId: isDocAuto ? "acrio_doc_auto" : "acrio_product_auto",
          });
          if (sentAuto.ok) {
            executedSummaries.push(
              isDocAuto
                ? `Sent ${act.companyDocTitle || attachmentPayload?.fileName || "document"} to customer on WhatsApp`
                : "Sent product details to customer on WhatsApp"
            );
          } else {
            executedSummaries.push(
              isDocAuto
                ? `Attempted to send ${act.companyDocTitle || "document"} (${sentAuto.error || "failed"})`
                : `Attempted product share (${sentAuto.error || "failed"})`
            );
          }
        } else {
          pendingAction = {
            id: `pact_${crypto.randomUUID().slice(0, 8)}`,
            status: "PENDING_CONFIRMATION",
            type: "send_customer_reply",
            title: act.companyDocTitle
              ? `Share ${act.companyDocTitle} with ${params.customerName}`
              : attachmentPayload?.fileName
              ? `Share ${attachmentPayload.fileName} with ${params.customerName}`
              : `Send WhatsApp reply to ${params.customerName}`,
            messageText: msgText,
            companyDocId: act.companyDocId || undefined,
            companyDocTitle: act.companyDocTitle || undefined,
            sourceLabel: act.sourceLabel || undefined,
            docNumber: act.docNumber || undefined,
            attachment: attachmentPayload,
            ...(Array.isArray(act.candidateOptions) && act.candidateOptions.length > 0
              ? { candidateOptions: act.candidateOptions }
              : {}),
            requestedByStaffId: params.author.id,
            requestedByStaffName: params.author.name,
            createdAt: nowActionIso,
          };
        }
      } else if (act.type === "request_company_document_upload") {
        const docTitle = String(act.requestedDocTitle || "Company Document").trim();
        const docSlug = String(
          act.requestedDocSlug ||
            docTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
        ).trim();
        missingCompanyDoc = {
          status: "NEEDS_UPLOAD",
          slug: docSlug || "company-document",
          title: docTitle,
          keywords: `${docSlug.replace(/-/g, ", ")}, ${docTitle.toLowerCase()}`,
          defaultMessageText:
            String(act.messageText || "").trim() ||
            `Please find attached our *${docTitle}* for your reference. Let us know if you need anything else.`,
        };
      }
    } catch (err) {
      console.warn("[acrio-staff-action] failed:", act.type, (err as Error)?.message || err);
    }
  }

  const replyId = `msg_note_acrio_${crypto.randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();
  const actionFooter =
    executedSummaries.length > 0
      ? `\n\n*Actions done:* ${executedSummaries.join(" | ")}`
      : "";
  const guardOnly =
    executedSummaries.length === 0 &&
    guardNotices.length > 0 &&
    !pendingAction &&
    !missingCompanyDoc &&
    createdScheduledTasks.length === 0;
  const guardFooter =
    !guardOnly && guardNotices.length > 0
      ? `\n\n*Checked (no change needed):* ${guardNotices.join(" | ")}`
      : "";
  const effectiveSuggestedReply =
    !pendingAction &&
    !missingCompanyDoc &&
    !guardOnly &&
    result.suggestedReply &&
    !executedSummaries.some((s) => s.includes("Sent WhatsApp"))
      ? result.suggestedReply
      : null;
  const suggestedFooter = effectiveSuggestedReply
    ? `\n\n*Suggested reply:*\n${effectiveSuggestedReply}`
    : "";
  const rawAnswerText = guardOnly
    ? guardNotices.join("\n")
    : result.answer || "";
  const cleanAnswer = formatWhatsAppOutboundText(rawAnswerText).trim();
  const body = `@${params.author.name} ${cleanAnswer}${actionFooter}${guardFooter}${suggestedFooter}`;
  await conv.execute({
    sql: `INSERT INTO messages (
      id, conversation_id, direction, sender_type, sender_name, message_type,
      billing_category, body, metadata_json, delivery_status, created_at
    ) VALUES (?, ?, 'INTERNAL', 'ACRIO', 'ACRIO', 'INTERNAL_NOTE', 'INTERNAL', ?, ?, 'SAVED', ?)`,
    args: [
      replyId,
      params.conversationId,
      body,
      JSON.stringify({
        acrioReply: true,
        inReplyToNoteId: params.noteId,
        forStaffId: params.author.id,
        forStaffName: params.author.name,
        actionsExecuted: executedSummaries,
        ...(guardNotices.length > 0 ? { guardNotices } : {}),
        suggestedReply: effectiveSuggestedReply,
        ...(pendingAction ? { pendingAction } : {}),
        ...(missingCompanyDoc ? { missingCompanyDoc } : {}),
        ...(createdScheduledTasks.length > 0
          ? {
              scheduledTask: createdScheduledTasks[0],
              scheduledTasks: createdScheduledTasks,
            }
          : {}),
      }),
      nowIso,
    ],
  });
  socketHub.emit("note:new", {
    conversationId: params.conversationId,
    senderName: "ACRIO",
    noteText: body,
  });
  await createNotification({
    staffId: params.author.id,
    type: "ACRIO_REPLY",
    conversationId: params.conversationId,
    messageId: replyId,
    fromName: "ACRIO",
    customerName: params.customerName,
    text: `${cleanAnswer}${actionFooter}${guardFooter}`.replace(/\s+/g, " "),
  });
}

/** Runs one saved "@ACRIO" question job. Safe to run twice: the answer is only written once. */
export async function runStaffNoteAnswerJob(payload: Record<string, unknown>): Promise<void> {
  await answerAcrioNote({
    conversationId: String(payload.conversationId),
    noteId: String(payload.noteId),
    question: String(payload.question || ""),
    author: payload.author as { id: string; name: string },
    customerName: String(payload.customerName || "a customer"),
    customerPhone: String(payload.customerPhone || ""),
    noteAttachment: (payload.noteAttachment as NoteAttachmentPayload | null) || null,
  });
}

/** Jobs stuck in PROCESSING for 3+ minutes (server restarted mid-answer) are put back in line. */
export async function requeueStaleStaffNoteJobs(): Promise<void> {
  await ensureDatabasesBootstrapped();
  const db = getRawLibSqlClient("queue_jobs");
  const cutoff = new Date(Date.now() - 3 * 60 * 1000).toISOString();
  await db
    .execute({
      sql: `UPDATE jobs SET status = 'PENDING', run_after = ?, processed_at = NULL
            WHERE queue_name = ? AND status = 'PROCESSING' AND attempts < max_attempts AND COALESCE(processed_at, created_at) < ?`,
      args: [new Date().toISOString(), STAFF_NOTE_QUEUE, cutoff],
    })
    .catch(() => {});
}

let staffNoteDrainRunning = false;
let staffNoteDrainPending = false;
/** Claims and answers waiting @ACRIO note jobs (also called by the background worker loop). */
export async function claimAndRunStaffNoteJobs(): Promise<number> {
  if (staffNoteDrainRunning) {
    staffNoteDrainPending = true;
    return 0;
  }
  staffNoteDrainRunning = true;
  let done = 0;
  try {
    do {
      staffNoteDrainPending = false;
      const jobs = await claimPendingJobs(STAFF_NOTE_QUEUE, 5);
      for (const job of jobs) {
        try {
          await runStaffNoteAnswerJob(job.payload);
          await completeJob(job.id);
          done++;
        } catch (err) {
          await failJob(job, (err as Error)?.message || "ACRIO note answer failed");
        }
      }
      if (jobs.length > 0) staffNoteDrainPending = true;
    } while (staffNoteDrainPending);
  } finally {
    staffNoteDrainRunning = false;
  }
  return done;
}
