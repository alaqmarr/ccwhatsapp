import { NextResponse } from "next/server";
import {
  registerStaffPushToken,
  unregisterStaffPushToken,
} from "@cc/database";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE" || user.role === "CLIENT") {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    token?: string;
    platform?: string;
    deviceName?: string;
  };
  const token = String(body.token || "").trim();
  if (!token) {
    return NextResponse.json(
      { ok: false, error: "Missing push token." },
      { status: 400 }
    );
  }
  await registerStaffPushToken({
    staffId: user.id,
    token,
    platform: body.platform || "mobile",
    deviceName: body.deviceName || null,
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as { token?: string };
  const token = String(body.token || "").trim();
  if (token) {
    await unregisterStaffPushToken(token);
  }
  return NextResponse.json({ ok: true });
}
