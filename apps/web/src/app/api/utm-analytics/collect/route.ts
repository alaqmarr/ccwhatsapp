import { NextResponse } from "next/server";
import {
  ensureDatabasesBootstrapped,
  extractGeoFromHeaders,
  recordUtmEvent,
  type RecordUtmEventInput,
} from "@cc/database";
import { enforcePublicRateLimit, extractClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const ALLOWED_EXACT_ORIGINS = new Set([
  "https://classicconcepts.in",
  "https://www.classicconcepts.in",
  "https://classicedge53.com",
  "https://www.classicedge53.com",
  "https://chat.ccapl.cc",
  "https://whatsapp.ccapl.cc",
  "https://ccapl.cc",
  "https://www.ccapl.cc",
]);

function resolveAllowedCorsOrigin(req: Request): string {
  const origin = (req.headers.get("origin") || "").trim();
  if (!origin) return "https://classicconcepts.in";
  if (ALLOWED_EXACT_ORIGINS.has(origin.toLowerCase())) {
    return origin;
  }
  if (
    origin.startsWith("http://localhost:") ||
    origin.startsWith("http://127.0.0.1:")
  ) {
    return origin;
  }
  return "https://classicconcepts.in";
}

function buildCorsHeaders(req: Request): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": resolveAllowedCorsOrigin(req),
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

interface IncomingCollectEvent {
  eventType?: string;
  brand?: string;
  url?: string;
  title?: string;
  label?: string;
  referrer?: string;
  visitorId?: string;
  sessionId?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  language?: string;
  timezone?: string;
  durationMs?: number;
  conversionValueInr?: number;
  shortCode?: string;
  utm?: {
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    utmContent?: string;
    utmTerm?: string;
    utmId?: string;
    clickIdType?: string;
    clickIdValue?: string;
    shortCode?: string;
  };
}

export async function OPTIONS(req: Request) {
  return new NextResponse(null, {
    status: 204,
    headers: buildCorsHeaders(req),
  });
}

export async function POST(req: Request) {
  const corsHeaders = buildCorsHeaders(req);
  const limited = enforcePublicRateLimit(req, {
    bucket: "utm-analytics-collect",
    maxRequests: 240,
    windowMs: 60_000,
  });
  if (limited) {
    for (const [k, v] of Object.entries(corsHeaders)) {
      limited.headers.set(k, v);
    }
    return limited;
  }

  let parsedBody: unknown = null;
  try {
    const rawText = await req.text();
    if (!rawText || rawText.length > 65_536) {
      return NextResponse.json(
        { ok: false, error: "Invalid payload size." },
        { status: 400, headers: corsHeaders }
      );
    }
    parsedBody = JSON.parse(rawText);
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON payload." },
      { status: 400, headers: corsHeaders }
    );
  }

  const rawEvents: IncomingCollectEvent[] = Array.isArray(
    (parsedBody as { events?: unknown })?.events
  )
    ? ((parsedBody as { events: IncomingCollectEvent[] }).events || []).slice(
        0,
        10
      )
    : [parsedBody as IncomingCollectEvent];

  const validEvents = rawEvents.filter((ev) => {
    const url = String(ev?.url || "").trim();
    return (
      url.startsWith("http://") ||
      url.startsWith("https://") ||
      url.startsWith("/")
    );
  });

  if (validEvents.length === 0) {
    return NextResponse.json(
      { ok: false, error: "A valid url is required." },
      { status: 400, headers: corsHeaders }
    );
  }

  await ensureDatabasesBootstrapped();
  const geo = extractGeoFromHeaders(req.headers);
  const clientIp = extractClientIp(req);
  const userAgent = req.headers.get("user-agent");
  const headerReferrer = req.headers.get("referer");
  const acceptLang = (req.headers.get("accept-language") || "")
    .split(",")[0]
    ?.trim()
    .slice(0, 32);

  let recorded = 0;
  let lastId = "";

  for (const ev of validEvents) {
    const input: RecordUtmEventInput = {
      eventType: ev.eventType || "PAGE_VIEW",
      brand: ev.brand || null,
      shortCode: ev.shortCode || ev.utm?.shortCode || null,
      url: String(ev.url || "").trim(),
      utmFallback: ev.utm
        ? {
            utmSource: ev.utm.utmSource || null,
            utmMedium: ev.utm.utmMedium || null,
            utmCampaign: ev.utm.utmCampaign || null,
            utmContent: ev.utm.utmContent || null,
            utmTerm: ev.utm.utmTerm || null,
            utmId: ev.utm.utmId || null,
            clickIdType: ev.utm.clickIdType || null,
            clickIdValue: ev.utm.clickIdValue || null,
            shortCode: ev.utm.shortCode || null,
          }
        : undefined,
      referrer: ev.referrer || headerReferrer,
      userAgent,
      ip: clientIp,
      visitorId: ev.visitorId || null,
      sessionId: ev.sessionId || null,
      viewportWidth:
        typeof ev.viewportWidth === "number" ? ev.viewportWidth : null,
      viewportHeight:
        typeof ev.viewportHeight === "number" ? ev.viewportHeight : null,
      language: ev.language || acceptLang || null,
      timezone: ev.timezone || null,
      countryCode: geo.countryCode,
      regionName: geo.regionName,
      cityName: geo.cityName,
      conversionValueInr:
        typeof ev.conversionValueInr === "number"
          ? ev.conversionValueInr
          : null,
      pageTitle: ev.title || null,
      eventLabel: ev.label || null,
      durationMs: typeof ev.durationMs === "number" ? ev.durationMs : null,
    };

    const res = await recordUtmEvent(input);
    recorded += 1;
    lastId = res.id;
  }

  return NextResponse.json(
    { ok: true, recorded, id: lastId },
    { status: 200, headers: corsHeaders }
  );
}
