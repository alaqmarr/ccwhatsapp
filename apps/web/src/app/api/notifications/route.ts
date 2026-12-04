import { NextResponse } from "next/server";
import {
  archiveStaffNotifications,
  deleteStaffNotifications,
  listStaffNotifications,
  markStaffNotificationsRead,
} from "@cc/workers";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

async function requireActiveStaff() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    return null;
  }
  return user;
}

function normalizeScope(raw: unknown): "ACTIVE" | "ARCHIVED" | "ALL" {
  const val = String(raw || "").toUpperCase();
  if (val === "ARCHIVED") return "ARCHIVED";
  if (val === "ALL") return "ALL";
  return "ACTIVE";
}

/** GET: my @mention, ACRIO reply, callback, and task notifications. */
export async function GET(req: Request) {
  const user = await requireActiveStaff();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Active staff access required." }, { status: 403 });
  }
  const url = new URL(req.url);
  const archived = url.searchParams.get("archived") === "1";
  const data = await listStaffNotifications(user.id, 40, { archived });
  return NextResponse.json({ ok: true, ...data });
}

/** POST { ids?: string[], action?: "mark_read" | "archive" | "unarchive" | "delete", scope?: "ACTIVE" | "ARCHIVED" | "ALL" } */
export async function POST(req: Request) {
  const user = await requireActiveStaff();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Active staff access required." }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    ids?: unknown;
    action?: unknown;
    scope?: unknown;
  };
  const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : undefined;
  const action = String(body.action || "mark_read").toLowerCase();

  if (action === "archive" || action === "unarchive") {
    const affected = await archiveStaffNotifications(user.id, ids, action === "unarchive");
    return NextResponse.json({ ok: true, affected });
  }
  if (action === "delete") {
    const deleted = await deleteStaffNotifications(user.id, {
      ids,
      scope: normalizeScope(body.scope),
    });
    return NextResponse.json({ ok: true, deleted });
  }

  const affected = await markStaffNotificationsRead(user.id, ids);
  return NextResponse.json({ ok: true, affected });
}

/** PATCH { action: "archive" | "unarchive" | "mark_read", ids?: string[] } */
export async function PATCH(req: Request) {
  const user = await requireActiveStaff();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Active staff access required." }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    ids?: unknown;
    action?: unknown;
  };
  const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : undefined;
  const action = String(body.action || "").toLowerCase();

  if (action === "archive" || action === "unarchive") {
    const affected = await archiveStaffNotifications(user.id, ids, action === "unarchive");
    return NextResponse.json({ ok: true, affected });
  }
  if (action === "mark_read") {
    const affected = await markStaffNotificationsRead(user.id, ids);
    return NextResponse.json({ ok: true, affected });
  }

  return NextResponse.json(
    { ok: false, error: "Unsupported notification action." },
    { status: 400 }
  );
}

/** DELETE { ids?: string[], scope?: "ACTIVE" | "ARCHIVED" | "ALL" } */
export async function DELETE(req: Request) {
  const user = await requireActiveStaff();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Active staff access required." }, { status: 403 });
  }
  const url = new URL(req.url);
  const queryId = url.searchParams.get("id");
  const queryScope = url.searchParams.get("scope");
  const body = (await req.json().catch(() => ({}))) as {
    ids?: unknown;
    scope?: unknown;
  };

  const ids = Array.isArray(body.ids)
    ? body.ids.map(String).filter(Boolean)
    : queryId
    ? [queryId]
    : undefined;
  const scope = normalizeScope(body.scope ?? queryScope);
  const deleted = await deleteStaffNotifications(user.id, { ids, scope });
  return NextResponse.json({ ok: true, deleted });
}
