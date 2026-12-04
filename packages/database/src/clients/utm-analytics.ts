import crypto from "node:crypto";
import { getRawLibSqlClient } from "./handles";

export type UtmBrand = "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53" | "CCAPL" | "OTHER";

export type UtmEventType =
  | "SHORTLINK_CLICK"
  | "PAGE_VIEW"
  | "PRODUCT_VIEW"
  | "WHATSAPP_CLICK"
  | "CALL_CLICK"
  | "ENQUIRY_SUBMIT"
  | "QUOTE_CLICK"
  | "CUSTOM";

export type UtmChannelGroup =
  | "WhatsApp"
  | "Paid Search"
  | "Organic Search"
  | "Paid Social"
  | "Organic Social"
  | "Email"
  | "QR / Offline"
  | "Referral"
  | "Direct"
  | "Other";

export interface ParsedUtmAttribution {
  host: string;
  pathname: string;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  utmId: string | null;
  clickIdType: string | null;
  clickIdValue: string | null;
  shortCodeParam: string | null;
  extraParams: Record<string, string>;
}

export interface ParsedUserAgent {
  deviceType: "Mobile" | "Desktop" | "Tablet" | "Bot";
  osName: "Android" | "iOS" | "Windows" | "macOS" | "Linux" | "Unknown";
  browserName:
    | "WhatsApp In-App"
    | "Instagram In-App"
    | "Facebook In-App"
    | "Chrome"
    | "Safari"
    | "Edge"
    | "Firefox"
    | "Samsung Internet"
    | "Other";
  isBot: boolean;
  botName: string | null;
}

export interface RecordUtmEventInput {
  eventType?: UtmEventType | string;
  brand?: UtmBrand | string | null;
  shortCode?: string | null;
  shortLinkId?: string | null;
  shortLinkTitle?: string | null;
  url: string;
  productSlugHint?: string | null;
  utmFallback?: {
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
    utmTerm?: string | null;
    utmId?: string | null;
    clickIdType?: string | null;
    clickIdValue?: string | null;
    shortCode?: string | null;
  };
  referrer?: string | null;
  userAgent?: string | null;
  ip?: string | null;
  visitorId?: string | null;
  sessionId?: string | null;
  viewportWidth?: number | null;
  viewportHeight?: number | null;
  language?: string | null;
  timezone?: string | null;
  countryCode?: string | null;
  regionName?: string | null;
  cityName?: string | null;
  conversionValueInr?: number | null;
  pageTitle?: string | null;
  eventLabel?: string | null;
  durationMs?: number | null;
  createdByStaff?: string | null;
  occurredAt?: string | null;
}

export interface SavedUtmCampaignRecord {
  id: string;
  name: string;
  brand: UtmBrand;
  destinationUrl: string;
  finalUtmUrl: string;
  shortCode: string | null;
  shortUrl: string | null;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string | null;
  utmTerm: string | null;
  utmId: string | null;
  notes: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

const CLICK_ID_KEYS = [
  "gclid",
  "fbclid",
  "wbraid",
  "gbraid",
  "msclkid",
  "ttclid",
  "li_fat_id",
  "ref",
] as const;

const KNOWN_UTM_KEYS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "utm_id",
  "cc_sl",
  ...CLICK_ID_KEYS,
]);

const SENSITIVE_PARAM_KEYS = new Set([
  "email",
  "phone",
  "mobile",
  "whatsapp",
  "password",
  "pass",
  "token",
  "auth",
  "otp",
  "secret",
  "key",
]);

const VALID_EVENT_TYPES = new Set<UtmEventType>([
  "SHORTLINK_CLICK",
  "PAGE_VIEW",
  "PRODUCT_VIEW",
  "WHATSAPP_CLICK",
  "CALL_CLICK",
  "ENQUIRY_SUBMIT",
  "QUOTE_CLICK",
  "CUSTOM",
]);

export const CONVERSION_EVENT_TYPES = new Set<UtmEventType>([
  "WHATSAPP_CLICK",
  "CALL_CLICK",
  "ENQUIRY_SUBMIT",
  "QUOTE_CLICK",
]);

