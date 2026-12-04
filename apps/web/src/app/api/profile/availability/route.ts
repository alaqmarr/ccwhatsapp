import { NextResponse } from "next/server";
import {
  getStaffAvailability,
  setStaffAvailability,
  type StaffAvailabilityStatus,
} from "@cc/database";
import { socketHub } from "@cc/sockets";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE" || user.role === "CLIENT") {
    return NextResponse.json({ ok: false, error: "Sign in required." }, { status: 401 });
  }
  const availability = await getStaffAvailability(user.id);
  return NextResponse.json({ ok: true, ...availability });
}

export async function PATCH(req: Request) {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE" || user.role === "CLIENT") {
    return NextResponse.json({ ok: false, error: "Sign in required." }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const rawStatus = String(body.status || "ONLINE").toUpperCase();
  const status: StaffAvailabilityStatus =
    rawStatus === "LUNCH" || rawStatus === "AWAY" || rawStatus === "ON_LEAVE"
      ? rawStatus
      : "ONLINE";

  const returnInMinutes =
    body.returnInMinutes !== undefined && body.returnInMinutes !== null
      ? Number(body.returnInMinutes)
      : null;

  let untilIso: string | null = null;
  if (status !== "ONLINE") {
    if (returnInMinutes && Number.isFinite(returnInMinutes) && returnInMinutes > 0) {
      untilIso = new Date(
        Date.now() + Math.min(720, Math.max(5, returnInMinutes)) * 60000
      ).toISOString();
    } else if (typeof body.untilIso === "string" && body.untilIso.trim()) {
      const parsed = Date.parse(body.untilIso.trim());
      if (!Number.isNaN(parsed) && parsed > Date.now()) {
        untilIso = new Date(parsed).toISOString();
      }
    }
  }

  const saved = await setStaffAvailability({
    userId: user.id,
    status,
    untilIso,
    note: typeof body.note === "string" ? body.note : "",
  });

  socketHub.emit("staff:availability_changed", {
    userId: user.id,
    userName: user.name,
    status: saved.status,
    untilIso: saved.untilIso,
  });

  return NextResponse.json({ ok: true, ...saved });
}
