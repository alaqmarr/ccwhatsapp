import { formatInTimeZone } from "date-fns-tz";
import {
  CONVERSION_EVENT_TYPES,
  detectBrandFromUrl,
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  listSavedUtmCampaigns,
  normalizeUtmBrand,
  type UtmBrand,
  type UtmEventType,
} from "@cc/database";
import { listCustomAdminLinks } from "@cc/storage";
import {
  APP_TIMEZONE,
  formatHourLabel,
  toIstDateKey,
  toIstHour,
} from "@/lib/loaders/analytics/time-utils";
import type {
  UtmAnalyticsPayload,
  UtmAnalyticsQuery,
  UtmBrandComparisonItem,
  UtmBrandFilter,
  UtmBreakdownItem,
  UtmCampaignRow,
  UtmChannelRow,
  UtmClickIdRow,
  UtmContentTermRow,
  UtmDailySeriesPoint,
  UtmEventItem,
  UtmHourlyIstPoint,
  UtmLocationRow,
  UtmProductRow,
  UtmRangeOption,
  UtmReferrerRow,
  UtmShortLinkPerformanceRow,
  UtmSourceMediumRow,
} from "./types";

interface NormalizedRow {
  id: string;
  occurredAt: string;
  eventType: string;
  brand: UtmBrand;
  shortCode: string | null;
  shortLinkId: string | null;
  shortLinkTitle: string | null;
  fullUrl: string;
  host: string;
  pathname: string;
  productSlug: string | null;
  productCategory: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  utmId: string | null;
  clickIdType: string | null;
  clickIdValue: string | null;
  extraParams: Record<string, string>;
  visitorHash: string;
  sessionId: string;
  isUniqueVisitor: boolean;
  isBot: boolean;
  botName: string | null;
  referrerDomain: string | null;
  channelGroup: string;
  deviceType: string;
  osName: string;
  browserName: string;
  cityName: string | null;
  regionName: string | null;
  countryCode: string | null;
  eventLabel: string | null;
  pageTitle: string | null;
  conversionValueInr: number | null;
}

function resolveRangeWindow(rawRange?: string | null): {
  range: UtmRangeOption;
  cutoffIso: string;
  prevCutoffIso: string | null;
  daysSpan: number;
  nowMs: number;
} {
  const lower = String(rawRange || "30d").trim().toLowerCase();
  const nowMs = Date.now();

  if (lower === "24h" || lower === "1d") {
    return {
      range: "24h",
      cutoffIso: new Date(nowMs - 24 * 60 * 60 * 1000).toISOString(),
      prevCutoffIso: new Date(nowMs - 48 * 60 * 60 * 1000).toISOString(),
      daysSpan: 1,
      nowMs,
    };
  }
  if (lower === "7d") {
    return {
      range: "7d",
      cutoffIso: new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString(),
      prevCutoffIso: new Date(nowMs - 14 * 24 * 60 * 60 * 1000).toISOString(),
      daysSpan: 7,
      nowMs,
    };
  }
  if (lower === "90d") {
    return {
      range: "90d",
      cutoffIso: new Date(nowMs - 90 * 24 * 60 * 60 * 1000).toISOString(),
      prevCutoffIso: new Date(nowMs - 180 * 24 * 60 * 60 * 1000).toISOString(),
      daysSpan: 90,
      nowMs,
    };
  }
  if (lower === "all") {
    return {
      range: "all",
      cutoffIso: "1970-01-01T00:00:00.000Z",
      prevCutoffIso: null,
      daysSpan: 30,
      nowMs,
    };
  }

  return {
    range: "30d",
    cutoffIso: new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString(),
    prevCutoffIso: new Date(nowMs - 60 * 24 * 60 * 60 * 1000).toISOString(),
    daysSpan: 30,
    nowMs,
  };
}

function parseExtraParams(raw: unknown): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(String(raw));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // ignore malformed json
  }
  return {};
}

