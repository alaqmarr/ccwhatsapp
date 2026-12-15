"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Banner } from "@astryxdesign/core/Banner";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { ClipboardList, Mail, RefreshCw } from "lucide-react";
import { WhatsAppLogoIcon } from "@cc/ui";
import { DashboardKpiStrip } from "./components/DashboardKpiStrip";
import { DashboardLeadsAndCallbacks } from "./components/DashboardLeadsAndCallbacks";
import { DashboardMorningCockpit } from "./components/DashboardMorningCockpit";
import { DashboardEnquiriesAndTeam } from "./components/DashboardEnquiriesAndTeam";
import { DashboardRightRail } from "./components/DashboardRightRail";
import { useDashboardQuery } from "./components/useDashboardQuery";
import { ago, type DashboardData, type LeadTabKey } from "./components/types";
import { useUrlParamState } from "@/lib/url-state";

export function DashboardClient({
  initialData,
}: {
  initialData?: DashboardData;
}) {
  const { data, error, isFetching, refetch, invalidateDashboard } =
    useDashboardQuery(initialData);

  const [leadTab, setLeadTab] = useState<LeadTabKey>(() => {
    if (!initialData) return "ALL";
    if (initialData.openLeads.some((l) => l.isMine)) return "MINE";
    if (initialData.openLeads.length > 0) return "ALL";
    return "RECENT";
  });
  const [didAutoSelectTab, setDidAutoSelectTab] = useState(Boolean(initialData));

  const validLeadTab = (v: string | null): LeadTabKey | null => {
    const up = (v || "").toUpperCase();
    return up === "ALL" ||
      up === "MINE" ||
      up === "HOT" ||
      up === "WAITING" ||
      up === "RECENT"
      ? up
      : null;
  };
  useUrlParamState(
    "tab",
    leadTab === "ALL" ? null : leadTab,
    (next) => {
      const parsed = validLeadTab(next);
      setLeadTab(parsed ?? "ALL");
      setDidAutoSelectTab(true);
    },
    { mode: "push", closeMode: "replace", skipInitialSync: true }
  );
  const [busyCb, setBusyCb] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [busyNotif, setBusyNotif] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [greeting, setGreeting] = useState("Welcome back");

  useEffect(() => {
    const hour = new Date().getHours();
    setGreeting(
      hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"
    );
  }, []);

  useEffect(() => {
    if (!data || didAutoSelectTab) return;
    setDidAutoSelectTab(true);
    const mineCount = data.openLeads.filter((l) => l.isMine).length;
    if (mineCount > 0) {
      setLeadTab("MINE");
    } else if (data.openLeads.length > 0) {
      setLeadTab("ALL");
    } else {
      setLeadTab("RECENT");
    }
  }, [data, didAutoSelectTab]);

  const markCallbackDone = useCallback(
    async (id: string) => {
      setBusyCb(id);
      setActionError(null);
      try {
        const res = await fetch("/api/callback-requests", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, status: "DONE" }),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || json?.ok === false) {
          throw new Error(json?.error || "Could not mark callback as done.");
        }
        await invalidateDashboard();
      } catch (err) {
        setActionError(
          err instanceof Error && err.message
            ? err.message
            : "Could not mark callback as done. Please try again."
        );
      } finally {
        setBusyCb(null);
      }
    },
    [invalidateDashboard]
  );

  const markTaskDone = useCallback(
    async (id: string) => {
      setBusyTaskId(id);
      setActionError(null);
      try {
        const res = await fetch("/api/tasks", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, status: "DONE" }),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || json?.ok === false) {
          throw new Error(json?.error || "Could not mark task as done.");
        }
        await invalidateDashboard();
      } catch (err) {
        setActionError(
          err instanceof Error && err.message
            ? err.message
            : "Could not mark task as done. Please try again."
        );
      } finally {
        setBusyTaskId(null);
      }
    },
    [invalidateDashboard]
  );

  const markNotificationsRead = useCallback(async () => {
    if (busyNotif) return;
    setBusyNotif(true);
    setActionError(null);
    try {
      const res = await fetch("/api/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || json?.ok === false) {
        throw new Error(json?.error || "Could not mark notifications as read.");
      }
      await invalidateDashboard();
    } catch (err) {
      setActionError(
        err instanceof Error && err.message
          ? err.message
          : "Could not mark notifications as read. Please try again."
      );
    } finally {
      setBusyNotif(false);
    }
  }, [busyNotif, invalidateDashboard]);

  const archiveAllNotifications = useCallback(async () => {
    if (busyNotif) return;
    setBusyNotif(true);
    setActionError(null);
    try {
      const res = await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "archive" }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || json?.ok === false) {
        throw new Error(json?.error || "Could not archive notifications.");
      }
      await invalidateDashboard();
    } catch (err) {
      setActionError(
        err instanceof Error && err.message
          ? err.message
          : "Could not archive notifications. Please try again."
      );
    } finally {
      setBusyNotif(false);
    }
  }, [busyNotif, invalidateDashboard]);

  const deleteAllNotifications = useCallback(async () => {
    if (busyNotif) return;
    setBusyNotif(true);
    setActionError(null);
    try {
      const res = await fetch("/api/notifications", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: "ACTIVE" }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || json?.ok === false) {
        throw new Error(json?.error || "Could not delete notifications.");
      }
      await invalidateDashboard();
    } catch (err) {
      setActionError(
        err instanceof Error && err.message
          ? err.message
          : "Could not delete notifications. Please try again."
      );
    } finally {
      setBusyNotif(false);
    }
  }, [busyNotif, invalidateDashboard]);

  const tabCounts = useMemo<Record<LeadTabKey, number>>(() => {
    if (!data) return { MINE: 0, HOT: 0, WAITING: 0, ALL: 0, RECENT: 0 };
    const all = data.openLeads;
    return {
      MINE: all.filter((l) => l.isMine).length,
      HOT: all.filter((l) => l.heat === "HOT").length,
      WAITING: all.filter((l) => l.waitingSeconds !== null).length,
      ALL: all.length,
      RECENT: (data.recentChats || []).length,
    };
  }, [data]);

  const leads = useMemo(() => {
    if (!data) return [];
    const all = data.openLeads;
    if (leadTab === "MINE") return all.filter((l) => l.isMine);
    if (leadTab === "HOT") return all.filter((l) => l.heat === "HOT");
    if (leadTab === "WAITING") return all.filter((l) => l.waitingSeconds !== null);
    if (leadTab === "RECENT") return data.recentChats || [];
    return all;
  }, [data, leadTab]);

  if (!data) {
    return (
      <div className="w-full px-4 sm:px-5 py-5 space-y-4">
        {error ? (
          <div className="space-y-3">
            <Banner
              status="error"
              title="Could not load dashboard overview"
              description={error}
            />
            <button
              type="button"
              onClick={() => void refetch()}
              className="cc-btn cc-btn-primary inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Try again
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <Skeleton width={240} height={28} />
              <Skeleton width={180} height={32} />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              {[0, 1, 2, 3, 4].map((idx) => (
                <Skeleton key={idx} index={idx} height={88} />
              ))}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 min-w-0">
              <div className="lg:col-span-2 min-w-0">
                <Skeleton height={280} />
              </div>
              <Skeleton height={280} />
            </div>
          </div>
        )}
      </div>
    );
  }

  const { snapshot } = data;
  const recentEnquiries = data.recentEnquiries || [];

  return (
    <div className="w-full min-w-0 max-w-full overflow-x-hidden px-3 sm:px-5 py-3.5 sm:py-4 space-y-4">
      {isFetching && (
        <div
          aria-hidden="true"
          className="cc-progress-indeterminate rounded-full -mt-1"
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
        <div className="min-w-0">
          <h1 className="font-display text-lg md:text-xl font-bold text-neutral-900">
            {greeting}, {data.viewer.name.split(" ")[0]}
          </h1>
          <p className="text-xs text-neutral-600 flex items-center gap-2 mt-0.5">
            <span className="cc-live-dot" title="Live connection active" />
            <span>Live workspace overview • Updated {ago(data.generatedAt)}</span>
          </p>
        </div>
        <div className="w-full sm:w-auto min-w-0 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="cc-press cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? "animate-spin text-[#008069]" : ""}`} />
            <span>{isFetching ? "Refreshing..." : "Refresh"}</span>
          </button>
          <Link
            href="/dashboard/enquiries"
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8"
          >
            <Mail className="w-3.5 h-3.5 text-[#008069]" />
            <span>Website enquiries</span>
            {(snapshot.websiteEnquiriesNew ?? 0) > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-semibold tabular-nums">
                {snapshot.websiteEnquiriesNew}
              </span>
            )}
          </Link>
          <Link
            href="/dashboard/orders"
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8"
          >
            <ClipboardList className="w-3.5 h-3.5 text-[#008069]" />
            <span>Orders</span>
          </Link>
          <Link
            href="/dashboard/inbox"
            className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8"
          >
            <WhatsAppLogoIcon className="w-3.5 h-3.5" />
            <span>Open chats</span>
          </Link>
        </div>
      </div>

      {(actionError || error) && (
        <div
          role="alert"
          className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-rose-900"
        >
          <div className="space-y-0.5 min-w-0">
            <div className="font-semibold">
              {actionError ? "Action could not be completed" : "Could not refresh dashboard"}
            </div>
            <div className="text-rose-800">{actionError || error}</div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {error && (
              <button
                type="button"
                onClick={() => void refetch()}
                disabled={isFetching}
                className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-60"
              >
                Retry
              </button>
            )}
            {actionError && (
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      <DashboardKpiStrip data={data} />

      <DashboardMorningCockpit
        myTasks={data.myTasks || []}
        myCallQueue={data.myCallQueue || []}
        busyTaskId={busyTaskId}
        onMarkTaskDone={markTaskDone}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start min-w-0">
        <div className="lg:col-span-2 min-w-0 space-y-4">
          <DashboardLeadsAndCallbacks
            callRequests={data.callRequests}
            busyCb={busyCb}
            onMarkCallbackDone={markCallbackDone}
            leads={leads}
            leadTab={leadTab}
            onChangeLeadTab={setLeadTab}
            tabCounts={tabCounts}
          />
          <DashboardEnquiriesAndTeam
            recentEnquiries={recentEnquiries}
            websiteEnquiriesTotal={snapshot.websiteEnquiriesTotal}
            canSeeTeam={data.canSeeTeam}
            team={data.team}
            viewerId={data.viewer.id}
          />
        </div>

        <DashboardRightRail
          notifications={data.notifications}
          unreadNotifications={data.unreadNotifications}
          busyNotif={busyNotif}
          onMarkNotificationsRead={markNotificationsRead}
          onArchiveNotifications={archiveAllNotifications}
          onDeleteNotifications={deleteAllNotifications}
          inboundLast7Days={data.inboundLast7Days}
          leadsByCategory={data.leadsByCategory}
        />
      </div>
    </div>
  );
}