function safeTrimLower(val: string | null | undefined, maxLen = 160): string | null {
  const clean = String(val || "").trim();
  if (!clean) return null;
  return clean.slice(0, maxLen).toLowerCase();
}

function safeTrimRaw(val: string | null | undefined, maxLen = 240): string | null {
  const clean = String(val || "").trim();
  if (!clean) return null;
  return clean.slice(0, maxLen);
}

function parseSafeUrl(rawUrl: string): URL | null {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return null;
  try {
    if (trimmed.startsWith("/")) {
      return new URL(`https://classicconcepts.in${trimmed}`);
    }
    if (/^https?:\/\//i.test(trimmed)) {
      return new URL(trimmed);
    }
    return new URL(`https://${trimmed}`);
  } catch {
    return null;
  }
}

export function normalizeUtmBrand(
  raw: string | null | undefined
): UtmBrand | null {
  const upper = String(raw || "").trim().toUpperCase();
  if (
    upper === "CLASSIC_CONCEPTS" ||
    upper === "CC" ||
    upper === "CLASSICCONCEPTS"
  ) {
    return "CLASSIC_CONCEPTS";
  }
  if (
    upper === "CLASSIC_EDGE_53" ||
    upper === "CE53" ||
    upper === "CE" ||
    upper === "CLASSICEDGE" ||
    upper === "CLASSICEDGE53"
  ) {
    return "CLASSIC_EDGE_53";
  }
  if (upper === "CCAPL") return "CCAPL";
  if (upper === "OTHER") return "OTHER";
  return null;
}

export function normalizeEventType(raw: string | null | undefined): UtmEventType {
  const upper = String(raw || "").trim().toUpperCase() as UtmEventType;
  return VALID_EVENT_TYPES.has(upper) ? upper : "PAGE_VIEW";
}

export function detectBrandFromUrl(
  rawUrl: string,
  productSlugHint?: string | null
): UtmBrand {
  const hint = String(productSlugHint || "").trim().toLowerCase();
  if (hint.startsWith("ce53:")) return "CLASSIC_EDGE_53";
  if (hint.startsWith("cc:")) return "CLASSIC_CONCEPTS";

  const parsed = parseSafeUrl(rawUrl);
  const host = (parsed?.hostname || "").toLowerCase();
  if (host.includes("classicedge")) return "CLASSIC_EDGE_53";
  if (host.includes("classicconcepts")) return "CLASSIC_CONCEPTS";
  if (host.includes("ccapl.")) return "CCAPL";

  const lowerUrl = String(rawUrl || "").toLowerCase();
  if (lowerUrl.includes("auto_classicedge53") || lowerUrl.includes("ce53")) {
    return "CLASSIC_EDGE_53";
  }
  if (lowerUrl.includes("auto_classicconcepts")) {
    return "CLASSIC_CONCEPTS";
  }
  return "OTHER";
}

export function extractProductMetaFromUrl(
  rawUrl: string,
  productSlugHint?: string | null
): { productSlug: string | null; productCategory: string | null } {
  const hint = String(productSlugHint || "").trim();
  const parsed = parseSafeUrl(rawUrl);
  const path = (parsed?.pathname || "/").replace(/\/+$/, "") || "/";
  const segments = path.split("/").filter(Boolean);
  const lowerSegs = segments.map((s) => s.toLowerCase());

  let productSlug: string | null = null;
  let productCategory: string | null = null;

  if (lowerSegs[0] === "shop" && lowerSegs[1] === "p" && segments[2]) {
    productSlug = segments[2];
    productCategory = "Shop Products";
  } else if (lowerSegs[0] === "podiums" && segments[1]) {
    productSlug = segments[1];
    productCategory = "Podiums";
  } else if (lowerSegs[0] === "podiums") {
    productCategory = "Podiums";
  } else if (lowerSegs[0] === "machines" && segments[1]) {
    productSlug = segments[1];
    productCategory = "Machines";
  } else if (lowerSegs[0] === "machines") {
    productCategory = "Machines";
  } else if (lowerSegs[0] === "consumables" && segments[1]) {
    productSlug = segments[1];
    productCategory = "Consumables";
  } else if (lowerSegs[0] === "consumables") {
    productCategory = "Consumables";
  } else if (lowerSegs[0] === "products" && segments[1]) {
    productSlug = segments[1];
    productCategory = "Products";
  } else if (lowerSegs[0] === "shop") {
    productCategory = "Shop Catalog";
  } else if (lowerSegs[0] === "contact") {
    productCategory = "Contact & Quotes";
  } else if (lowerSegs[0] === "tracking") {
    productCategory = "Order Tracking";
  } else if (path === "/") {
    productCategory = "Homepage";
  } else {
    productCategory = "Website Page";
  }

  if (!productSlug && hint) {
    const parts = hint.split(":");
    productSlug = parts.length >= 3 ? parts.slice(2).join(":") : hint;
    if (!productCategory) {
      if (hint.includes(":machine:")) productCategory = "Machines";
      else if (hint.includes(":consumable:")) productCategory = "Consumables";
      else productCategory = "Products";
    }
  }

  return { productSlug, productCategory };
}

