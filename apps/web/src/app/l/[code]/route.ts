import { NextResponse } from "next/server";
import { resolveAndTrackCustomLink } from "@cc/storage";
import {
  extractGeoFromHeaders,
  normalizePublicEcosystemUrl,
  recordUtmEvent,
} from "@cc/database";
import { enforcePublicRateLimit, extractClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

function mergeIncomingQueryParams(
  targetUrl: string,
  incomingSearchParams: URLSearchParams
): string {
  if ([...incomingSearchParams.keys()].length === 0) {
    return targetUrl;
  }
  try {
    const dest = new URL(targetUrl);
    for (const [key, val] of incomingSearchParams.entries()) {
      const cleanKey = key.trim();
      if (!cleanKey) continue;
      if (cleanKey.toLowerCase().startsWith("utm_") || !dest.searchParams.has(cleanKey)) {
        dest.searchParams.set(cleanKey, val);
      }
    }
    return dest.toString();
  } catch {
    return targetUrl;
  }
}

export async function GET(
  req: Request,
  context: { params: Promise<{ code: string }> }
) {
  const limited = enforcePublicRateLimit(req, {
    bucket: "shortlink-resolve",
    maxRequests: 180,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const { code } = await context.params;
  const link = await resolveAndTrackCustomLink(code);

  if (!link) {
    return NextResponse.redirect(new URL("https://classicconcepts.in/shop", req.url));
  }

  const brandHint = link.productSlug?.startsWith("ce53:")
    ? "CLASSIC_EDGE_53"
    : link.productSlug?.startsWith("cc:")
    ? "CLASSIC_CONCEPTS"
    : undefined;
  const baseTarget = normalizePublicEcosystemUrl(link.targetUrl, brandHint);

  let incomingSearch = new URLSearchParams();
  try {
    incomingSearch = new URL(req.url, "https://ccapl.cc").searchParams;
  } catch {
    // Ignore malformed incoming URL
  }
  const target = mergeIncomingQueryParams(baseTarget, incomingSearch);

  try {
    const geo = extractGeoFromHeaders(req.headers);
    const acceptLang = (req.headers.get("accept-language") || "")
      .split(",")[0]
      ?.trim()
      .slice(0, 32);

    await recordUtmEvent({
      eventType: "SHORTLINK_CLICK",
      brand: brandHint,
      shortCode: link.code,
      shortLinkId: link.id,
      shortLinkTitle: link.title,
      url: target,
      productSlugHint: link.productSlug,
      utmFallback: link.utmCampaign
        ? {
            utmSource: "whatsapp",
            utmMedium: "shortlink",
            utmCampaign: link.utmCampaign,
            shortCode: link.code,
          }
        : { shortCode: link.code },
      referrer: req.headers.get("referer"),
      userAgent: req.headers.get("user-agent"),
      ip: extractClientIp(req),
      language: acceptLang || null,
      countryCode: geo.countryCode,
      regionName: geo.regionName,
      cityName: geo.cityName,
      createdByStaff: link.createdByName,
      eventLabel: link.title,
    });
  } catch {
    // Never block or fail shortlink redirects on analytics write issues
  }

  return NextResponse.redirect(target);
}
