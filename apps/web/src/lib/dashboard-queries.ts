"use client";

import type { QueryClient } from "@tanstack/react-query";
import type {
  JustdialLeadRecord,
  JustdialLeadsStats,
  StaffTaskRecord,
} from "@cc/database";
import { fetchInboxThreads, inboxKeys } from "@/lib/inbox-queries";
import type { DashboardData } from "@/app/dashboard/components/types";
import type { ContactsPayload } from "@/app/dashboard/contacts/types";
import type { OrdersDashboardPayload } from "@/app/dashboard/orders/orders-types";
import type { EnquiriesInitialData } from "@/app/dashboard/enquiries/enquiries-types";
import type {
  CallDispatchItem,
  RankedStaff,
  StaffMember,
} from "@/app/dashboard/call-queue/call-queue-types";
import type { TemplatesInitialData } from "@/app/dashboard/templates/types";
import type {
  AnalyticsRange,
  AnalyticsResponse,
} from "@/app/dashboard/analytics/analytics-types";
import type {
  FailedMessagesResponse,
  FailedRangeFilter,
  FailedReasonFilter,
  FailedTypeFilter,
} from "@/app/dashboard/failed-messages/types";

export const DASHBOARD_STALE_TIME_MS = 20_000;

export interface JustdialQueryData {
  leads: JustdialLeadRecord[];
  stats: JustdialLeadsStats;
}

export interface CallQueueQueryData {
  currentUserId: string;
  items: CallDispatchItem[];
  rankedStaff: RankedStaff[];
  staffList: StaffMember[];
}

export const dashboardKeys = {
  overview: ["dashboard", "overview"] as const,
  contactsRoot: ["dashboard", "contacts"] as const,
  contacts: (qs = "") => ["dashboard", "contacts", qs] as const,
  orders: ["dashboard", "orders"] as const,
  enquiries: ["dashboard", "enquiries"] as const,
  justdial: ["dashboard", "justdial"] as const,
  tasks: ["dashboard", "tasks"] as const,
  callQueue: ["dashboard", "call-queue"] as const,
  templates: ["dashboard", "templates"] as const,
  analyticsRoot: ["dashboard", "analytics"] as const,
  analytics: (range: string, teamId: string) =>
    ["dashboard", "analytics", range, teamId] as const,
  failedMessagesRoot: ["dashboard", "failed-messages"] as const,
  failedMessages: (
    range: string,
    reason: string,
    type: string,
    q: string
  ) => ["dashboard", "failed-messages", range, reason, type, q] as const,
};

export async function fetchDashboardOverview(): Promise<DashboardData> {
  const res = await fetch("/api/dashboard", { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || "Could not load dashboard");
  }
  return json as DashboardData;
}

export async function fetchContactsData(qs = ""): Promise<ContactsPayload> {
  const url = qs ? `/api/contacts?${qs}` : "/api/contacts";
  const res = await fetch(url, { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || "Could not load Contacts.");
  }
  return json as ContactsPayload;
}

export async function fetchOrdersData(): Promise<OrdersDashboardPayload> {
  const res = await fetch("/api/orders", { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || "Could not load orders.");
  }
  return json as OrdersDashboardPayload;
}

