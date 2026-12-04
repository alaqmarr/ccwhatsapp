import { NextResponse } from "next/server";
import {
  getPlatformSettings,
  getVoiceSttKeysStatus,
  saveVoiceSttConfig,
  updatePlatformSettings,
  type VoiceSttConfigStatus,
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

  const [settings, voiceStt] = await Promise.all([
    getPlatformSettings(),
    getVoiceSttKeysStatus(),
  ]);
  return NextResponse.json({
    ok: true,
    ratingOrigin: RATING_PUBLIC_ORIGIN,
    settings,
    voiceStt,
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
    voiceStt?: {
      openaiApiKey?: string;
      groqApiKey?: string;
      clearOpenAiKey?: boolean;
      clearGroqKey?: boolean;
      providerMode?: string;
    };
  };

  let voiceSttStatus: VoiceSttConfigStatus | undefined;
  const hasRatingUpdate =
    body.ratingRedirectUrl !== undefined || Boolean(body.resetRatingClicks);

  if (body.voiceStt && typeof body.voiceStt === "object") {
    const vRes = await saveVoiceSttConfig({
      openaiApiKey: body.voiceStt.openaiApiKey,
      groqApiKey: body.voiceStt.groqApiKey,
      clearOpenAiKey: Boolean(body.voiceStt.clearOpenAiKey),
      clearGroqKey: Boolean(body.voiceStt.clearGroqKey),
      providerMode: body.voiceStt.providerMode,
      updatedByName: user.name,
    });
    if (!vRes.ok) {
      return NextResponse.json(
        { ok: false, error: vRes.error },
        { status: vRes.statusCode }
      );
    }
    voiceSttStatus = vRes.status;
  }

  let settings;
  if (hasRatingUpdate || !body.voiceStt) {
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
    settings = result.settings;
  } else {
    settings = await getPlatformSettings();
  }

  if (!voiceSttStatus) {
    voiceSttStatus = await getVoiceSttKeysStatus();
  }

  socketHub.emit("settings:updated", {
    settings,
    voiceStt: voiceSttStatus,
  });

  return NextResponse.json({
    ok: true,
    ratingOrigin: RATING_PUBLIC_ORIGIN,
    settings,
    voiceStt: voiceSttStatus,
  });
}

export async function POST(req: Request) {
  return handleSaveSettings(req);
}

export async function PATCH(req: Request) {
  return handleSaveSettings(req);
}