function mapRawRow(r: Record<string, unknown>): NormalizedRow {
  const brand =
    normalizeUtmBrand(String(r.brand || "")) ||
    detectBrandFromUrl(String(r.full_url || ""));
  return {
    id: String(r.id),
    occurredAt: String(r.occurred_at || ""),
    eventType: String(r.event_type || "PAGE_VIEW"),
    brand,
    shortCode: r.short_code ? String(r.short_code) : null,
    shortLinkId: r.short_link_id ? String(r.short_link_id) : null,
    shortLinkTitle: r.short_link_title ? String(r.short_link_title) : null,
    fullUrl: String(r.full_url || ""),
    host: String(r.host || ""),
    pathname: String(r.pathname || "/"),
    productSlug: r.product_slug ? String(r.product_slug) : null,
    productCategory: r.product_category ? String(r.product_category) : null,
    utmSource: r.utm_source ? String(r.utm_source) : null,
    utmMedium: r.utm_medium ? String(r.utm_medium) : null,
    utmCampaign: r.utm_campaign ? String(r.utm_campaign) : null,
    utmContent: r.utm_content ? String(r.utm_content) : null,
    utmTerm: r.utm_term ? String(r.utm_term) : null,
    utmId: r.utm_id ? String(r.utm_id) : null,
    clickIdType: r.click_id_type ? String(r.click_id_type) : null,
    clickIdValue: r.click_id_value ? String(r.click_id_value) : null,
    extraParams: parseExtraParams(r.extra_params_json),
    visitorHash: String(r.visitor_hash || ""),
    sessionId: String(r.session_id || ""),
    isUniqueVisitor: Number(r.is_unique_visitor || 0) === 1,
    isBot: Number(r.is_bot || 0) === 1,
    botName: r.bot_name ? String(r.bot_name) : null,
    referrerDomain: r.referrer_domain ? String(r.referrer_domain) : null,
    channelGroup: String(r.channel_group || "Direct"),
    deviceType: String(r.device_type || "Desktop"),
    osName: String(r.os_name || "Unknown"),
    browserName: String(r.browser_name || "Unknown"),
    cityName: r.city_name ? String(r.city_name) : null,
    regionName: r.region_name ? String(r.region_name) : null,
    countryCode: r.country_code ? String(r.country_code) : null,
    eventLabel: r.event_label ? String(r.event_label) : null,
    pageTitle: r.page_title ? String(r.page_title) : null,
    conversionValueInr:
      r.conversion_value_inr !== null && r.conversion_value_inr !== undefined
        ? Number(r.conversion_value_inr)
        : null,
  };
}

function isConversionEvent(eventType: string): boolean {
  return CONVERSION_EVENT_TYPES.has(eventType.toUpperCase() as UtmEventType);
}

