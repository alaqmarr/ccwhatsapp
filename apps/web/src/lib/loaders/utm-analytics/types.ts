import type {
  SavedUtmCampaignRecord,
  UtmBrand,
  UtmChannelGroup,
  UtmEventType,
} from "@cc/database";

export type UtmRangeOption = "24h" | "7d" | "30d" | "90d" | "all";
export type UtmBrandFilter = "ALL" | UtmBrand;

export interface UtmAnalyticsQuery {
  range?: string | null;
  brand?: string | null;
  source?: string | null;
  medium?: string | null;
  campaign?: string | null;
  channel?: string | null;
  device?: string | null;
  eventType?: string | null;
  search?: string | null;
  includeBots?: boolean;
}

export interface UtmSummaryMetrics {
  totalEvents: number;
  shortlinkClicks: number;
  websiteVisits: number;
  productViews: number;
  uniqueVisitors: number;
  conversions: number;
  conversionRatePct: number;
  activeCampaigns: number;
  botPreviewHits: number;
  eventsDeltaPct: number | null;
  visitorsDeltaPct: number | null;
  conversionsDeltaPct: number | null;
}

export interface UtmBrandComparisonItem {
  brand: "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53";
  label: string;
  domain: string;
  events: number;
  shortlinkClicks: number;
  websiteVisits: number;
  productViews: number;
  uniqueVisitors: number;
  conversions: number;
  conversionRatePct: number;
  sharePct: number;
  topCampaign: string | null;
  topProduct: string | null;
}

export interface UtmDailySeriesPoint {
  date: string;
  label: string;
  ccEvents: number;
  ce53Events: number;
  otherEvents: number;
  shortlinkClicks: number;
  websiteVisits: number;
  conversions: number;
}

export interface UtmHourlyIstPoint {
  hour: number;
  label: string;
  events: number;
  conversions: number;
}

export interface UtmCampaignRow {
  campaign: string;
  source: string;
  medium: string;
  brand: string;
  events: number;
  shortlinkClicks: number;
  websiteVisits: number;
  uniqueVisitors: number;
  conversions: number;
  conversionRatePct: number;
}

export interface UtmSourceMediumRow {
  source: string;
  medium: string;
  channel: string;
  events: number;
  uniqueVisitors: number;
  conversions: number;
  conversionRatePct: number;
  ccEvents: number;
  ce53Events: number;
}

export interface UtmChannelRow {
  channel: UtmChannelGroup | string;
  events: number;
  uniqueVisitors: number;
  conversions: number;
  conversionRatePct: number;
  sharePct: number;
}

export interface UtmContentTermRow {
  content: string;
  term: string;
  campaign: string;
  events: number;
  conversions: number;
  conversionRatePct: number;
}

export interface UtmProductRow {
  productSlug: string;
  productCategory: string;
  brand: UtmBrand;
  pathname: string;
  sampleTitle: string;
  events: number;
  shortlinkClicks: number;
  productViews: number;
  uniqueVisitors: number;
  conversions: number;
  conversionRatePct: number;
}

export interface UtmShortLinkPerformanceRow {
  code: string;
  title: string;
  brand: UtmBrand;
  targetUrl: string;
  utmCampaign: string | null;
  createdByName: string;
  totalAllTimeClicks: number;
  periodHumanClicks: number;
  periodBotHits: number;
  conversions: number;
  lastClickedAt: string | null;
}

export interface UtmBreakdownItem {
  label: string;
  events: number;
  sharePct: number;
  conversions: number;
}

export interface UtmReferrerRow {
  domain: string;
  events: number;
  uniqueVisitors: number;
  conversions: number;
}

export interface UtmLocationRow {
  city: string;
  region: string;
  country: string;
  events: number;
  uniqueVisitors: number;
  conversions: number;
}

export interface UtmClickIdRow {
  clickIdType: string;
  events: number;
  conversions: number;
}

export interface UtmEventItem {
  id: string;
  occurredAt: string;
  eventType: UtmEventType | string;
  brand: UtmBrand;
  shortCode: string | null;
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

export interface UtmFilterFacets {
  sources: string[];
  mediums: string[];
  campaigns: string[];
  channels: string[];
  devices: string[];
  eventTypes: string[];
}

export interface UtmAnalyticsPayload {
  generatedAt: string;
  range: UtmRangeOption;
  brandFilter: UtmBrandFilter;
  includeBots: boolean;
  summary: UtmSummaryMetrics;
  brandComparison: UtmBrandComparisonItem[];
  dailySeries: UtmDailySeriesPoint[];
  hourlyIst: UtmHourlyIstPoint[];
  byCampaign: UtmCampaignRow[];
  bySourceMedium: UtmSourceMediumRow[];
  byChannel: UtmChannelRow[];
  byContentTerm: UtmContentTermRow[];
  byProduct: UtmProductRow[];
  byShortLink: UtmShortLinkPerformanceRow[];
  byDevice: UtmBreakdownItem[];
  byBrowser: UtmBreakdownItem[];
  byOs: UtmBreakdownItem[];
  byReferrer: UtmReferrerRow[];
  byLocation: UtmLocationRow[];
  byClickId: UtmClickIdRow[];
  facets: UtmFilterFacets;
  recentEvents: UtmEventItem[];
  savedCampaigns: SavedUtmCampaignRecord[];
}
