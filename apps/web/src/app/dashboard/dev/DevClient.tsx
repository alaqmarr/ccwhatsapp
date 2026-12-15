"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  FileCode,
  HardDrive,
  IndianRupee,
  Play,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  CardListSkeleton,
  ElementErrorState,
  StatCardsSkeleton,
  TableRowsSkeleton,
} from "@cc/ui";
import type {
  BackupConfigData,
  BackupLog,
  DbDiag,
  DevAnalyticsSlice,
  DevClientInitialData,
  DevPricingPayload,
  StaffMemberRecord,
} from "./dev-types";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";

const DevProfitTab = dynamic(() => import("./DevProfitTab"), {
  loading: () => <StatCardsSkeleton count={4} />,
});

const DevAccountsTab = dynamic(() => import("./DevAccountsTab"), {
  loading: () => <TableRowsSkeleton rows={4} cols={4} />,
});

const DevBackupsTab = dynamic(() => import("./DevBackupsTab"), {
  loading: () => <CardListSkeleton rows={4} />,
});

export function DevClient({
  initialData,
}: {
  initialData?: DevClientInitialData;
}) {
  const [activeTab, setActiveTab] = useState<"profit" | "devs" | "backups">(
    "profit"
  );
  const [range, setRange] = useState<string>("30d");
  const [devUrlHydrated, setDevUrlHydrated] = useState(false);
  const devFromPopstateRef = useRef(false);

  useEffect(() => {
    const sp = getClientSearchParams();
    const t = sp.get("tab")?.trim();
    if (t === "profit" || t === "devs" || t === "backups") {
      setActiveTab(t);
    }
    const r = (sp.get("range") || "").trim().toLowerCase();
    if (r === "today" || r === "7d" || r === "30d" || r === "90d" || r === "all") {
      setRange(r);
    }
    setDevUrlHydrated(true);
  }, []);

  usePopstateSync((params) => {
    devFromPopstateRef.current = true;
    const t = params.get("tab")?.trim();
    setActiveTab(t === "devs" || t === "backups" ? t : "profit");
    const r = (params.get("range") || "").trim().toLowerCase();
    setRange(
      r === "today" || r === "7d" || r === "30d" || r === "90d" || r === "all"
        ? r
        : "30d"
    );
    setTimeout(() => {
      devFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!devUrlHydrated || devFromPopstateRef.current) return;
    syncUrlParams(
      {
        tab: activeTab !== "profit" ? activeTab : null,
        range: range !== "30d" ? range : null,
      },
      "push"
    );
  }, [devUrlHydrated, activeTab, range]);

  const [pricing, setPricing] = useState<DevPricingPayload | null>(
    initialData?.pricing ?? null
  );
  const [analytics, setAnalytics] = useState<DevAnalyticsSlice | null>(
    initialData?.analytics ?? null
  );
  const [devAccounts, setDevAccounts] = useState<StaffMemberRecord[]>(
    initialData?.devAccounts ?? []
  );
  const [databases, setDatabases] = useState<DbDiag[]>(
    initialData?.databases ?? []
  );
  const [backupLogs, setBackupLogs] = useState<BackupLog[]>(
    initialData?.backupLogs ?? []
  );
  const [backupConfig, setBackupConfig] = useState<
    BackupConfigData | undefined
  >(initialData?.backupConfig);

  const [savingRates, setSavingRates] = useState<boolean>(false);
  const [runningBackup, setRunningBackup] = useState<boolean>(false);
  const [statusBanner, setStatusBanner] = useState<string>("");
  const [actionError, setActionError] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(!initialData);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string>("");
  const skippedInitialFetchRef = useRef<boolean>(Boolean(initialData));
  const mountedLoadRef = useRef<boolean>(Boolean(initialData));
  const lastFetchedRangeRef = useRef<string>("30d");
  const analyticsAbortRef = useRef<AbortController | null>(null);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      analyticsAbortRef.current?.abort();
    };
  }, []);

  const flashBanner = useCallback((msg: string, ms = 4000) => {
    setActionError("");
    setStatusBanner(msg);
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = setTimeout(() => setStatusBanner(""), ms);
  }, []);

  const fetchAnalyticsForRange = useCallback(async (selectedRange: string) => {
    analyticsAbortRef.current?.abort();
    const controller = new AbortController();
    analyticsAbortRef.current = controller;
    setRefreshing(true);
    try {
      const anaRes = await fetch(
        `/api/analytics?scope=dev&range=${encodeURIComponent(selectedRange)}`,
        { cache: "no-store", signal: controller.signal }
      );
      const anaJson = await anaRes.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (anaRes.ok && anaJson.ok) {
        setAnalytics(anaJson);
        lastFetchedRangeRef.current = selectedRange;
      }
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
    } finally {
      if (analyticsAbortRef.current === controller) {
        analyticsAbortRef.current = null;
        setRefreshing(false);
      }
    }
  }, []);

  const loadAllDevData = useCallback(
    async (selectedRange: string) => {
      setRefreshing(true);
      setLoadError("");
      try {
        const [priceRes, anaRes, staffRes, bkpRes] = await Promise.all([
          fetch("/api/pricing?scope=dev", { cache: "no-store" }),
          fetch(
            `/api/analytics?scope=dev&range=${encodeURIComponent(selectedRange)}`,
            { cache: "no-store" }
          ),
          fetch("/api/staff", { cache: "no-store" }),
          fetch("/api/dev/backups", { cache: "no-store" }),
        ]);

        const [priceJson, anaJson, staffJson, bkpJson] = await Promise.all([
          priceRes.json().catch(() => ({})),
          anaRes.json().catch(() => ({})),
          staffRes.json().catch(() => ({})),
          bkpRes.json().catch(() => ({})),
        ]);

        if (!priceRes.ok || !priceJson.ok) {
          setLoadError(
            priceJson.error ||
              "Dev access is required to view profit, Meta costs, and operations."
          );
          return;
        }

        setPricing(priceJson);

        if (anaRes.ok && anaJson.ok) {
          setAnalytics(anaJson);
          lastFetchedRangeRef.current = selectedRange;
        }
        if (staffRes.ok && staffJson.ok) {
          setDevAccounts(
            (staffJson.staff || []).filter(
              (s: StaffMemberRecord) => s.role === "DEV"
            )
          );
        }
        if (bkpRes.ok && bkpJson.ok) {
          setDatabases(bkpJson.databases || []);
          setBackupLogs(bkpJson.backupLogs || []);
          if (bkpJson.backupConfig) {
            setBackupConfig(bkpJson.backupConfig as BackupConfigData);
          }
        }
      } catch {
        setLoadError(
          "Network error while loading Dev profit & ops dashboard. Click Refresh."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!mountedLoadRef.current) {
      mountedLoadRef.current = true;
      lastFetchedRangeRef.current = range;
      void loadAllDevData(range);
      return;
    }
    if (skippedInitialFetchRef.current) {
      skippedInitialFetchRef.current = false;
      if (range !== lastFetchedRangeRef.current) {
        void fetchAnalyticsForRange(range);
      }
      return;
    }
    if (range !== lastFetchedRangeRef.current) {
      void fetchAnalyticsForRange(range);
    }
  }, [fetchAnalyticsForRange, loadAllDevData, range]);

  const handleRefreshAll = useCallback(async () => {
    await loadAllDevData(range);
  }, [loadAllDevData, range]);

  const handleApplyProfitableMarketingRate = useCallback(
    async (targetRateInr: number) => {
      if (savingRates) return;
      setSavingRates(true);
      setActionError("");
      try {
        const res = await fetch("/api/pricing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientMarketingRateInr: targetRateInr }),
        });
        const out = await res.json().catch(() => ({}));
        if (res.ok && out.ok) {
          flashBanner(
            `Updated Client Marketing Rate to ₹${targetRateInr.toFixed(2)} so every Marketing template stays profitable incl. GST.`,
            4500
          );
          await loadAllDevData(range);
        } else {
          setActionError(out.error || "Could not update marketing rate.");
        }
      } catch {
        setActionError("Network error while updating marketing rate.");
      } finally {
        setSavingRates(false);
      }
    },
    [flashBanner, loadAllDevData, range, savingRates]
  );

  const handleDevMessageAndReload = useCallback(
    async (msg: string) => {
      flashBanner(msg, 4500);
      await loadAllDevData(range);
    },
    [flashBanner, loadAllDevData, range]
  );

  async function handleRunBackupNow() {
    if (runningBackup) return;
    setRunningBackup(true);
    setActionError("");
    setStatusBanner("Backing up databases now...");
    try {
      const res = await fetch("/api/dev/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_now" }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusBanner("");
        setActionError(out.error || "Backup failed.");
      } else if (out.result) {
        flashBanner(out.result.detailsMessage || "Backup finished.", 6000);
      } else {
        flashBanner("Backup completed.");
      }
      await loadAllDevData(range);
    } catch {
      setStatusBanner("");
      setActionError("Network error while running backup.");
    } finally {
      setRunningBackup(false);
    }
  }

  if (loading && !pricing) {
    return (
      <div className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-5 sm:space-y-6">
        <div className="border-b border-neutral-200 pb-4">
          <h1 className="text-lg font-semibold text-neutral-900">
            Dev Profit, Meta Costs & Operations
          </h1>
        </div>
        <StatCardsSkeleton count={4} />
        <TableRowsSkeleton rows={5} cols={6} />
      </div>
    );
  }

  if (loadError && !pricing) {
    return (
      <div className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-5 sm:space-y-6">
        <ElementErrorState
          title="Dev Console Restricted"
          message={loadError}
          onRetry={() => void loadAllDevData(range)}
          retrying={refreshing}
        />
      </div>
    );
  }

  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 pb-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-neutral-900 text-white text-[11px] font-semibold mb-1.5">
            Reserved Strictly for DEV
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-900">
            Dev Profit, Meta Wholesale Costs & Ops
          </h1>
          <p className="text-[13.5px] leading-relaxed text-neutral-600 mt-1">
            Private developer view of net profit, actual Meta & AI wholesale costs, DEV account management, and nightly database backups.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/dashboard/claude-usage"
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8"
          >
            <IndianRupee className="w-3.5 h-3.5 text-[#008069]" />
            <span>Claude API Usage &amp; Spend</span>
          </Link>
          <Link
            href="/dashboard/ai-logs"
            className="cc-btn cc-btn-sm bg-neutral-900 hover:bg-neutral-800 text-white min-h-11 sm:min-h-8"
          >
            <FileCode className="w-3.5 h-3.5" />
            <span>Open AI Logs (ai.logs)</span>
          </Link>
          <button
            type="button"
            onClick={() => void loadAllDevData(range)}
            disabled={refreshing}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            disabled={runningBackup}
            onClick={() => void handleRunBackupNow()}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-60"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{runningBackup ? "Backing up..." : "Back Up Now"}</span>
          </button>
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="p-3.5 rounded-md bg-rose-50 border border-rose-200 text-xs font-medium text-rose-800"
        >
          {actionError}
        </div>
      )}

      {statusBanner && (
        <div
          role="status"
          aria-live="polite"
          className="p-3.5 rounded-md bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-900"
        >
          {statusBanner}
        </div>
      )}

      <div
        role="tablist"
        aria-label="Developer tools sections"
        className="flex flex-wrap items-center gap-2 border-b border-neutral-200 pb-3"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "profit"}
          onClick={() => setActiveTab("profit")}
          className={`cc-btn cc-btn-sm min-h-11 sm:min-h-9 cursor-pointer ${
            activeTab === "profit"
              ? "bg-neutral-900 text-white"
              : "cc-btn-secondary text-neutral-700"
          }`}
        >
          <IndianRupee className="w-3.5 h-3.5" />
          <span>Profit, Meta Costs & Analytics</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "devs"}
          onClick={() => setActiveTab("devs")}
          className={`cc-btn cc-btn-sm min-h-11 sm:min-h-9 cursor-pointer ${
            activeTab === "devs"
              ? "bg-neutral-900 text-white"
              : "cc-btn-secondary text-neutral-700"
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>Dev Accounts ({devAccounts.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "backups"}
          onClick={() => setActiveTab("backups")}
          className={`cc-btn cc-btn-sm min-h-11 sm:min-h-9 cursor-pointer ${
            activeTab === "backups"
              ? "bg-neutral-900 text-white"
              : "cc-btn-secondary text-neutral-700"
          }`}
        >
          <HardDrive className="w-3.5 h-3.5" />
          <span>Daily Backups & Databases</span>
        </button>
      </div>

      {activeTab === "profit" && pricing && (
        <DevProfitTab
          pricing={pricing}
          analytics={analytics}
          range={range}
          onRangeChange={setRange}
          savingRates={savingRates}
          onApplyProfitableMarketingRate={handleApplyProfitableMarketingRate}
          onSavedRates={handleRefreshAll}
          onFlashBanner={flashBanner}
          onActionError={setActionError}
        />
      )}

      {activeTab === "devs" && (
        <DevAccountsTab
          devAccounts={devAccounts}
          onAccountCreated={handleDevMessageAndReload}
        />
      )}

      {activeTab === "backups" && (
        <DevBackupsTab
          loading={loading}
          backupLogs={backupLogs}
          databases={databases}
          backupConfig={backupConfig}
          onSavedBackup={handleDevMessageAndReload}
          onActionError={setActionError}
        />
      )}
    </div>
  );
}
