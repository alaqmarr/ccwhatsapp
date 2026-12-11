"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DASHBOARD_STALE_TIME_MS,
  dashboardKeys,
  fetchDashboardOverview,
} from "@/lib/dashboard-queries";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";
import type { DashboardData } from "./types";

const REALTIME_DASHBOARD_EVENTS = [
  "message:new",
  "note:new",
  "conversation:assigned",
  "conversation:resolved",
  "conversation:updated",
  "callback:new",
  "staff:mention",
  "task:updated",
  "call_queue:updated",
  "enquiry:new",
  "enquiry:updated",
] as const;

export function useDashboardQuery(initialData?: DashboardData) {
  const queryClient = useQueryClient();

  const query = useQuery<DashboardData, Error>({
    queryKey: dashboardKeys.overview,
    queryFn: fetchDashboardOverview,
    initialData,
    staleTime: DASHBOARD_STALE_TIME_MS,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const scheduleInvalidate = () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        void queryClient.invalidateQueries({ queryKey: dashboardKeys.overview });
      }, 1500);
    };

    const unsubs = REALTIME_DASHBOARD_EVENTS.map((eventName) =>
      subscribeRealtimeEvent(eventName, scheduleInvalidate)
    );

    return () => {
      if (debounce) {
        clearTimeout(debounce);
        debounce = null;
      }
      unsubs.forEach((fn) => fn());
    };
  }, [queryClient]);

  const invalidateDashboard = () =>
    queryClient.invalidateQueries({ queryKey: dashboardKeys.overview });

  return {
    data: query.data ?? null,
    error: query.error?.message ?? "",
    isFetching: query.isFetching,
    refetch: query.refetch,
    invalidateDashboard,
  };
}
