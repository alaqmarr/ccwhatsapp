import { NextResponse } from "next/server";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import {
  formatUtmEventsCsv,
  loadUtmAnalyticsPayload,
} from "@/lib/loaders/utm-analytics";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { ok: false, authRequired: true, error: "Please sign in to continue." },
      { status: 401 }
    );
  }
  if (!hasPermission(user.role, "analytics:view", user.status)) {
    return NextResponse.json(
      { ok: false, error: "Forbidden: Active account required." },
      { status: 403 }
    );
  }

  const { searchParams } = new URL(req.url);
  const payload = await loadUtmAnalyticsPayload({
    range: searchParams.get("range"),
    brand: searchParams.get("brand"),
    source: searchParams.get("source"),
    medium: searchParams.get("medium"),
    campaign: searchParams.get("campaign"),
    channel: searchParams.get("channel"),
    device: searchParams.get("device"),
    eventType: searchParams.get("eventType"),
    search: searchParams.get("search"),
    includeBots:
      searchParams.get("includeBots") === "1" ||
      searchParams.get("includeBots") === "true",
  });

  if (searchParams.get("format") === "csv") {
    const csv = formatUtmEventsCsv(payload.recentEvents);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="ccapl-utm-analytics-${payload.range}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  }

  return NextResponse.json({
    ok: true,
    ...payload,
  });
}
