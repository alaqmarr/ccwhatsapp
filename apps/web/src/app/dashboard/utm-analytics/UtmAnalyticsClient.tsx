"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  Download,
  Globe,
  Link2,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  TrendingUp,
  Users,
} from "lucide-react";
import type { UserRole } from "@cc/rbac";
import { hasPermission } from "@cc/rbac";
import {
  ElementErrorState,
  StatCardsSkeleton,
  TableRowsSkeleton,
} from "@cc/ui";
import type {
  UtmAnalyticsPayload,
  UtmBrandFilter,
  UtmRangeOption,
} from "@/lib/loaders/utm-analytics/types";
import { UtmKpiAndBrandStrip } from "./UtmKpiAndBrandStrip";
import { UtmOverviewCharts } from "./UtmOverviewCharts";
import { UtmCampaignTables } from "./UtmCampaignTables";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";

const UtmProductsAndLinks = dynamic(
  () => import("./UtmProductsAndLinks").then((m) => m.UtmProductsAndLinks),
  { ssr: false, loading: () => <TableRowsSkeleton rows={6} cols={5} /> }
);

const UtmAudienceTech = dynamic(
  () => import("./UtmAudienceTech").then((m) => m.UtmAudienceTech),
  { ssr: false, loading: () => <TableRowsSkeleton rows={6} cols={4} /> }
);

const UtmLiveEventsTable = dynamic(
  () => import("./UtmLiveEventsTable").then((m) => m.UtmLiveEventsTable),
  { ssr: false, loading: () => <TableRowsSkeleton rows={8} cols={6} /> }
);

const UtmLinkBuilderPanel = dynamic(
  () => import("./UtmLinkBuilderPanel").then((m) => m.UtmLinkBuilderPanel),
  { ssr: false, loading: () => <TableRowsSkeleton rows={5} cols={3} /> }
);

const EVENT_TYPE_LABELS: Record<string, string> = {
  SHORTLINK_CLICK: "Shortlink Click",
  PAGE_VIEW: "Page View",
  PRODUCT_VIEW: "Product View",
  WHATSAPP_CLICK: "WhatsApp Click",
  CALL_CLICK: "Call Click",
  ENQUIRY_SUBMIT: "Enquiry Submit",
  QUOTE_CLICK: "Quote Click",
  CUSTOM: "Custom Event",
};

type UtmSubTab =
  | "OVERVIEW"
  | "CAMPAIGNS"
  | "PRODUCTS_LINKS"
  | "AUDIENCE"
  | "EVENTS"
  | "BUILDER";

const UTM_TABS: Array<{
  id: UtmSubTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "OVERVIEW", label: "Overview", icon: TrendingUp },
  { id: "CAMPAIGNS", label: "Campaigns & UTMs", icon: SlidersHorizontal },
  { id: "PRODUCTS_LINKS", label: "Products & Shortlinks", icon: Package },
  { id: "AUDIENCE", label: "Audience & Tech", icon: Users },
  { id: "EVENTS", label: "Live Event Log", icon: Activity },
  { id: "BUILDER", label: "UTM Link Builder", icon: Link2 },
];

const BRAND_OPTIONS: Array<{ id: UtmBrandFilter; label: string }> = [
  { id: "ALL", label: "All Brands" },
  { id: "CLASSIC_CONCEPTS", label: "Classic Concepts" },
  { id: "CLASSIC_EDGE_53", label: "Classic Edge 53" },
];

const RANGE_OPTIONS: Array<{ id: UtmRangeOption; label: string }> = [
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
  { id: "90d", label: "90d" },
  { id: "all", label: "All" },
];

