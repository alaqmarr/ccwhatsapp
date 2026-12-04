import { NextResponse } from "next/server";
import {
  createStaffTask,
  deleteStaffTask,
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  getStaffTaskById,
  listActiveNonClientStaff,
  listStaffTasks,
  markStaffTaskAutoSent,
  resolveTaskDueAtIst,
  updateStaffTask,
  type StaffTaskPriority,
  type StaffTaskStatus,
  type StaffTaskType,
} from "@cc/database";
import { formatWhatsAppOutboundText } from "@cc/connections";
import { hasPermission, isSuperAdminCapable } from "@cc/rbac";
import { socketHub } from "@cc/sockets";
import {
  createNotification,
  dispatchStaffCustomerReply,
  syncScheduledTaskNoteState,
} from "@cc/workers/staff-notes";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "inbox:view", user.status)) {
    return NextResponse.json(
      { ok: false, error: "Active staff access required." },
      { status: 403 }
    );
  }
  await ensureDatabasesBootstrapped();
  const url = new URL(req.url);
  const status = (url.searchParams.get("status") || "PENDING").toUpperCase();
  const mine = url.searchParams.get("mine") === "1";
  const conversationId = url.searchParams.get("conversationId") || undefined;
  const includeStaff = url.searchParams.get("includeStaff") === "1";

  const [tasks, staffList] = await Promise.all([
    listStaffTasks({
      status,
      assignedStaffId: mine ? user.id : undefined,
      conversationId,
      limit: 250,
    }),
    includeStaff
      ? listActiveNonClientStaff().catch(() => [])
      : Promise.resolve(undefined),
  ]);

  return NextResponse.json({
    ok: true,
    tasks,
    ...(staffList
      ? {
          staffList: staffList.map((s) => ({
            id: s.id,
            name: s.name,
            role: s.role,
            department: s.department,
          })),
        }
      : {}),
  });
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "inbox:view", user.status)) {
    return NextResponse.json(
      { ok: false, error: "Active staff access required." },
      { status: 403 }
    );
  }
  await ensureDatabasesBootstrapped();
  const body = (await req.json().catch(() => ({}))) as {
    title?: string;
    description?: string;
    customerName?: string;
    customerPhone?: string;
    conversationId?: string | null;
    dueAt?: string | null;
    dueText?: string | null;
    priority?: string;
    taskType?: string;
    assignedStaffId?: string | null;
    assignedStaffName?: string;
    scheduledMessageText?: string;
    autoSendToClient?: boolean;
  };

  const title = String(body.title || "").trim();
  if (!title) {
    return NextResponse.json(
      { ok: false, error: "Task title is required." },
      { status: 400 }
    );
  }

  const parsedDue = resolveTaskDueAtIst({
    dueAtIso: body.dueAt || null,
    dueText: body.dueText || null,
  });

  const priority = (
    ["URGENT", "HIGH", "NORMAL"].includes(
      String(body.priority || "").toUpperCase()
    )
      ? String(body.priority).toUpperCase()
      : "NORMAL"
  ) as StaffTaskPriority;

  const taskType = (
    ["FOLLOW_UP", "CALL", "QUOTE", "SEND_DETAILS", "GENERAL"].includes(
      String(body.taskType || "").toUpperCase()
    )
      ? String(body.taskType).toUpperCase()
      : "FOLLOW_UP"
  ) as StaffTaskType;

  let assigneeId = body.assignedStaffId ? String(body.assignedStaffId).trim() : user.id;
  let assigneeName = body.assignedStaffName ? String(body.assignedStaffName).trim() : user.name;
  if (assigneeId && !assigneeName) {
    const staff = await listActiveNonClientStaff().catch(() => []);
    const matched = staff.find((s) => s.id === assigneeId);
    if (matched) assigneeName = matched.name;
  }

  const scheduledMessageText = body.scheduledMessageText
    ? formatWhatsAppOutboundText(String(body.scheduledMessageText)).trim()
    : "";
  const autoSendToClient = Boolean(
    body.autoSendToClient && scheduledMessageText && parsedDue.dueAtIso
  );

  const task = await createStaffTask({
    conversationId: body.conversationId || null,
    customerName: body.customerName || "",
    customerPhone: body.customerPhone || "",
    title,
    description: body.description || "",
    taskType,
    priority,
    dueAt: parsedDue.dueAtIso,
    dueLabel: parsedDue.dueLabel,
    assignedStaffId: assigneeId,
    assignedStaffName: assigneeName,
    createdById: user.id,
    createdByName: user.name,
    source: "MANUAL",
    scheduledMessageText,
    autoSendToClient,
  });

  socketHub.emit("task:updated", {
    conversationId: task.conversationId || "",
    taskId: task.id,
    assignedStaffId: task.assignedStaffId || "",
    assignedStaffName: task.assignedStaffName,
    status: task.status,
  });

  if (task.assignedStaffId && task.assignedStaffId !== user.id) {
    await createNotification({
      staffId: task.assignedStaffId,
      type: "TASK_ASSIGNED",
      conversationId: task.conversationId || "",
      messageId: task.id,
      fromName: user.name,
      customerName: task.customerName || "Team Task",
      text: `${task.title}${task.dueLabel ? ` (${task.dueLabel})` : ""}`,
    }).catch(() => {});
  }

  return NextResponse.json({ ok: true, task });
}

