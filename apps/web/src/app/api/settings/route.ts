import { NextResponse } from "next/server";
import {
  getPlatformSettings,
  updatePlatformSettings,
} from "@cc/database";
import { hasPermission } from "@cc/rbac";
import { socketHub } from "@cc/sockets";
import { RATING_PUBLIC_ORIGIN } from "@cc/ui";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "settings:organization", user.status)) {
    return NextResponse.json(
      { ok: false, error: "Forbidden. Only managers and admins can open Settings." },
      { status: 403 }
    );
  }

  const settings = await getPlatformSettings();
  return NextResponse.json({
    ok: true,
    ratingOrigin: RATING_PUBLIC_ORIGIN,
    settings,
  });
}

async function handleSaveSettings(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "settings:organization", user.status)) {
    return NextResponse.json(
      { ok: false, error: "Forbidden. Only managers and admins can update Settings." },
      { status: 403 }
    );
  }

  const body = (await req.json().catch(() => ({}))) as {
    ratingRedirectUrl?: string;
    resetRatingClicks?: boolean;
  };

  const result = await updatePlatformSettings({
    ratingRedirectUrl:
      body.ratingRedirectUrl !== undefined
        ? String(body.ratingRedirectUrl)
        : undefined,
    resetRatingClicks: Boolean(body.resetRatingClicks),
    updatedByName: user.name,
  });

  if (!result.ok || !result.settings) {
    return NextResponse.json(
      { ok: false, error: result.error || "Could not update settings." },
      { status: result.status }
    );
  }

  socketHub.emit("settings:updated", { settings: result.settings });

  return NextResponse.json({
    ok: true,
    ratingOrigin: RATING_PUBLIC_ORIGIN,
    settings: result.settings,
  });
}

export async function POST(req: Request) {
  return handleSaveSettings(req);
}

export async function PATCH(req: Request) {
  return handleSaveSettings(req);
}