function pct(part: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

function deltaPct(curr: number, prev: number | null): number | null {
  if (prev === null || prev <= 0) return null;
  return Math.round(((curr - prev) / prev) * 100);
}

function matchesNonBotFilters(
  row: NormalizedRow,
  filters: {
    brandFilter: UtmBrandFilter;
    source: string;
    medium: string;
    campaign: string;
    channel: string;
    device: string;
    eventType: string;
    search: string;
  }
): boolean {
  if (filters.brandFilter !== "ALL" && row.brand !== filters.brandFilter) {
    return false;
  }
  if (filters.source && (row.utmSource || "(direct)") !== filters.source) {
    return false;
  }
  if (filters.medium && (row.utmMedium || "(none)") !== filters.medium) {
    return false;
  }
  if (filters.campaign && (row.utmCampaign || "(untagged)") !== filters.campaign) {
    return false;
  }
  if (filters.channel && row.channelGroup !== filters.channel) {
    return false;
  }
  if (filters.device && row.deviceType !== filters.device) {
    return false;
  }
  if (filters.eventType && row.eventType !== filters.eventType) {
    return false;
  }
  if (filters.search) {
    const hay = [
      row.shortCode,
      row.shortLinkTitle,
      row.fullUrl,
      row.pathname,
      row.productSlug,
      row.utmSource,
      row.utmMedium,
      row.utmCampaign,
      row.utmContent,
      row.utmTerm,
      row.utmId,
      row.clickIdType,
      row.clickIdValue,
      row.referrerDomain,
      row.cityName,
      row.regionName,
      row.pageTitle,
      row.eventLabel,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!hay.includes(filters.search)) return false;
  }
  return true;
}

export async function loadUtmAnalyticsPayload(
  query: UtmAnalyticsQuery = {}
): Promise<UtmAnalyticsPayload> {
  await ensureDatabasesBootstrapped();
  const mkt = getRawLibSqlClient("marketing");

  const { range, cutoffIso, prevCutoffIso, daysSpan, nowMs } = resolveRangeWindow(
    query.range
  );
  const rawBrand = String(query.brand || "ALL").trim().toUpperCase();
  const brandFilter: UtmBrandFilter =
    rawBrand === "ALL"
      ? "ALL"
      : normalizeUtmBrand(rawBrand) || "ALL";
  const includeBots = Boolean(query.includeBots);

  const filterState = {
    brandFilter,
    source: String(query.source || "").trim().toLowerCase(),
    medium: String(query.medium || "").trim().toLowerCase(),
    campaign: String(query.campaign || "").trim().toLowerCase(),
    channel: String(query.channel || "").trim(),
    device: String(query.device || "").trim(),
    eventType: String(query.eventType || "").trim().toUpperCase(),
    search: String(query.search || "").trim().toLowerCase(),
  };

  const fetchSinceIso = prevCutoffIso || cutoffIso;

  const [eventsRes, shortLinks, savedCampaigns] = await Promise.all([
    mkt
      .execute({
        sql: `SELECT * FROM utm_events
              WHERE occurred_at >= ?
              ORDER BY occurred_at DESC
              LIMIT 15000`,
        args: [fetchSinceIso],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] })),
    listCustomAdminLinks().catch(() => []),
    listSavedUtmCampaigns(brandFilter === "ALL" ? "ALL" : brandFilter).catch(
      () => []
    ),
  ]);

  const allRows = eventsRes.rows.map((r) => mapRawRow(r as Record<string, unknown>));
  const currentPeriodRows = allRows.filter((r) => r.occurredAt >= cutoffIso);
  const prevPeriodRows = prevCutoffIso
    ? allRows.filter(
        (r) => r.occurredAt >= prevCutoffIso && r.occurredAt < cutoffIso
      )
    : [];

  // Distinct facet options from current period non-bot (or all if includeBots) rows matching brand
  const facetBase = currentPeriodRows.filter(
    (r) =>
      (includeBots || !r.isBot) &&
      (brandFilter === "ALL" || r.brand === brandFilter)
  );
  const sourcesSet = new Set<string>();
  const mediumsSet = new Set<string>();
  const campaignsSet = new Set<string>();
  const channelsSet = new Set<string>();
  const devicesSet = new Set<string>();
  const eventTypesSet = new Set<string>();

  for (const r of facetBase) {
    sourcesSet.add(r.utmSource || "(direct)");
    mediumsSet.add(r.utmMedium || "(none)");
    campaignsSet.add(r.utmCampaign || "(untagged)");
    channelsSet.add(r.channelGroup);
    devicesSet.add(r.deviceType);
    eventTypesSet.add(r.eventType);
  }

  const matchedWithBots = currentPeriodRows.filter((r) =>
    matchesNonBotFilters(r, filterState)
  );
  const botPreviewHits = matchedWithBots.filter((r) => r.isBot).length;
  const rows = includeBots
    ? matchedWithBots
    : matchedWithBots.filter((r) => !r.isBot);

  const prevRows = prevPeriodRows.filter(
    (r) =>
      (includeBots || !r.isBot) && matchesNonBotFilters(r, filterState)
  );

  // Summary metrics
  const uniqueVisitorSet = new Set<string>();
  const campaignSet = new Set<string>();
  let shortlinkClicks = 0;
  let websiteVisits = 0;
  let productViews = 0;
  let conversions = 0;

  for (const r of rows) {
    if (r.visitorHash) uniqueVisitorSet.add(r.visitorHash);
    if (r.utmCampaign) campaignSet.add(r.utmCampaign);
    if (r.eventType === "SHORTLINK_CLICK") shortlinkClicks += 1;
    if (r.eventType === "PAGE_VIEW" || r.eventType === "PRODUCT_VIEW") {
      websiteVisits += 1;
    }
    if (r.eventType === "PRODUCT_VIEW") productViews += 1;
    if (isConversionEvent(r.eventType)) conversions += 1;
  }

  const prevUniqueSet = new Set<string>();
  let prevConversions = 0;
  for (const r of prevRows) {
    if (r.visitorHash) prevUniqueSet.add(r.visitorHash);
    if (isConversionEvent(r.eventType)) prevConversions += 1;
  }

  const denominator = Math.max(websiteVisits, shortlinkClicks, rows.length);

  const summary = {
    totalEvents: rows.length,
    shortlinkClicks,
    websiteVisits,
    productViews,
    uniqueVisitors: uniqueVisitorSet.size,
    conversions,
    conversionRatePct: pct(conversions, denominator),
    activeCampaigns: campaignSet.size,
    botPreviewHits,
    eventsDeltaPct: prevCutoffIso ? deltaPct(rows.length, prevRows.length) : null,
    visitorsDeltaPct: prevCutoffIso
      ? deltaPct(uniqueVisitorSet.size, prevUniqueSet.size)
      : null,
    conversionsDeltaPct: prevCutoffIso
      ? deltaPct(conversions, prevConversions)
      : null,
  };

  // Side-by-side CC vs CE53 comparison (respects non-brand filters so user can compare fairly)
  const noBrandFilter = { ...filterState, brandFilter: "ALL" as UtmBrandFilter };
  const rowsAllBrands = currentPeriodRows.filter(
    (r) =>
      (includeBots || !r.isBot) && matchesNonBotFilters(r, noBrandFilter)
  );
  const ccCeTotal = rowsAllBrands.filter(
    (r) => r.brand === "CLASSIC_CONCEPTS" || r.brand === "CLASSIC_EDGE_53"
  ).length;

  const brandDefs: Array<{
    brand: "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53";
    label: string;
    domain: string;
  }> = [
    {
      brand: "CLASSIC_CONCEPTS",
      label: "Classic Concepts",
      domain: "classicconcepts.in",
    },
    {
      brand: "CLASSIC_EDGE_53",
      label: "Classic Edge 53",
      domain: "classicedge53.com",
    },
  ];

  const brandComparison: UtmBrandComparisonItem[] = brandDefs.map((def) => {
    const bRows = rowsAllBrands.filter((r) => r.brand === def.brand);
    const bVisitors = new Set<string>();
    const campCounts = new Map<string, number>();
    const prodCounts = new Map<string, number>();
    let bShort = 0;
    let bVisits = 0;
    let bProdViews = 0;
    let bConv = 0;

    for (const r of bRows) {
      if (r.visitorHash) bVisitors.add(r.visitorHash);
      if (r.eventType === "SHORTLINK_CLICK") bShort += 1;
      if (r.eventType === "PAGE_VIEW" || r.eventType === "PRODUCT_VIEW") {
        bVisits += 1;
      }
      if (r.eventType === "PRODUCT_VIEW") bProdViews += 1;
      if (isConversionEvent(r.eventType)) bConv += 1;
      if (r.utmCampaign) {
        campCounts.set(r.utmCampaign, (campCounts.get(r.utmCampaign) || 0) + 1);
      }
      if (r.productSlug) {
        prodCounts.set(r.productSlug, (prodCounts.get(r.productSlug) || 0) + 1);
      }
    }

    const topCampaign =
      Array.from(campCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ||
      null;
    const topProduct =
      Array.from(prodCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ||
      null;

    return {
      brand: def.brand,
      label: def.label,
      domain: def.domain,
      events: bRows.length,
      shortlinkClicks: bShort,
      websiteVisits: bVisits,
      productViews: bProdViews,
      uniqueVisitors: bVisitors.size,
      conversions: bConv,
      conversionRatePct: pct(bConv, Math.max(bVisits, bShort, bRows.length)),
      sharePct: pct(bRows.length, ccCeTotal),
      topCampaign,
      topProduct,
    };
  });

  // Daily IST series (up to 30 days)
  const chartDays = Math.min(Math.max(daysSpan, 1), 30);
  const dailyMap = new Map<string, UtmDailySeriesPoint>();
  for (let i = chartDays - 1; i >= 0; i--) {
    const d = new Date(nowMs - i * 24 * 60 * 60 * 1000);
    const key = formatInTimeZone(d, APP_TIMEZONE, "yyyy-MM-dd");
    const label = formatInTimeZone(d, APP_TIMEZONE, "dd MMM");
    dailyMap.set(key, {
      date: key,
      label,
      ccEvents: 0,
      ce53Events: 0,
      otherEvents: 0,
      shortlinkClicks: 0,
      websiteVisits: 0,
      conversions: 0,
    });
  }

  const hourlyIst: UtmHourlyIstPoint[] = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    label: formatHourLabel(h),
    events: 0,
    conversions: 0,
  }));

  for (const r of rows) {
    const dKey = toIstDateKey(r.occurredAt);
    const pt = dailyMap.get(dKey);
    if (pt) {
      if (r.brand === "CLASSIC_CONCEPTS") pt.ccEvents += 1;
      else if (r.brand === "CLASSIC_EDGE_53") pt.ce53Events += 1;
      else pt.otherEvents += 1;

      if (r.eventType === "SHORTLINK_CLICK") pt.shortlinkClicks += 1;
      if (r.eventType === "PAGE_VIEW" || r.eventType === "PRODUCT_VIEW") {
        pt.websiteVisits += 1;
      }
      if (isConversionEvent(r.eventType)) pt.conversions += 1;
    }

    const hr = toIstHour(r.occurredAt);
    if (hr !== null && hourlyIst[hr]) {
      hourlyIst[hr].events += 1;
      if (isConversionEvent(r.eventType)) {
        hourlyIst[hr].conversions += 1;
      }
    }
  }

  // Aggregation maps
  const campaignAcc = new Map<
    string,
    {
      campaign: string;
      source: string;
      medium: string;
      brand: string;
      events: number;
      shortlinkClicks: number;
      websiteVisits: number;
      visitors: Set<string>;
      conversions: number;
    }
  >();

  const sourceMediumAcc = new Map<
    string,
    {
      source: string;
      medium: string;
      channel: string;
      events: number;
      visitors: Set<string>;
      conversions: number;
      ccEvents: number;
      ce53Events: number;
    }
  >();

  const channelAcc = new Map<
    string,
    { channel: string; events: number; visitors: Set<string>; conversions: number }
  >();

  const contentTermAcc = new Map<
    string,
    {
      content: string;
      term: string;
      campaign: string;
      events: number;
      conversions: number;
    }
  >();

  const productAcc = new Map<
    string,
    {
      productSlug: string;
      productCategory: string;
      brand: UtmBrand;
      pathname: string;
      sampleTitle: string;
      events: number;
      shortlinkClicks: number;
      productViews: number;
      visitors: Set<string>;
      conversions: number;
    }
  >();

  const deviceAcc = new Map<string, { events: number; conversions: number }>();
  const browserAcc = new Map<string, { events: number; conversions: number }>();
  const osAcc = new Map<string, { events: number; conversions: number }>();
  const referrerAcc = new Map<
    string,
    { domain: string; events: number; visitors: Set<string>; conversions: number }
  >();
  const locationAcc = new Map<
    string,
    {
      city: string;
      region: string;
      country: string;
      events: number;
      visitors: Set<string>;
      conversions: number;
    }
  >();
  const clickIdAcc = new Map<string, { events: number; conversions: number }>();

  const linkStatsByCode = new Map<
    string,
    { humanClicks: number; botHits: number; conversions: number }
  >();

  // Track short link bot hits too so shortlink leaderboard is complete
  for (const r of matchedWithBots) {
    if (!r.shortCode) continue;
    const codeKey = r.shortCode.toLowerCase();
    const cur = linkStatsByCode.get(codeKey) || {
      humanClicks: 0,
      botHits: 0,
      conversions: 0,
    };
    if (r.isBot) {
      cur.botHits += 1;
    } else if (r.eventType === "SHORTLINK_CLICK") {
      cur.humanClicks += 1;
    } else if (isConversionEvent(r.eventType)) {
      cur.conversions += 1;
    }
    linkStatsByCode.set(codeKey, cur);
  }

  for (const r of rows) {
    const isConv = isConversionEvent(r.eventType);
    const src = r.utmSource || "(direct)";
    const med = r.utmMedium || "(none)";
    const camp = r.utmCampaign || "(untagged)";

    // Campaign
    const cKey = `${camp}|${src}|${med}|${r.brand}`;
    const cEntry = campaignAcc.get(cKey) || {
      campaign: camp,
      source: src,
      medium: med,
      brand: r.brand,
      events: 0,
      shortlinkClicks: 0,
      websiteVisits: 0,
      visitors: new Set<string>(),
      conversions: 0,
    };
    cEntry.events += 1;
    if (r.eventType === "SHORTLINK_CLICK") cEntry.shortlinkClicks += 1;
    if (r.eventType === "PAGE_VIEW" || r.eventType === "PRODUCT_VIEW") {
      cEntry.websiteVisits += 1;
    }
    if (r.visitorHash) cEntry.visitors.add(r.visitorHash);
    if (isConv) cEntry.conversions += 1;
    campaignAcc.set(cKey, cEntry);

    // Source / Medium
    const smKey = `${src}|${med}|${r.channelGroup}`;
    const smEntry = sourceMediumAcc.get(smKey) || {
      source: src,
      medium: med,
      channel: r.channelGroup,
      events: 0,
      visitors: new Set<string>(),
      conversions: 0,
      ccEvents: 0,
      ce53Events: 0,
    };
    smEntry.events += 1;
    if (r.visitorHash) smEntry.visitors.add(r.visitorHash);
    if (isConv) smEntry.conversions += 1;
    if (r.brand === "CLASSIC_CONCEPTS") smEntry.ccEvents += 1;
    if (r.brand === "CLASSIC_EDGE_53") smEntry.ce53Events += 1;
    sourceMediumAcc.set(smKey, smEntry);

    // Channel
    const chEntry = channelAcc.get(r.channelGroup) || {
      channel: r.channelGroup,
      events: 0,
      visitors: new Set<string>(),
      conversions: 0,
    };
    chEntry.events += 1;
    if (r.visitorHash) chEntry.visitors.add(r.visitorHash);
    if (isConv) chEntry.conversions += 1;
    channelAcc.set(r.channelGroup, chEntry);

    // Content & Term
    if (r.utmContent || r.utmTerm) {
      const ctContent = r.utmContent || "(not set)";
      const ctTerm = r.utmTerm || "(not set)";
      const ctKey = `${ctContent}|${ctTerm}|${camp}`;
      const ctEntry = contentTermAcc.get(ctKey) || {
        content: ctContent,
        term: ctTerm,
        campaign: camp,
        events: 0,
        conversions: 0,
      };
      ctEntry.events += 1;
      if (isConv) ctEntry.conversions += 1;
      contentTermAcc.set(ctKey, ctEntry);
    }

    // Product / Page
    const prodSlug = r.productSlug || r.pathname || "/";
    const pKey = `${r.brand}|${prodSlug}`;
    const pEntry = productAcc.get(pKey) || {
      productSlug: r.productSlug || r.pathname || "/",
      productCategory: r.productCategory || "Website Page",
      brand: r.brand,
      pathname: r.pathname || "/",
      sampleTitle:
        r.shortLinkTitle || r.pageTitle || r.productSlug || r.pathname || "/",
      events: 0,
      shortlinkClicks: 0,
      productViews: 0,
      visitors: new Set<string>(),
      conversions: 0,
    };
    pEntry.events += 1;
    if (r.eventType === "SHORTLINK_CLICK") pEntry.shortlinkClicks += 1;
    if (r.eventType === "PRODUCT_VIEW") pEntry.productViews += 1;
    if (r.visitorHash) pEntry.visitors.add(r.visitorHash);
    if (isConv) pEntry.conversions += 1;
    if (
      r.shortLinkTitle &&
      pEntry.sampleTitle === (pEntry.productSlug || pEntry.pathname)
    ) {
      pEntry.sampleTitle = r.shortLinkTitle;
    }
    productAcc.set(pKey, pEntry);

    // Device / Browser / OS
    const dItem = deviceAcc.get(r.deviceType) || { events: 0, conversions: 0 };
    dItem.events += 1;
    if (isConv) dItem.conversions += 1;
    deviceAcc.set(r.deviceType, dItem);

    const bItem = browserAcc.get(r.browserName) || { events: 0, conversions: 0 };
    bItem.events += 1;
    if (isConv) bItem.conversions += 1;
    browserAcc.set(r.browserName, bItem);

    const oItem = osAcc.get(r.osName) || { events: 0, conversions: 0 };
    oItem.events += 1;
    if (isConv) oItem.conversions += 1;
    osAcc.set(r.osName, oItem);

    // Referrer
    const refDom = r.referrerDomain || "Direct / None";
    const rItem = referrerAcc.get(refDom) || {
      domain: refDom,
      events: 0,
      visitors: new Set<string>(),
      conversions: 0,
    };
    rItem.events += 1;
    if (r.visitorHash) rItem.visitors.add(r.visitorHash);
    if (isConv) rItem.conversions += 1;
    referrerAcc.set(refDom, rItem);

    // Location
    const city = r.cityName || "Unknown City";
    const region = r.regionName || "";
    const country = r.countryCode || "Unknown";
    const locKey = `${city}|${region}|${country}`;
    const locItem = locationAcc.get(locKey) || {
      city,
      region,
      country,
      events: 0,
      visitors: new Set<string>(),
      conversions: 0,
    };
    locItem.events += 1;
    if (r.visitorHash) locItem.visitors.add(r.visitorHash);
    if (isConv) locItem.conversions += 1;
    locationAcc.set(locKey, locItem);

    // Click ID
    if (r.clickIdType) {
      const cidItem = clickIdAcc.get(r.clickIdType) || {
        events: 0,
        conversions: 0,
      };
      cidItem.events += 1;
      if (isConv) cidItem.conversions += 1;
      clickIdAcc.set(r.clickIdType, cidItem);
    }
  }

  const byCampaign: UtmCampaignRow[] = Array.from(campaignAcc.values())
    .map((c) => ({
      campaign: c.campaign,
      source: c.source,
      medium: c.medium,
      brand: c.brand,
      events: c.events,
      shortlinkClicks: c.shortlinkClicks,
      websiteVisits: c.websiteVisits,
      uniqueVisitors: c.visitors.size,
      conversions: c.conversions,
      conversionRatePct: pct(c.conversions, c.events),
    }))
    .sort((a, b) => b.events - a.events)
    .slice(0, 60);

  const bySourceMedium: UtmSourceMediumRow[] = Array.from(
    sourceMediumAcc.values()
  )
    .map((s) => ({
      source: s.source,
      medium: s.medium,
      channel: s.channel,
      events: s.events,
      uniqueVisitors: s.visitors.size,
      conversions: s.conversions,
      conversionRatePct: pct(s.conversions, s.events),
      ccEvents: s.ccEvents,
      ce53Events: s.ce53Events,
    }))
    .sort((a, b) => b.events - a.events)
    .slice(0, 40);

  const byChannel: UtmChannelRow[] = Array.from(channelAcc.values())
    .map((ch) => ({
      channel: ch.channel,
      events: ch.events,
      uniqueVisitors: ch.visitors.size,
      conversions: ch.conversions,
      conversionRatePct: pct(ch.conversions, ch.events),
      sharePct: pct(ch.events, rows.length),
    }))
    .sort((a, b) => b.events - a.events);

  const byContentTerm: UtmContentTermRow[] = Array.from(
    contentTermAcc.values()
  )
    .map((ct) => ({
      content: ct.content,
      term: ct.term,
      campaign: ct.campaign,
      events: ct.events,
      conversions: ct.conversions,
      conversionRatePct: pct(ct.conversions, ct.events),
    }))
    .sort((a, b) => b.events - a.events)
    .slice(0, 50);

  const byProduct: UtmProductRow[] = Array.from(productAcc.values())
    .map((p) => ({
      productSlug: p.productSlug,
      productCategory: p.productCategory,
      brand: p.brand,
      pathname: p.pathname,
      sampleTitle: p.sampleTitle,
      events: p.events,
      shortlinkClicks: p.shortlinkClicks,
      productViews: p.productViews,
      uniqueVisitors: p.visitors.size,
      conversions: p.conversions,
      conversionRatePct: pct(p.conversions, p.events),
    }))
    .sort((a, b) => b.events - a.events)
    .slice(0, 60);

  const byShortLink: UtmShortLinkPerformanceRow[] = shortLinks
    .map((lnk) => {
      const linkBrand = detectBrandFromUrl(lnk.targetUrl, lnk.productSlug);
      const stats = linkStatsByCode.get(lnk.code.toLowerCase()) || {
        humanClicks: 0,
        botHits: 0,
        conversions: 0,
      };
      return {
        code: lnk.code,
        title: lnk.title,
        brand: linkBrand,
        targetUrl: lnk.targetUrl,
        utmCampaign: lnk.utmCampaign,
        createdByName: lnk.createdByName,
        totalAllTimeClicks: lnk.clicksCount,
        periodHumanClicks: stats.humanClicks,
        periodBotHits: stats.botHits,
        conversions: stats.conversions,
        lastClickedAt: lnk.lastClickedAt,
      };
    })
    .filter((lnk) => brandFilter === "ALL" || lnk.brand === brandFilter)
    .filter((lnk) => {
      if (!filterState.search) return true;
      return `${lnk.code} ${lnk.title} ${lnk.targetUrl} ${lnk.utmCampaign || ""}`
        .toLowerCase()
        .includes(filterState.search);
    })
    .sort(
      (a, b) =>
        b.periodHumanClicks +
        b.totalAllTimeClicks -
        (a.periodHumanClicks + a.totalAllTimeClicks)
    )
    .slice(0, 100);

  const toBreakdownList = (
    map: Map<string, { events: number; conversions: number }>
  ): UtmBreakdownItem[] =>
    Array.from(map.entries())
      .map(([label, item]) => ({
        label,
        events: item.events,
        sharePct: pct(item.events, rows.length),
        conversions: item.conversions,
      }))
      .sort((a, b) => b.events - a.events);

  const byReferrer: UtmReferrerRow[] = Array.from(referrerAcc.values())
    .map((r) => ({
      domain: r.domain,
      events: r.events,
      uniqueVisitors: r.visitors.size,
      conversions: r.conversions,
    }))
    .sort((a, b) => b.events - a.events)
    .slice(0, 30);

  const byLocation: UtmLocationRow[] = Array.from(locationAcc.values())
    .map((l) => ({
      city: l.city,
      region: l.region,
      country: l.country,
      events: l.events,
      uniqueVisitors: l.visitors.size,
      conversions: l.conversions,
    }))
    .sort((a, b) => b.events - a.events)
    .slice(0, 30);

  const byClickId: UtmClickIdRow[] = Array.from(clickIdAcc.entries())
    .map(([clickIdType, v]) => ({
      clickIdType,
      events: v.events,
      conversions: v.conversions,
    }))
    .sort((a, b) => b.events - a.events);

  const recentEvents: UtmEventItem[] = rows.slice(0, 150).map((r) => ({
    id: r.id,
    occurredAt: r.occurredAt,
    eventType: r.eventType,
    brand: r.brand,
    shortCode: r.shortCode,
    shortLinkTitle: r.shortLinkTitle,
    fullUrl: r.fullUrl,
    host: r.host,
    pathname: r.pathname,
    productSlug: r.productSlug,
    productCategory: r.productCategory,
    utmSource: r.utmSource,
    utmMedium: r.utmMedium,
    utmCampaign: r.utmCampaign,
    utmContent: r.utmContent,
    utmTerm: r.utmTerm,
    utmId: r.utmId,
    clickIdType: r.clickIdType,
    clickIdValue: r.clickIdValue,
    extraParams: r.extraParams,
    visitorHash: r.visitorHash,
    isUniqueVisitor: r.isUniqueVisitor,
    isBot: r.isBot,
    botName: r.botName,
    referrerDomain: r.referrerDomain,
    channelGroup: r.channelGroup,
    deviceType: r.deviceType,
    osName: r.osName,
    browserName: r.browserName,
    cityName: r.cityName,
    regionName: r.regionName,
    countryCode: r.countryCode,
    eventLabel: r.eventLabel,
    pageTitle: r.pageTitle,
    conversionValueInr: r.conversionValueInr,
  }));

  return {
    generatedAt: new Date(nowMs).toISOString(),
    range,
    brandFilter,
    includeBots,
    summary,
    brandComparison,
    dailySeries: Array.from(dailyMap.values()),
    hourlyIst,
    byCampaign,
    bySourceMedium,
    byChannel,
    byContentTerm,
    byProduct,
    byShortLink,
    byDevice: toBreakdownList(deviceAcc),
    byBrowser: toBreakdownList(browserAcc),
    byOs: toBreakdownList(osAcc),
    byReferrer,
    byLocation,
    byClickId,
    facets: {
      sources: Array.from(sourcesSet).sort(),
      mediums: Array.from(mediumsSet).sort(),
      campaigns: Array.from(campaignsSet).sort(),
      channels: Array.from(channelsSet).sort(),
      devices: Array.from(devicesSet).sort(),
      eventTypes: Array.from(eventTypesSet).sort(),
    },
    recentEvents,
    savedCampaigns,
  };
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? "");
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function formatUtmEventsCsv(events: UtmEventItem[]): string {
  const header = [
    "Occurred (UTC)",
    "Brand",
    "Event Type",
    "Channel",
    "UTM Source",
    "UTM Medium",
    "UTM Campaign",
    "UTM Content",
    "UTM Term",
    "UTM ID",
    "Click ID Type",
    "Click ID Value",
    "Short Code",
    "Product Slug",
    "Product Category",
    "Path",
    "Full URL",
    "Referrer",
    "Device",
    "OS",
    "Browser",
    "City",
    "Region",
    "Country",
    "Visitor Type",
    "Bot Name",
  ].join(",");

  const lines = events.map((e) =>
    [
      e.occurredAt,
      e.brand,
      e.eventType,
      e.channelGroup,
      e.utmSource || "",
      e.utmMedium || "",
      e.utmCampaign || "",
      e.utmContent || "",
      e.utmTerm || "",
      e.utmId || "",
      e.clickIdType || "",
      e.clickIdValue || "",
      e.shortCode || "",
      e.productSlug || "",
      e.productCategory || "",
      e.pathname,
      e.fullUrl,
      e.referrerDomain || "",
      e.deviceType,
      e.osName,
      e.browserName,
      e.cityName || "",
      e.regionName || "",
      e.countryCode || "",
      e.isBot ? "Bot/Preview" : e.isUniqueVisitor ? "Unique" : "Returning",
      e.botName || "",
    ]
      .map(escapeCsvCell)
      .join(",")
  );

  return [header, ...lines].join("\r\n");
}