export async function PATCH(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "inbox:view", user.status)) {
    return NextResponse.json(
      { ok: false, error: "Active staff access required." },
      { status: 403 }
    );
  }
  await ensureDatabasesBootstrapped();
  const body = (await req.json().catch(() => ({}))) as {
    id?: string;
    action?: string;
    status?: string;
    snoozeMinutes?: number;
    dueAt?: string | null;
    dueText?: string | null;
    title?: string;
    description?: string;
    priority?: string;
    assignedStaffId?: string | null;
    assignedStaffName?: string;
    scheduledMessageText?: string;
  };

  const id = String(body.id || "").trim();
  if (!id) {
    return NextResponse.json(
      { ok: false, error: "Task id is required." },
      { status: 400 }
    );
  }

  const existing = await getStaffTaskById(id);
  if (!existing) {
    return NextResponse.json(
      { ok: false, error: "Task not found." },
      { status: 404 }
    );
  }

  if (body.action === "send_now") {
    const textToSend = (
      typeof body.scheduledMessageText === "string" &&
      body.scheduledMessageText.trim()
        ? formatWhatsAppOutboundText(body.scheduledMessageText)
        : existing.scheduledMessageText
    ).trim();

    if (!existing.conversationId || !existing.customerPhone || !textToSend) {
      return NextResponse.json(
        { ok: false, error: "No scheduled customer message found on this task." },
        { status: 400 }
      );
    }

    const conv = getRawLibSqlClient("conversations");
    const cRes = await conv.execute({
      sql: `SELECT window_expires_at FROM conversations WHERE id = ? LIMIT 1`,
      args: [existing.conversationId],
    });
    const winExp = cRes.rows[0]?.window_expires_at
      ? String(cRes.rows[0].window_expires_at)
      : "";
    if (winExp && Date.parse(winExp) <= Date.now()) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "24-hour WhatsApp window is closed. Send a template to reopen this chat.",
        },
        { status: 400 }
      );
    }

    const sendRes = await dispatchStaffCustomerReply({
      conversationId: existing.conversationId,
      customerPhone: existing.customerPhone,
      actorStaffId: user.id,
      actorStaffName: user.name,
      messageText: textToSend,
      actionTagId: "acrio_scheduled_followup_manual",
      usePlainStaffSenderName: true,
      deferRealtimeEmit: true,
    });
    if (!sendRes.ok) {
      socketHub.emit("message:new", {
        conversationId: existing.conversationId,
        messageId: sendRes.messageId,
        senderName: user.name,
        text: textToSend,
      });
      return NextResponse.json(
        { ok: false, error: sendRes.error || "Failed to send message." },
        { status: 500 }
      );
    }

    const nowIso = new Date().toISOString();
    const updatedTask = await markStaffTaskAutoSent(id, {
      sentAt: nowIso,
      sentMessageId: sendRes.messageId,
      completedByName: user.name,
    });
    await syncScheduledTaskNoteState({
      conversationId: existing.conversationId,
      taskId: id,
      status: "DONE",
      sentAt: nowIso,
      sentMessageId: sendRes.messageId,
      completedByName: user.name,
    }).catch(() => {});
    socketHub.emit("message:new", {
      conversationId: existing.conversationId,
      messageId: sendRes.messageId,
      senderName: user.name,
      text: textToSend,
    });
    socketHub.emit("task:updated", {
      conversationId: existing.conversationId,
      taskId: id,
      assignedStaffId: existing.assignedStaffId || "",
      status: "DONE",
      sent: true,
    });
    return NextResponse.json({
      ok: true,
      task: updatedTask,
      messageId: sendRes.messageId,
    });
  }

  const patch: Parameters<typeof updateStaffTask>[1] = {};

  if (body.status) {
    const nextStatus = String(body.status).toUpperCase();
    if (!["PENDING", "DONE", "CANCELLED"].includes(nextStatus)) {
      return NextResponse.json(
        { ok: false, error: "Invalid status value." },
        { status: 400 }
      );
    }
    patch.status = nextStatus as StaffTaskStatus;
    if (nextStatus === "DONE") {
      patch.completedByName = user.name;
    }
  }

  if (typeof body.snoozeMinutes === "number" && body.snoozeMinutes > 0) {
    const baseMs =
      existing.dueAt && !Number.isNaN(Date.parse(existing.dueAt))
        ? Math.max(Date.now(), Date.parse(existing.dueAt))
        : Date.now();
    const nextDueIso = new Date(
      baseMs + Math.round(body.snoozeMinutes) * 60000
    ).toISOString();
    const resolved = resolveTaskDueAtIst({ dueAtIso: nextDueIso });
    patch.dueAt = resolved.dueAtIso;
    patch.dueLabel = resolved.dueLabel;
    patch.resetReminder = true;
  } else if (body.dueAt !== undefined || body.dueText !== undefined) {
    const resolved = resolveTaskDueAtIst({
      dueAtIso: body.dueAt ?? null,
      dueText: body.dueText ?? null,
    });
    patch.dueAt = resolved.dueAtIso;
    patch.dueLabel = resolved.dueLabel;
    patch.resetReminder = true;
  }

  if (typeof body.title === "string" && body.title.trim()) {
    patch.title = body.title.trim();
  }
  if (typeof body.description === "string") {
    patch.description = body.description;
  }
  if (typeof body.scheduledMessageText === "string") {
    patch.scheduledMessageText = formatWhatsAppOutboundText(
      body.scheduledMessageText
    ).trim();
  }
  if (body.priority) {
    const nextPri = String(body.priority).toUpperCase();
    if (["URGENT", "HIGH", "NORMAL"].includes(nextPri)) {
      patch.priority = nextPri as StaffTaskPriority;
    }
  }
  if (body.assignedStaffId !== undefined) {
    patch.assignedStaffId = body.assignedStaffId;
    if (body.assignedStaffName !== undefined) {
      patch.assignedStaffName = body.assignedStaffName;
    } else if (body.assignedStaffId) {
      const staff = await listActiveNonClientStaff().catch(() => []);
      patch.assignedStaffName =
        staff.find((s) => s.id === body.assignedStaffId)?.name || "";
    } else {
      patch.assignedStaffName = "";
    }
  }

  const updated = await updateStaffTask(id, patch);

  if (updated?.conversationId) {
    await syncScheduledTaskNoteState({
      conversationId: updated.conversationId,
      taskId: id,
      status: updated.status,
      completedByName:
        updated.completedByName || (updated.status !== "PENDING" ? user.name : null),
      dueAt: updated.dueAt,
      dueLabel: updated.dueLabel,
      scheduledMessageText: updated.scheduledMessageText,
    }).catch(() => {});
  }

  socketHub.emit("task:updated", {
    conversationId: updated?.conversationId || existing.conversationId || "",
    taskId: id,
    assignedStaffId: updated?.assignedStaffId || "",
    status: updated?.status || existing.status,
  });

  if (
    updated?.assignedStaffId &&
    updated.assignedStaffId !== existing.assignedStaffId &&
    updated.assignedStaffId !== user.id
  ) {
    await createNotification({
      staffId: updated.assignedStaffId,
      type: "TASK_ASSIGNED",
      conversationId: updated.conversationId || "",
      messageId: updated.id,
      fromName: user.name,
      customerName: updated.customerName || "Team Task",
      text: `${updated.title}${updated.dueLabel ? ` (${updated.dueLabel})` : ""}`,
    }).catch(() => {});
  }

  return NextResponse.json({ ok: true, task: updated });
}