export function UtmAnalyticsClient({
  initialData,
  userRole,
}: {
  initialData: UtmAnalyticsPayload;
  userRole: UserRole;
}) {
  const canManageCustomLinks = hasPermission(
    userRole,
    "links:manage_custom_links",
    "ACTIVE"
  );
  const [range, setRange] = useState<UtmRangeOption>(initialData.range);
  const [brand, setBrand] = useState<UtmBrandFilter>(initialData.brandFilter);
  const [includeBots, setIncludeBots] = useState<boolean>(
    initialData.includeBots
  );
  const [source, setSource] = useState<string>("");
  const [medium, setMedium] = useState<string>("");
  const [campaign, setCampaign] = useState<string>("");
  const [channel, setChannel] = useState<string>("");
  const [device, setDevice] = useState<string>("");
  const [eventType, setEventType] = useState<string>("");
  const [search, setSearch] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");
  const [activeTab, setActiveTab] = useState<UtmSubTab>("OVERVIEW");

  const [data, setData] = useState<UtmAnalyticsPayload>(initialData);
  const [loading, setLoading] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const skippedInitialFetchRef = useRef<boolean>(true);
  const utmUrlHydratedRef = useRef<boolean>(false);
  const utmFromPopstateRef = useRef<boolean>(false);
  const fetchAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const sp = getClientSearchParams();
    const t = (sp.get("tab") || "").toUpperCase();
    if (
      t === "OVERVIEW" ||
      t === "CAMPAIGNS" ||
      t === "PRODUCTS_LINKS" ||
      t === "AUDIENCE" ||
      t === "EVENTS" ||
      (t === "BUILDER" && canManageCustomLinks)
    ) {
      setActiveTab(t);
    }
    const r = (sp.get("range") || "").trim().toLowerCase();
    if (r === "today" || r === "7d" || r === "30d" || r === "90d" || r === "all") {
      setRange(r as UtmRangeOption);
    }
    const b = (sp.get("brand") || "").trim().toUpperCase();
    if (b === "ALL" || b === "CLASSIC_CONCEPTS" || b === "CLASSIC_EDGE_53") {
      setBrand(b as UtmBrandFilter);
    }
    if (sp.get("bots") === "1") setIncludeBots(true);
    if (sp.get("source")) setSource(sp.get("source") || "");
    if (sp.get("medium")) setMedium(sp.get("medium") || "");
    if (sp.get("campaign")) setCampaign(sp.get("campaign") || "");
    if (sp.get("channel")) setChannel(sp.get("channel") || "");
    if (sp.get("device")) setDevice(sp.get("device") || "");
    if (sp.get("eventType")) setEventType(sp.get("eventType") || "");
    const initialQ = sp.get("q") || "";
    if (initialQ) {
      setSearch(initialQ);
      setDebouncedSearch(initialQ);
    }
    utmUrlHydratedRef.current = true;
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  usePopstateSync((params) => {
    utmFromPopstateRef.current = true;
    const t = (params.get("tab") || "").toUpperCase();
    setActiveTab(
      t === "CAMPAIGNS" ||
        t === "PRODUCTS_LINKS" ||
        t === "AUDIENCE" ||
        t === "EVENTS" ||
        (t === "BUILDER" && canManageCustomLinks)
        ? (t as UtmSubTab)
        : "OVERVIEW"
    );
    const nextRange = (params.get("range") || "").trim().toLowerCase();
    setRange(
      nextRange === "today" ||
        nextRange === "7d" ||
        nextRange === "30d" ||
        nextRange === "90d" ||
        nextRange === "all"
        ? (nextRange as UtmRangeOption)
        : initialData.range
    );
    const nextBrand = (params.get("brand") || "").trim().toUpperCase();
    setBrand(
      nextBrand === "ALL" ||
        nextBrand === "CLASSIC_CONCEPTS" ||
        nextBrand === "CLASSIC_EDGE_53"
        ? (nextBrand as UtmBrandFilter)
        : initialData.brandFilter
    );
    setIncludeBots(params.get("bots") === "1");
    setSource(params.get("source") || "");
    setMedium(params.get("medium") || "");
    setCampaign(params.get("campaign") || "");
    setChannel(params.get("channel") || "");
    setDevice(params.get("device") || "");
    setEventType(params.get("eventType") || "");
    const qVal = params.get("q") || "";
    setSearch(qVal);
    setDebouncedSearch(qVal);
    setTimeout(() => {
      utmFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!utmUrlHydratedRef.current || utmFromPopstateRef.current) return;
    syncUrlParams(
      {
        tab: activeTab !== "OVERVIEW" ? activeTab : null,
        range: range !== initialData.range ? range : null,
        brand: brand !== initialData.brandFilter ? brand : null,
        bots: includeBots ? "1" : null,
        source: source || null,
        medium: medium || null,
        campaign: campaign || null,
        channel: channel || null,
        device: device || null,
        eventType: eventType || null,
        q: debouncedSearch.trim() || null,
      },
      "replace"
    );
  }, [
    activeTab,
    range,
    brand,
    includeBots,
    source,
    medium,
    campaign,
    channel,
    device,
    eventType,
    debouncedSearch,
    initialData.range,
    initialData.brandFilter,
  ]);

  const buildQueryString = useCallback(() => {
    const sp = new URLSearchParams();
    sp.set("range", range);
    sp.set("brand", brand);
    if (includeBots) sp.set("includeBots", "1");
    if (source) sp.set("source", source);
    if (medium) sp.set("medium", medium);
    if (campaign) sp.set("campaign", campaign);
    if (channel) sp.set("channel", channel);
    if (device) sp.set("device", device);
    if (eventType) sp.set("eventType", eventType);
    if (debouncedSearch.trim()) sp.set("search", debouncedSearch.trim());
    return sp.toString();
  }, [
    range,
    brand,
    includeBots,
    source,
    medium,
    campaign,
    channel,
    device,
    eventType,
    debouncedSearch,
  ]);

  const fetchData = useCallback(
    async (manual = false) => {
      if (fetchAbortRef.current) {
        fetchAbortRef.current.abort();
      }
      const controller = new AbortController();
      fetchAbortRef.current = controller;

      if (manual) setRefreshing(true);
      else setLoading(true);
      setError("");

      try {
        const res = await fetch(`/api/utm-analytics?${buildQueryString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const json = await res.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (!res.ok || !json.ok) {
          setError(json.error || "Could not load UTM analytics data.");
          return;
        }
        setData(json as UtmAnalyticsPayload);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setError("Network error while loading UTM analytics.");
      } finally {
        if (fetchAbortRef.current === controller) {
          fetchAbortRef.current = null;
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [buildQueryString]
  );

  useEffect(() => {
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (skippedInitialFetchRef.current) {
      skippedInitialFetchRef.current = false;
      return;
    }
    void fetchData(false);
  }, [fetchData]);

  const hasActiveFilters = Boolean(
    brand !== "ALL" ||
      includeBots ||
      source ||
      medium ||
      campaign ||
      channel ||
      device ||
      eventType ||
      search.trim()
  );

  const resetFilters = () => {
    setBrand("ALL");
    setIncludeBots(false);
    setSource("");
    setMedium("");
    setCampaign("");
    setChannel("");
    setDevice("");
    setEventType("");
    setSearch("");
  };

  const canDeleteSavedCampaign = hasPermission(
    userRole,
    "links:manage_custom_links",
    "ACTIVE"
  );

  const handleSelectBrand = useCallback((nextBrand: UtmBrandFilter) => {
    setBrand(nextBrand);
  }, []);

  const handleSelectChannel = useCallback((ch: string) => {
    setChannel((prev) => (prev === ch ? "" : ch));
  }, []);

  const handleSelectCampaign = useCallback((cmp: string) => {
    setCampaign((prev) => (prev === cmp ? "" : cmp));
  }, []);

  const handleSelectSourceMedium = useCallback((src: string, med: string) => {
    setSource((prev) => (prev === src ? "" : src));
    setMedium((prev) => (prev === med ? "" : med));
  }, []);

  const handleBuilderCreated = useCallback(() => {
    void fetchData(true);
  }, [fetchData]);

  return (
    <div className="p-4 sm:p-6 w-full space-y-5">
      <header className="border-b border-neutral-200 pb-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 text-[#008069] inline-flex items-center justify-center">
                <Globe className="w-4 h-4" />
              </span>
              <h1 className="text-xl font-semibold text-neutral-900">
                UTM &amp; Link Analytics (CC + Classic Edge 53)
              </h1>
            </div>
            <p className="text-xs text-neutral-600">
              Tracks every campaign source, link click, ad click, and website enquiry across classicconcepts.in and classicedge53.com.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap max-w-full rounded-lg border border-neutral-200 bg-neutral-50 p-0.5">
              {BRAND_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setBrand(opt.id)}
                  className={`min-h-11 sm:min-h-8 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                    brand === opt.id
                      ? "bg-white text-neutral-900 shadow-2xs"
                      : "text-neutral-600 hover:text-neutral-900"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="inline-flex flex-wrap max-w-full rounded-lg border border-neutral-200 bg-neutral-50 p-0.5">
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRange(opt.id)}
                  className={`min-h-11 sm:min-h-8 px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                    range === opt.id
                      ? "bg-white text-neutral-900 shadow-2xs"
                      : "text-neutral-600 hover:text-neutral-900"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setIncludeBots((prev) => !prev)}
              className={`cc-btn cc-btn-sm min-h-11 sm:min-h-8 cursor-pointer transition-colors ${
                includeBots
                  ? "bg-amber-50 border border-amber-300 text-amber-800"
                  : "cc-btn-secondary"
              }`}
            >
              {includeBots ? "Including Bots & Previews" : "Real Visitors Only"}
            </button>

            <button
              type="button"
              onClick={() => fetchData(true)}
              disabled={refreshing}
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
              />
              <span>Refresh</span>
            </button>

            <a
              href={`/api/utm-analytics?${buildQueryString()}&format=csv`}
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </a>

            {canManageCustomLinks && (
              <button
                type="button"
                onClick={() => setActiveTab("BUILDER")}
                className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>Build UTM Link</span>
              </button>
            )}
          </div>
        </div>

        <div className="pt-3 border-t border-neutral-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5 text-xs">
          <div className="relative lg:col-span-2">
            <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="Search UTM analytics"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search URL, product, short code, click ID, city..."
              className="min-h-11 sm:min-h-8 w-full rounded-lg border border-neutral-200 bg-neutral-50 pl-8 pr-3 py-1.5 text-xs text-neutral-900 focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus:border-[#008069]"
            />
          </div>

          <select
            value={source}
            onChange={(e) => setSource(e.target.value)}
            aria-label="Filter by UTM source"
            className="min-h-11 sm:min-h-8 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-800"
          >
            <option value="">All Sources</option>
            {data.facets.sources.map((s) => (
              <option key={s} value={s}>
                Source: {s}
              </option>
            ))}
          </select>

          <select
            value={medium}
            onChange={(e) => setMedium(e.target.value)}
            aria-label="Filter by UTM medium"
            className="min-h-11 sm:min-h-8 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-800"
          >
            <option value="">All Mediums</option>
            {data.facets.mediums.map((m) => (
              <option key={m} value={m}>
                Medium: {m}
              </option>
            ))}
          </select>

          <select
            value={campaign}
            onChange={(e) => setCampaign(e.target.value)}
            aria-label="Filter by UTM campaign"
            className="min-h-11 sm:min-h-8 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-800"
          >
            <option value="">All Campaigns</option>
            {data.facets.campaigns.map((c) => (
              <option key={c} value={c}>
                Campaign: {c}
              </option>
            ))}
          </select>

          <select
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            aria-label="Filter by channel"
            className="min-h-11 sm:min-h-8 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-800"
          >
            <option value="">All Channels</option>
            {data.facets.channels.map((ch) => (
              <option key={ch} value={ch}>
                {ch}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            <select
              value={eventType}
              onChange={(e) => setEventType(e.target.value)}
              aria-label="Filter by event type"
              className="min-h-11 sm:min-h-8 flex-1 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-800"
            >
              <option value="">All Events</option>
              {data.facets.eventTypes.map((et) => (
                <option key={et} value={et}>
                  {EVENT_TYPE_LABELS[et] || et}
                </option>
              ))}
            </select>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                aria-label="Reset all filters"
                title="Reset all filters"
                className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center p-1.5 rounded-lg border border-neutral-200 hover:bg-neutral-100 text-neutral-700 cursor-pointer shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <nav
          role="tablist"
          aria-label="UTM Analytics sections"
          className="flex flex-wrap gap-1.5 pt-2 border-t border-neutral-100"
        >
          {UTM_TABS.filter(
            (tab) => tab.id !== "BUILDER" || canManageCustomLinks
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-11 sm:min-h-8 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                  active
                    ? "bg-[#e8f5f0] text-[#008069] border border-[#b7e2d5]"
                    : "text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 border border-transparent"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </header>

      {error && (
        <ElementErrorState
          title="Could not load UTM analytics"
          message={error}
          onRetry={() => fetchData(true)}
        />
      )}

      {loading && !data && !error ? (
        <div className="space-y-6">
          <StatCardsSkeleton count={6} />
          <TableRowsSkeleton rows={6} cols={6} />
        </div>
      ) : (
        <div
          className={`transition-opacity duration-150 ${
            loading || refreshing ? "opacity-75" : "opacity-100"
          }`}
        >
          {activeTab === "OVERVIEW" && (
            <div className="space-y-6">
              <UtmKpiAndBrandStrip
                data={data}
                onSelectBrand={handleSelectBrand}
              />
              <UtmOverviewCharts
                data={data}
                onSelectChannel={handleSelectChannel}
              />
              <UtmCampaignTables
                data={data}
                onSelectCampaign={handleSelectCampaign}
                onSelectSourceMedium={handleSelectSourceMedium}
              />
            </div>
          )}

          {activeTab === "CAMPAIGNS" && (
            <UtmCampaignTables
              data={data}
              onSelectCampaign={handleSelectCampaign}
              onSelectSourceMedium={handleSelectSourceMedium}
            />
          )}

          {activeTab === "PRODUCTS_LINKS" && <UtmProductsAndLinks data={data} />}

          {activeTab === "AUDIENCE" && <UtmAudienceTech data={data} />}

          {activeTab === "EVENTS" && (
            <UtmLiveEventsTable events={data.recentEvents} />
          )}

          {activeTab === "BUILDER" && canManageCustomLinks && (
            <UtmLinkBuilderPanel
              savedCampaigns={data.savedCampaigns}
              canDelete={canDeleteSavedCampaign}
              onCreated={handleBuilderCreated}
            />
          )}
        </div>
      )}
    </div>
  );
}
