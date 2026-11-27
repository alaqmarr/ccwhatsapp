import { NextResponse } from "next/server";
import { createSessionForUser, getUserById } from "@cc/auth";
import { consumeAppHandoffCode } from "@cc/database";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      code?: string;
      client?: string;
    };

    const code = String(body.code || "").trim();
    if (!code) {
      return NextResponse.json(
        { ok: false, error: "Missing sign-in code." },
        { status: 400 }
      );
    }

    const consumed = await consumeAppHandoffCode(code);
    if (!consumed) {
      return NextResponse.json(
        {
          ok: false,
          error: "This sign-in link has expired. Please sign in again.",
        },
        { status: 401 }
      );
    }

    const user = await getUserById(consumed.userId);
    if (!user || user.status !== "ACTIVE") {
      return NextResponse.json(
        { ok: false, error: "Your staff account is not active." },
        { status: 403 }
      );
    }

    const sessionToken = await createSessionForUser(user.id);
    return NextResponse.json({
      ok: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        department: user.department ?? null,
      },
      sessionToken,
    });
  } catch (err) {
    console.error("[app-handoff] exchange error:", err);
    return NextResponse.json(
      { ok: false, error: "Could not complete sign-in." },
      { status: 500 }
    );
  }
}