export function parseUtmAndAttributionFromUrl(
  rawUrl: string
): ParsedUtmAttribution {
  const parsed = parseSafeUrl(rawUrl);
  if (!parsed) {
    return {
      host: "",
      pathname: "/",
      utmSource: null,
      utmMedium: null,
      utmCampaign: null,
      utmContent: null,
      utmTerm: null,
      utmId: null,
      clickIdType: null,
      clickIdValue: null,
      shortCodeParam: null,
      extraParams: {},
    };
  }

  const sp = parsed.searchParams;
  const utmSource = safeTrimLower(sp.get("utm_source"), 120);
  const utmMedium = safeTrimLower(sp.get("utm_medium"), 120);
  const utmCampaign = safeTrimLower(sp.get("utm_campaign"), 160);
  const utmContent = safeTrimLower(sp.get("utm_content"), 160);
  const utmTerm = safeTrimLower(sp.get("utm_term"), 160);
  const utmId = safeTrimRaw(sp.get("utm_id"), 120);
  const shortCodeParam = safeTrimRaw(sp.get("cc_sl"), 24);

  let clickIdType: string | null = null;
  let clickIdValue: string | null = null;
  for (const key of CLICK_ID_KEYS) {
    const val = safeTrimRaw(sp.get(key), 240);
    if (val) {
      clickIdType = key;
      clickIdValue = val;
      break;
    }
  }

  const extraParams: Record<string, string> = {};
  let extraCount = 0;
  for (const [key, value] of sp.entries()) {
    const cleanKey = key.trim();
    const lowerKey = cleanKey.toLowerCase();
    if (!cleanKey || KNOWN_UTM_KEYS.has(lowerKey) || SENSITIVE_PARAM_KEYS.has(lowerKey)) {
      continue;
    }
    if (extraCount >= 12) break;
    extraParams[cleanKey.slice(0, 64)] = String(value || "").slice(0, 160);
    extraCount += 1;
  }

  return {
    host: parsed.hostname.toLowerCase(),
    pathname: parsed.pathname || "/",
    utmSource,
    utmMedium,
    utmCampaign,
    utmContent,
    utmTerm,
    utmId,
    clickIdType,
    clickIdValue,
    shortCodeParam,
    extraParams,
  };
}

