import { NextResponse } from "next/server";
import {
  createStaffTask,
  deleteStaffTask,
  ensureDatabasesBootstrapped,
  getStaffTaskById,
  listActiveNonClientStaff,
  listStaffTasks,
  resolveTaskDueAtIst,
  updateStaffTask,
  type StaffTaskPriority,
  type StaffTaskScheduledAction,
  type StaffTaskScheduledAttachment,
  type StaffTaskStatus,
  type StaffTaskType,
} from "@cc/database";
import { formatWhatsAppOutboundText } from "@cc/connections";
import { hasPermission, isSuperAdminCapable } from "@cc/rbac";
import { socketHub } from "@cc/sockets";
import { executeScheduledStaffTask } from "@cc/workers";
import {
  createNotification,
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
    scheduledAttachment?: StaffTaskScheduledAttachment | null;
    scheduledAction?: StaffTaskScheduledAction | null;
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

  const scheduledAttachment: StaffTaskScheduledAttachment | null =
    body.scheduledAttachment && body.scheduledAttachment.url
      ? body.scheduledAttachment
      : null;
  const scheduledAction: StaffTaskScheduledAction | null =
    body.scheduledAction && body.scheduledAction.type
      ? body.scheduledAction
      : null;
  const scheduledMessageText = body.scheduledMessageText
    ? formatWhatsAppOutboundText(String(body.scheduledMessageText)).trim()
    : scheduledAttachment && body.autoSendToClient
    ? `Please find attached *${
        scheduledAttachment.title || scheduledAttachment.fileName || "document"
      }* for your reference. Let us know if you need anything else.`
    : "";
  const autoSendToClient = Boolean(
    body.autoSendToClient &&
      parsedDue.dueAtIso &&
      (scheduledMessageText || scheduledAttachment?.url)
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
    scheduledAttachment,
    scheduledAction,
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
    const overriddenText =
      typeof body.scheduledMessageText === "string" &&
      body.scheduledMessageText.trim()
        ? formatWhatsAppOutboundText(body.scheduledMessageText).trim()
        : existing.scheduledMessageText;

    const targetTask =
      overriddenText !== existing.scheduledMessageText
        ? (await updateStaffTask(id, { scheduledMessageText: overriddenText })) || {
            ...existing,
            scheduledMessageText: overriddenText,
          }
        : existing;

    const canExecute =
      Boolean(targetTask.scheduledAction?.type) ||
      Boolean(
        targetTask.conversationId &&
          targetTask.customerPhone &&
          (targetTask.scheduledMessageText.trim() ||
            targetTask.scheduledAttachment?.url)
      );

    if (!canExecute) {
      return NextResponse.json(
        {
          ok: false,
          error: "Nothing is configured on this task to execute automatically.",
        },
        { status: 400 }
      );
    }

    const res = await executeScheduledStaffTask(targetTask, {
      actorStaffId: user.id,
      actorStaffName: user.name,
      isManualTrigger: true,
    });
    if (!res.ok) {
      return NextResponse.json(
        { ok: false, error: res.error || "Failed to execute scheduled task." },
        { status: res.windowClosed ? 400 : 500 }
      );
    }
    const updatedTask = await getStaffTaskById(id);
    return NextResponse.json({
      ok: true,
      task: updatedTask,
      messageId: res.messageId,
      summary: res.summary,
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
