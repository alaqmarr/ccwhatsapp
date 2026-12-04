import { NextResponse } from "next/server";
import { hasPermission } from "@cc/rbac";
import {
  buildStandardizedUtmUrl,
  deleteSavedUtmCampaign,
  detectBrandFromUrl,
  listSavedUtmCampaigns,
  normalizeUtmBrand,
  resolveShortLinkDomainOrigin,
  saveUtmCampaign,
} from "@cc/database";
import { createCustomAdminLink } from "@cc/storage";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "analytics:view", user.status)) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const rawBrand = String(searchParams.get("brand") || "ALL").trim().toUpperCase();
  const brand =
    rawBrand === "ALL" ? "ALL" : normalizeUtmBrand(rawBrand) || "ALL";
  const campaigns = await listSavedUtmCampaigns(brand);
  return NextResponse.json({ ok: true, campaigns });
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (
    !user ||
    !hasPermission(user.role, "links:use_custom_links", user.status)
  ) {
    return NextResponse.json(
      { ok: false, error: "Active staff access required to create UTM links." },
      { status: 403 }
    );
  }

  const body = (await req.json().catch(() => ({}))) as {
    name?: string;
    brand?: string;
    destinationUrl?: string;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    utmContent?: string;
    utmTerm?: string;
    utmId?: string;
    notes?: string;
    createShortLink?: boolean;
    customCode?: string;
  };

  const name = String(body.name || "").trim();
  const destinationUrl = String(body.destinationUrl || "").trim();
  const utmSource = String(body.utmSource || "").trim();
  const utmMedium = String(body.utmMedium || "").trim();
  const utmCampaign = String(body.utmCampaign || "").trim();

  if (!name || !destinationUrl || !utmSource || !utmMedium || !utmCampaign) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Campaign name, destination URL, source, medium, and campaign are required.",
      },
      { status: 400 }
    );
  }

  if (!/^https?:\/\//i.test(destinationUrl)) {
    return NextResponse.json(
      { ok: false, error: "Destination URL must start with https:// or http://." },
      { status: 400 }
    );
  }

  let finalUtmUrl = "";
  try {
    finalUtmUrl = buildStandardizedUtmUrl({
      destinationUrl,
      utmSource: utmSource.toLowerCase(),
      utmMedium: utmMedium.toLowerCase(),
      utmCampaign: utmCampaign.toLowerCase(),
      utmContent: body.utmContent?.toLowerCase() || null,
      utmTerm: body.utmTerm?.toLowerCase() || null,
      utmId: body.utmId || null,
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid destination URL." },
      { status: 400 }
    );
  }

  const detectedBrand =
    normalizeUtmBrand(body.brand) || detectBrandFromUrl(destinationUrl);
  const brand = detectedBrand === "OTHER" ? "CLASSIC_CONCEPTS" : detectedBrand;

  let shortCode: string | null = null;
  let shortUrl: string | null = null;

  if (body.createShortLink !== false) {
    const linkRes = await createCustomAdminLink({
      code: body.customCode,
      title: name,
      targetUrl: finalUtmUrl,
      linkType: "CUSTOM_ADMIN",
      productSlug:
        brand === "CLASSIC_EDGE_53"
          ? `ce53:utm:${utmCampaign.toLowerCase()}`
          : `cc:utm:${utmCampaign.toLowerCase()}`,
      utmCampaign: utmCampaign.toLowerCase(),
      createdByName: user.name,
    });

    if (!linkRes.ok || !linkRes.link) {
      return NextResponse.json(
        {
          ok: false,
          error: linkRes.error || "Could not create short link for this UTM URL.",
        },
        { status: 400 }
      );
    }

    shortCode = linkRes.link.code;
    shortUrl = `${resolveShortLinkDomainOrigin()}/${linkRes.link.code}`;
  }

  const campaign = await saveUtmCampaign({
    name,
    brand,
    destinationUrl,
    finalUtmUrl,
    shortCode,
    shortUrl,
    utmSource,
    utmMedium,
    utmCampaign,
    utmContent: body.utmContent || null,
    utmTerm: body.utmTerm || null,
    utmId: body.utmId || null,
    notes: body.notes || "",
    createdByName: user.name,
  });

  return NextResponse.json({ ok: true, campaign });
}

export async function DELETE(req: Request) {
  const user = await getCurrentUser();
  if (
    !user ||
    !hasPermission(user.role, "links:manage_custom_links", user.status)
  ) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const id = String(searchParams.get("id") || "").trim();
  if (!id) {
    return NextResponse.json(
      { ok: false, error: "Campaign id is required." },
      { status: 400 }
    );
  }

  const deleted = await deleteSavedUtmCampaign(id);
  return NextResponse.json({ ok: true, deleted });
}