export function extractReferrerDomain(
  rawReferrer: string | null | undefined
): string | null {
  const clean = String(rawReferrer || "").trim();
  if (!clean) return null;
  try {
    const u = new URL(clean);
    return u.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

export function classifyChannelGroup(params: {
  utmSource: string | null;
  utmMedium: string | null;
  referrerDomain: string | null;
  clickIdType: string | null;
  shortCode?: string | null;
}): UtmChannelGroup {
  const src = String(params.utmSource || "").toLowerCase();
  const med = String(params.utmMedium || "").toLowerCase();
  const ref = String(params.referrerDomain || "").toLowerCase();
  const cid = String(params.clickIdType || "").toLowerCase();

  if (
    src.includes("whatsapp") ||
    med.includes("shortlink") ||
    med.includes("whatsapp") ||
    ref.includes("wa.me") ||
    ref.includes("whatsapp.com")
  ) {
    return "WhatsApp";
  }

  if (med === "qr" || src === "qr" || med.includes("offline") || med.includes("expo")) {
    return "QR / Offline";
  }

  if (
    cid === "gclid" ||
    cid === "wbraid" ||
    cid === "gbraid" ||
    cid === "msclkid" ||
    (med && /(cpc|ppc|paidsearch|sem|adwords|search_ad)/.test(med))
  ) {
    return "Paid Search";
  }

  if (
    cid === "fbclid" ||
    cid === "ttclid" ||
    cid === "li_fat_id" ||
    (med && /(paid_social|paidsocial|social_ad|meta_ad|ig_ad)/.test(med)) ||
    (src && /(meta|facebook|instagram|linkedin)/.test(src) && /(cpc|paid|ads)/.test(med))
  ) {
    return "Paid Social";
  }

  if (src === "email" || med === "email" || med === "newsletter") {
    return "Email";
  }

  if (
    src &&
    /(instagram|facebook|fb|youtube|yt|linkedin|twitter|x\.com|pinterest|threads)/.test(src)
  ) {
    return "Organic Social";
  }

  if (
    ref &&
    /(instagram\.com|facebook\.com|l\.instagram\.com|lm\.facebook\.com|m\.facebook\.com|youtube\.com|youtu\.be|linkedin\.com|t\.co|x\.com)/.test(
      ref
    )
  ) {
    return "Organic Social";
  }

  if (
    src &&
    /(google|bing|yahoo|duckduckgo|yandex|baidu)/.test(src)
  ) {
    return "Organic Search";
  }

  if (ref && /(google\.|bing\.com|search\.yahoo\.com|duckduckgo\.com)/.test(ref)) {
    return "Organic Search";
  }

  if (params.shortCode) {
    return "WhatsApp";
  }

  if (ref) {
    return "Referral";
  }

  if (!src && !med && !cid) {
    return "Direct";
  }

  return "Other";
}

export function parseUserAgentDetails(
  rawUa: string | null | undefined
): ParsedUserAgent {
  const ua = String(rawUa || "").trim();
  const lower = ua.toLowerCase();

  let botName: string | null = null;
  if (!ua) {
    botName = null;
  } else if (lower.includes("whatsapp")) {
    // Real WhatsApp mobile clicks use normal Chrome/Safari or WebView, whereas link preview bots identify as WhatsApp/2.x
    if (/whatsapp\/\d/i.test(ua) && !lower.includes("mozilla/5.0")) {
      botName = "WhatsApp Link Preview";
    } else if (/whatsappbot/i.test(ua)) {
      botName = "WhatsApp Link Preview";
    }
  } else if (lower.includes("facebookexternalhit") || lower.includes("facebot")) {
    botName = "Facebook Crawler";
  } else if (lower.includes("googlebot") || lower.includes("adsbot-google")) {
    botName = "Googlebot";
  } else if (lower.includes("bingbot") || lower.includes("bingpreview")) {
    botName = "Bingbot";
  } else if (lower.includes("slackbot")) {
    botName = "Slackbot";
  } else if (lower.includes("telegrambot")) {
    botName = "TelegramBot";
  } else if (lower.includes("twitterbot")) {
    botName = "Twitterbot";
  } else if (lower.includes("linkedinbot")) {
    botName = "LinkedInBot";
  } else if (
    /(bot|crawler|spider|headless|puppeteer|playwright|curl\/|wget\/|python-requests|go-http-client|uptime|pingdom)/i.test(
      lower
    )
  ) {
    botName = "Automated Crawler / Script";
  }

  const isBot = Boolean(botName);

  let deviceType: ParsedUserAgent["deviceType"] = "Desktop";
  if (isBot) {
    deviceType = "Bot";
  } else if (/ipad|tablet|playbook|silk|(android(?!.*mobi))/i.test(ua)) {
    deviceType = "Tablet";
  } else if (
    /mobile|iphone|ipod|android.*mobi|windows phone|blackberry|bb10|opera mini|iemobile/i.test(
      lower
    )
  ) {
    deviceType = "Mobile";
  }

  let osName: ParsedUserAgent["osName"] = "Unknown";
  if (lower.includes("android")) {
    osName = "Android";
  } else if (/iphone|ipad|ipod/i.test(lower)) {
    osName = "iOS";
  } else if (lower.includes("windows")) {
    osName = "Windows";
  } else if (lower.includes("mac os x") || lower.includes("macintosh")) {
    osName = "macOS";
  } else if (lower.includes("linux")) {
    osName = "Linux";
  }

  let browserName: ParsedUserAgent["browserName"] = "Other";
  if (lower.includes("whatsapp") && lower.includes("mozilla/5.0")) {
    browserName = "WhatsApp In-App";
  } else if (lower.includes("instagram")) {
    browserName = "Instagram In-App";
  } else if (lower.includes("fban") || lower.includes("fbav") || lower.includes("fb_iab")) {
    browserName = "Facebook In-App";
  } else if (lower.includes("samsungbrowser")) {
    browserName = "Samsung Internet";
  } else if (lower.includes("edg/") || lower.includes("edga/") || lower.includes("edgios/")) {
    browserName = "Edge";
  } else if (lower.includes("firefox/") || lower.includes("fxios/")) {
    browserName = "Firefox";
  } else if (lower.includes("chrome/") || lower.includes("crios/")) {
    browserName = "Chrome";
  } else if (lower.includes("safari/")) {
    browserName = "Safari";
  }

  return {
    deviceType,
    osName,
    browserName,
    isBot,
    botName,
  };
}

export function extractGeoFromHeaders(headers: Headers): {
  countryCode: string | null;
  regionName: string | null;
  cityName: string | null;
} {
  const countryCode = safeTrimRaw(
    headers.get("cf-ipcountry") ||
      headers.get("x-vercel-ip-country") ||
      headers.get("x-geo-country") ||
      headers.get("cloudfront-viewer-country"),
    8
  );
  const regionName = safeTrimRaw(
    headers.get("x-vercel-ip-country-region") ||
      headers.get("cf-region") ||
      headers.get("x-geo-region"),
    80
  );
  const rawCity =
    headers.get("x-vercel-ip-city") ||
    headers.get("cf-ipcity") ||
    headers.get("x-geo-city") ||
    "";
  let decodedCity = rawCity;
  try {
    decodedCity = decodeURIComponent(rawCity);
  } catch {
    // keep raw
  }
  const cityName = safeTrimRaw(decodedCity, 80);
  return {
    countryCode: countryCode ? countryCode.toUpperCase() : null,
    regionName,
    cityName,
  };
}

export function hashVisitorKey(
  rawIp: string | null | undefined,
  userAgent: string | null | undefined,
  explicitVisitorId?: string | null
): string {
  const cleanVid = String(explicitVisitorId || "").trim();
  if (cleanVid.length >= 6) {
    return crypto
      .createHash("sha256")
      .update(`vid:${cleanVid}`)
      .digest("hex")
      .slice(0, 24);
  }
  const ip = String(rawIp || "0.0.0.0").trim();
  const ua = String(userAgent || "unknown").trim();
  return crypto
    .createHash("sha256")
    .update(`${ip}|${ua}`)
    .digest("hex")
    .slice(0, 24);
}

export function buildStandardizedUtmUrl(params: {
  destinationUrl: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent?: string | null;
  utmTerm?: string | null;
  utmId?: string | null;
}): string {
  const urlObj = new URL(params.destinationUrl.trim());
  const entries: Array<[string, string | null | undefined]> = [
    ["utm_source", params.utmSource],
    ["utm_medium", params.utmMedium],
    ["utm_campaign", params.utmCampaign],
    ["utm_content", params.utmContent],
    ["utm_term", params.utmTerm],
    ["utm_id", params.utmId],
  ];
  for (const [key, val] of entries) {
    const clean = String(val || "").trim();
    if (clean) {
      urlObj.searchParams.set(key, clean);
    } else {
      urlObj.searchParams.delete(key);
    }
  }
  return urlObj.toString();
}

let utmSchemaReady = false;

async function ensureUtmTablesReady(): Promise<void> {
  if (utmSchemaReady) return;
  const mkt = getRawLibSqlClient("marketing");
  await mkt.batch(
    [
      `CREATE TABLE IF NOT EXISTS utm_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL DEFAULT 'PAGE_VIEW',
        brand TEXT NOT NULL DEFAULT 'CLASSIC_CONCEPTS',
        short_code TEXT,
        short_link_id TEXT,
        short_link_title TEXT,
        full_url TEXT NOT NULL,
        host TEXT NOT NULL DEFAULT '',
        pathname TEXT NOT NULL DEFAULT '/',
        product_slug TEXT,
        product_category TEXT,
        utm_source TEXT,
        utm_medium TEXT,
        utm_campaign TEXT,
        utm_content TEXT,
        utm_term TEXT,
        utm_id TEXT,
        click_id_type TEXT,
        click_id_value TEXT,
        extra_params_json TEXT NOT NULL DEFAULT '{}',
        visitor_hash TEXT NOT NULL,
        session_id TEXT NOT NULL,
        is_unique_visitor INTEGER NOT NULL DEFAULT 1,
        is_bot INTEGER NOT NULL DEFAULT 0,
        bot_name TEXT,
        referrer_url TEXT,
        referrer_domain TEXT,
        channel_group TEXT NOT NULL DEFAULT 'Direct',
        device_type TEXT NOT NULL DEFAULT 'Desktop',
        os_name TEXT NOT NULL DEFAULT 'Unknown',
        browser_name TEXT NOT NULL DEFAULT 'Unknown',
        user_agent TEXT,
        viewport_width INTEGER,
        viewport_height INTEGER,
        language TEXT,
        timezone TEXT,
        country_code TEXT,
        region_name TEXT,
        city_name TEXT,
        conversion_value_inr REAL,
        page_title TEXT,
        event_label TEXT,
        duration_ms INTEGER,
        created_by_staff TEXT,
        occurred_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS utm_saved_campaigns (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        brand TEXT NOT NULL DEFAULT 'CLASSIC_CONCEPTS',
        destination_url TEXT NOT NULL,
        final_utm_url TEXT NOT NULL,
        short_code TEXT,
        short_url TEXT,
        utm_source TEXT NOT NULL,
        utm_medium TEXT NOT NULL,
        utm_campaign TEXT NOT NULL,
        utm_content TEXT,
        utm_term TEXT,
        utm_id TEXT,
        notes TEXT DEFAULT '',
        created_by_name TEXT NOT NULL DEFAULT 'Staff',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    ],
    "write"
  );
  utmSchemaReady = true;
}

export async function recordUtmEvent(
  input: RecordUtmEventInput
): Promise<{ id: string; isUniqueVisitor: boolean; isBot: boolean }> {
  await ensureUtmTablesReady();
  const mkt = getRawLibSqlClient("marketing");

  const parsedUrl = parseUtmAndAttributionFromUrl(input.url);
  const fb = input.utmFallback;

  const utmSource = parsedUrl.utmSource || safeTrimLower(fb?.utmSource, 120);
  const utmMedium = parsedUrl.utmMedium || safeTrimLower(fb?.utmMedium, 120);
  const utmCampaign = parsedUrl.utmCampaign || safeTrimLower(fb?.utmCampaign, 160);
  const utmContent = parsedUrl.utmContent || safeTrimLower(fb?.utmContent, 160);
  const utmTerm = parsedUrl.utmTerm || safeTrimLower(fb?.utmTerm, 160);
  const utmId = parsedUrl.utmId || safeTrimRaw(fb?.utmId, 120);
  const clickIdType = parsedUrl.clickIdType || safeTrimLower(fb?.clickIdType, 32);
  const clickIdValue = parsedUrl.clickIdValue || safeTrimRaw(fb?.clickIdValue, 240);

  const shortCode =
    safeTrimRaw(input.shortCode, 24) ||
    parsedUrl.shortCodeParam ||
    safeTrimRaw(fb?.shortCode, 24);

  const explicitBrand = normalizeUtmBrand(input.brand);
  const brand =
    explicitBrand && explicitBrand !== "OTHER"
      ? explicitBrand
      : detectBrandFromUrl(input.url, input.productSlugHint);

  const productMeta = extractProductMetaFromUrl(input.url, input.productSlugHint);
  const eventType = normalizeEventType(input.eventType);
  const uaInfo = parseUserAgentDetails(input.userAgent);
  const referrerDomain = extractReferrerDomain(input.referrer);
  const channelGroup = classifyChannelGroup({
    utmSource,
    utmMedium,
    referrerDomain,
    clickIdType,
    shortCode,
  });

  const visitorHash = hashVisitorKey(input.ip, input.userAgent, input.visitorId);
  const sessionId =
    safeTrimRaw(input.sessionId, 64) ||
    `${visitorHash.slice(0, 12)}_${new Date().toISOString().slice(0, 10)}`;
  const occurredAt = safeTrimRaw(input.occurredAt, 40) || new Date().toISOString();

  const thirtyDaysAgo = new Date(
    Date.parse(occurredAt) - 30 * 24 * 60 * 60 * 1000
  ).toISOString();

  const prevVisitorRes = await mkt.execute({
    sql: `SELECT id FROM utm_events
          WHERE visitor_hash = ?
            AND brand = ?
            AND occurred_at >= ?
          LIMIT 1`,
    args: [visitorHash, brand, thirtyDaysAgo],
  });
  const isUniqueVisitor = prevVisitorRes.rows.length === 0 && !uaInfo.isBot;

  const id = `utm_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

  await mkt.execute({
    sql: `INSERT INTO utm_events (
      id, event_type, brand, short_code, short_link_id, short_link_title,
      full_url, host, pathname, product_slug, product_category,
      utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id,
      click_id_type, click_id_value, extra_params_json,
      visitor_hash, session_id, is_unique_visitor, is_bot, bot_name,
      referrer_url, referrer_domain, channel_group,
      device_type, os_name, browser_name, user_agent,
      viewport_width, viewport_height, language, timezone,
      country_code, region_name, city_name,
      conversion_value_inr, page_title, event_label, duration_ms, created_by_staff,
      occurred_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      eventType,
      brand,
      shortCode,
      safeTrimRaw(input.shortLinkId, 64),
      safeTrimRaw(input.shortLinkTitle, 200),
      String(input.url || "").slice(0, 1500),
      parsedUrl.host,
      parsedUrl.pathname,
      productMeta.productSlug,
      productMeta.productCategory,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      utmTerm,
      utmId,
      clickIdType,
      clickIdValue,
      JSON.stringify(parsedUrl.extraParams),
      visitorHash,
      sessionId,
      isUniqueVisitor ? 1 : 0,
      uaInfo.isBot ? 1 : 0,
      uaInfo.botName,
      safeTrimRaw(input.referrer, 1000),
      referrerDomain,
      channelGroup,
      uaInfo.deviceType,
      uaInfo.osName,
      uaInfo.browserName,
      safeTrimRaw(input.userAgent, 400),
      typeof input.viewportWidth === "number" && Number.isFinite(input.viewportWidth)
        ? Math.round(input.viewportWidth)
        : null,
      typeof input.viewportHeight === "number" && Number.isFinite(input.viewportHeight)
        ? Math.round(input.viewportHeight)
        : null,
      safeTrimRaw(input.language, 32),
      safeTrimRaw(input.timezone, 64),
      safeTrimRaw(input.countryCode, 8),
      safeTrimRaw(input.regionName, 80),
      safeTrimRaw(input.cityName, 80),
      typeof input.conversionValueInr === "number" && Number.isFinite(input.conversionValueInr)
        ? input.conversionValueInr
        : null,
      safeTrimRaw(input.pageTitle, 200),
      safeTrimRaw(input.eventLabel, 200),
      typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
        ? Math.max(0, Math.round(input.durationMs))
        : null,
      safeTrimRaw(input.createdByStaff, 120),
      occurredAt,
    ],
  });

  return { id, isUniqueVisitor, isBot: uaInfo.isBot };
}

function mapSavedCampaignRow(
  r: Record<string, unknown>
): SavedUtmCampaignRecord {
  return {
    id: String(r.id),
    name: String(r.name || ""),
    brand: normalizeUtmBrand(String(r.brand || "")) || "CLASSIC_CONCEPTS",
    destinationUrl: String(r.destination_url || ""),
    finalUtmUrl: String(r.final_utm_url || ""),
    shortCode: r.short_code ? String(r.short_code) : null,
    shortUrl: r.short_url ? String(r.short_url) : null,
    utmSource: String(r.utm_source || ""),
    utmMedium: String(r.utm_medium || ""),
    utmCampaign: String(r.utm_campaign || ""),
    utmContent: r.utm_content ? String(r.utm_content) : null,
    utmTerm: r.utm_term ? String(r.utm_term) : null,
    utmId: r.utm_id ? String(r.utm_id) : null,
    notes: String(r.notes || ""),
    createdByName: String(r.created_by_name || "Staff"),
    createdAt: String(r.created_at || ""),
    updatedAt: String(r.updated_at || ""),
  };
}

export async function listSavedUtmCampaigns(
  brandFilter: UtmBrand | "ALL" = "ALL"
): Promise<SavedUtmCampaignRecord[]> {
  await ensureUtmTablesReady();
  const mkt = getRawLibSqlClient("marketing");
  const normalized =
    brandFilter === "ALL" ? null : normalizeUtmBrand(brandFilter);

  const res = normalized
    ? await mkt.execute({
        sql: `SELECT * FROM utm_saved_campaigns
              WHERE brand = ?
              ORDER BY created_at DESC
              LIMIT 200`,
        args: [normalized],
      })
    : await mkt.execute({
        sql: `SELECT * FROM utm_saved_campaigns
              ORDER BY created_at DESC
              LIMIT 200`,
        args: [],
      });

  return res.rows.map((r) => mapSavedCampaignRow(r as Record<string, unknown>));
}

export async function saveUtmCampaign(input: {
  name: string;
  brand: UtmBrand;
  destinationUrl: string;
  finalUtmUrl: string;
  shortCode?: string | null;
  shortUrl?: string | null;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent?: string | null;
  utmTerm?: string | null;
  utmId?: string | null;
  notes?: string;
  createdByName: string;
}): Promise<SavedUtmCampaignRecord> {
  await ensureUtmTablesReady();
  const mkt = getRawLibSqlClient("marketing");
  const id = `cmp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const nowIso = new Date().toISOString();

  await mkt.execute({
    sql: `INSERT INTO utm_saved_campaigns (
      id, name, brand, destination_url, final_utm_url, short_code, short_url,
      utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id,
      notes, created_by_name, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.name.trim().slice(0, 160),
      input.brand,
      input.destinationUrl.trim().slice(0, 1200),
      input.finalUtmUrl.trim().slice(0, 1500),
      input.shortCode || null,
      input.shortUrl || null,
      input.utmSource.trim().toLowerCase().slice(0, 120),
      input.utmMedium.trim().toLowerCase().slice(0, 120),
      input.utmCampaign.trim().toLowerCase().slice(0, 160),
      input.utmContent ? input.utmContent.trim().toLowerCase().slice(0, 160) : null,
      input.utmTerm ? input.utmTerm.trim().toLowerCase().slice(0, 160) : null,
      input.utmId ? input.utmId.trim().slice(0, 120) : null,
      (input.notes || "").trim().slice(0, 400),
      input.createdByName.trim().slice(0, 120) || "Staff",
      nowIso,
      nowIso,
    ],
  });

  const res = await mkt.execute({
    sql: `SELECT * FROM utm_saved_campaigns WHERE id = ? LIMIT 1`,
    args: [id],
  });
  return mapSavedCampaignRow(res.rows[0] as Record<string, unknown>);
}

export async function deleteSavedUtmCampaign(id: string): Promise<boolean> {
  await ensureUtmTablesReady();
  const mkt = getRawLibSqlClient("marketing");
  const res = await mkt.execute({
    sql: `DELETE FROM utm_saved_campaigns WHERE id = ?`,
    args: [id.trim()],
  });
  return (res.rowsAffected || 0) > 0;
}