export async function fetchEnquiriesData(sync = false): Promise<EnquiriesInitialData> {
  const url = sync ? "/api/enquiries?limit=300&sync=1" : "/api/enquiries?limit=300";
  const res = await fetch(url, { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(
      json?.error || "Could not load website enquiries. Please try again."
    );
  }
  return {
    enquiries: Array.isArray(json.enquiries) ? json.enquiries : [],
    stats: json.stats ?? {
      total: 0,
      newCount: 0,
      repliedCount: 0,
      ccCount: 0,
      ce53Count: 0,
    },
    bridgeHealth: json.bridgeHealth ?? null,
  };
}

export async function fetchJustdialData(): Promise<JustdialQueryData> {
  const res = await fetch("/api/justdial?limit=300", { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(
      json?.error || "Could not load Justdial leads. Please try again."
    );
  }
  return {
    leads: Array.isArray(json.leads) ? json.leads : [],
    stats: json.stats ?? {
      total: 0,
      newCount: 0,
      contactedCount: 0,
      quotedCount: 0,
      convertedCount: 0,
      dndCount: 0,
      todayCount: 0,
    },
  };
}

export async function fetchTasksData(): Promise<StaffTaskRecord[]> {
  const res = await fetch("/api/tasks?status=ALL", { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok || !Array.isArray(json.tasks)) {
    throw new Error(json?.error || "Could not load tasks. Please try again.");
  }
  return json.tasks as StaffTaskRecord[];
}

export async function fetchCallQueueData(): Promise<CallQueueQueryData> {
  const res = await fetch("/api/call-queue", { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || "Could not load call queue.");
  }
  return {
    currentUserId: String(json.currentUserId || ""),
    items: Array.isArray(json.items) ? json.items : [],
    rankedStaff: Array.isArray(json.rankedStaff) ? json.rankedStaff : [],
    staffList: Array.isArray(json.staffList) ? json.staffList : [],
  };
}

export async function fetchTemplatesData(): Promise<TemplatesInitialData> {
  const res = await fetch("/api/templates", { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(
      json?.error || "Could not load WhatsApp templates right now."
    );
  }
  return {
    canManage: Boolean(json.canManage),
    isDev: Boolean(json.isDev),
    templates: Array.isArray(json.templates) ? json.templates : [],
    customLinks: Array.isArray(json.customLinks) ? json.customLinks : [],
    catalogMediaItems: Array.isArray(json.catalogMediaItems)
      ? json.catalogMediaItems
      : [],
    teams:
      Array.isArray(json.teams) && json.teams.length > 0
        ? json.teams
        : [{ id: "team_sales", name: "Sales Team" }],
  };
}

export async function fetchAnalyticsData(
  range: AnalyticsRange = "30d",
  teamId = "ALL",
  refresh = false
): Promise<AnalyticsResponse> {
  const res = await fetch(
    `/api/analytics?range=${encodeURIComponent(
      range
    )}&teamId=${encodeURIComponent(teamId)}${refresh ? "&refresh=1" : ""}`,
    { cache: "no-store" }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || "Could not load analytics report.");
  }
  return json as AnalyticsResponse;
}

export async function fetchFailedMessagesData(
  range: FailedRangeFilter = "30d",
  reason: FailedReasonFilter = "ALL",
  type: FailedTypeFilter = "ALL",
  q = ""
): Promise<FailedMessagesResponse> {
  const params = new URLSearchParams({
    range,
    reason,
    type,
    limit: "150",
  });
  if (q.trim()) {
    params.set("q", q.trim());
  }
  const res = await fetch(`/api/failed-messages?${params.toString()}`, {
    cache: "no-store",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || "Could not load failed messages.");
  }
  return json as FailedMessagesResponse;
}

export function prefetchDashboardRouteData(
  queryClient: QueryClient,
  href: string
): void {
  const path = href.split("?")[0] || href;
  switch (path) {
    case "/dashboard":
      void queryClient.prefetchQuery({
        queryKey: dashboardKeys.overview,
        queryFn: fetchDashboardOverview,
        staleTime: DASHBOARD_STALE_TIME_MS,
      });
      return;
    case "/dashboard/inbox":
      void queryClient.prefetchQuery({
        queryKey: inboxKeys.threads,
        queryFn: fetchInboxThreads,
        staleTime: 10_000,
      });
      return;
    case "/dashboard/contacts":
      void queryClient.prefetchQuery({
        queryKey: dashboardKeys.contacts(""),
        queryFn: () => fetchContactsData(""),
        staleTime: DASHBOARD_STALE_TIME_MS,
      });
      return;
    case "/dashboard/orders":
      void queryClient.prefetchQuery({
        queryKey: dashboardKeys.orders,
        queryFn: fetchOrdersData,
        staleTime: DASHBOARD_STALE_TIME_MS,
      });
      return;
    case "/dashboard/enquiries":
      void queryClient.prefetchQuery({
        queryKey: dashboardKeys.enquiries,
        queryFn: () => fetchEnquiriesData(false),
        staleTime: DASHBOARD_STALE_TIME_MS,
      });
      return;
    case "/dashboard/justdial":
      void queryClient.prefetchQuery({
        queryKey: dashboardKeys.justdial,
        queryFn: fetchJustdialData,
        staleTime: DASHBOARD_STALE_TIME_MS,
      });
      return;
    case "/dashboard/tasks":
      void queryClient.prefetchQuery({
        queryKey: dashboardKeys.tasks,
        queryFn: fetchTasksData,
        staleTime: DASHBOARD_STALE_TIME_MS,
      });
      return;
    case "/dashboard/call-queue":
      void queryClient.prefetchQuery({
        queryKey: dashboardKeys.callQueue,
        queryFn: fetchCallQueueData,
        staleTime: DASHBOARD_STALE_TIME_MS,
      });
      return;
    case "/dashboard/templates":
      void queryClient.prefetchQuery({
        queryKey: dashboardKeys.templates,
        queryFn: fetchTemplatesData,
        staleTime: DASHBOARD_STALE_TIME_MS,
      });
      return;
    case "/dashboard/analytics":
      void queryClient.prefetchQuery({
        queryKey: dashboardKeys.analytics("30d", "ALL"),
        queryFn: () => fetchAnalyticsData("30d", "ALL"),
        staleTime: DASHBOARD_STALE_TIME_MS,
      });
      return;
    case "/dashboard/failed-messages":
      void queryClient.prefetchQuery({
        queryKey: dashboardKeys.failedMessages("30d", "ALL", "ALL", ""),
        queryFn: () => fetchFailedMessagesData("30d", "ALL", "ALL", ""),
        staleTime: DASHBOARD_STALE_TIME_MS,
      });
      return;
    default:
      return;
  }
}