export async function DELETE(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "inbox:view", user.status)) {
    return NextResponse.json(
      { ok: false, error: "Active staff access required." },
      { status: 403 }
    );
  }
  await ensureDatabasesBootstrapped();
  const id = String(new URL(req.url).searchParams.get("id") || "").trim();
  if (!id) {
    return NextResponse.json(
      { ok: false, error: "Task id is required." },
      { status: 400 }
    );
  }
  const existing = await getStaffTaskById(id);
  if (!existing) {
    return NextResponse.json(
      { ok: false, error: "Task not found." },
      { status: 404 }
    );
  }
  const canDelete =
    isSuperAdminCapable(user.role) ||
    user.role === "ADMIN" ||
    existing.assignedStaffId === user.id ||
    existing.createdById === user.id;
  if (!canDelete) {
    return NextResponse.json(
      { ok: false, error: "You can only remove your own tasks." },
      { status: 403 }
    );
  }

  await deleteStaffTask(id);
  if (existing.conversationId) {
    await syncScheduledTaskNoteState({
      conversationId: existing.conversationId,
      taskId: id,
      status: "CANCELLED",
      completedByName: user.name,
    }).catch(() => {});
  }
  socketHub.emit("task:updated", {
    conversationId: existing.conversationId || "",
    taskId: id,
    deleted: true,
  });
  return NextResponse.json({ ok: true });
}
