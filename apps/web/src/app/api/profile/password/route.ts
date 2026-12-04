import { NextResponse } from "next/server";
import { changeOwnPassword } from "@cc/auth";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    return NextResponse.json({ ok: false, error: "Sign in required." }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const result = await changeOwnPassword({
    userId: user.id,
    currentPassword: String(body.currentPassword || ""),
    newPassword: String(body.newPassword || ""),
  });
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error || "Could not update password." },
      { status: 400 }
    );
  }
  return NextResponse.json({ ok: true });
}
