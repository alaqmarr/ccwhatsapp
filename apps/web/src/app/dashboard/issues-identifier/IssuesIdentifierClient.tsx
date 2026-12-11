"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Wrench,
} from "lucide-react";
import type { EcosystemIssuesAuditReport } from "./issues-types";
import { IssuesSiteHealthCards } from "./IssuesSiteHealthCards";
import { IssuesSystemHealthPanel, type IssuesAutoFixType } from "./IssuesSystemHealthPanel";
import { IssuesAcrioConsole } from "./IssuesAcrioConsole";
import { IssuesFindingsList } from "./IssuesFindingsList";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";

export function IssuesIdentifierClient({
  initialData,
  initialError,
}: {
  initialData?: EcosystemIssuesAuditReport | null;
  initialError?: string;
}) {
  const [report, setReport] = useState<EcosystemIssuesAuditReport | null>(
    initialData ?? null
  );
  const [loading, setLoading] = useState(!initialData && !initialError);
  const [scanning, setScanning] = useState(false);
  const [fixing, setFixing] = useState<string | null>(null);
  const [askingAcrio, setAskingAcrio] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMsg, setErrorMsg] = useState(initialError || "");
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const auditAbortRef = useRef<AbortController | null>(null);

  const [severityFilter, setSeverityFilter] = useState<string>("ALL");
  const [siteFilter, setSiteFilter] = useState<string>("ALL");
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");
  const issUrlHydratedRef = useRef(false);
  const issFromPopstateRef = useRef(false);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchQuery]);

  useEffect(() => {
    const sp = getClientSearchParams();
    const sev = sp.get("severity")?.trim();
    if (sev) setSeverityFilter(sev);
    const st = sp.get("site")?.trim();
    if (st) setSiteFilter(st);
    const cat = sp.get("category")?.trim();
    if (cat) setCategoryFilter(cat);
    const qParam = sp.get("q");
    if (qParam && qParam.trim()) {
      setSearchQuery(qParam);
      setDebouncedSearch(qParam);
    }
    issUrlHydratedRef.current = true;
  }, []);

  usePopstateSync((params) => {
    issFromPopstateRef.current = true;
    setSeverityFilter(params.get("severity")?.trim() || "ALL");
    setSiteFilter(params.get("site")?.trim() || "ALL");
    setCategoryFilter(params.get("category")?.trim() || "ALL");
    const qVal = params.get("q") || "";
    setSearchQuery(qVal);
    setDebouncedSearch(qVal);
    setTimeout(() => {
      issFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!issUrlHydratedRef.current || issFromPopstateRef.current) return;
    syncUrlParams(
      {
        severity: severityFilter !== "ALL" ? severityFilter : null,
        site: siteFilter !== "ALL" ? siteFilter : null,
        category: categoryFilter !== "ALL" ? categoryFilter : null,
        q: debouncedSearch.trim() || null,
      },
      "replace"
    );
  }, [severityFilter, siteFilter, categoryFilter, debouncedSearch]);

  useEffect(() => {
    return () => {
      if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
      auditAbortRef.current?.abort();
    };
  }, []);

  const runAudit = useCallback(async (forceFresh = false) => {
    auditAbortRef.current?.abort();
    const controller = new AbortController();
    auditAbortRef.current = controller;
    setScanning(true);
    setErrorMsg("");
    try {
      const res = await fetch(
        `/api/dev/issues-identifier${forceFresh ? "?fresh=1" : ""}`,
        { cache: "no-store", signal: controller.signal }
      );
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error || "Could not run Issues Identifier scan.");
        return;
      }
      setReport(data.report);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      setErrorMsg("Network error while scanning ecosystem.");
    } finally {
      if (auditAbortRef.current === controller) {
        auditAbortRef.current = null;
        setLoading(false);
        setScanning(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!initialData && !initialError) {
      void runAudit(false);
    }
  }, [initialData, initialError, runAudit]);

  const handleAutoFix = useCallback(
    async (fixType: IssuesAutoFixType) => {
      if (fixing) return;
      setFixing(fixType);
      setStatusMessage("");
      setErrorMsg("");
      try {
        const res = await fetch("/api/dev/issues-identifier", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "auto_fix", fixType }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
          setErrorMsg(data?.error || "Auto-fix failed.");
          return;
        }
        if (data.report) setReport(data.report);
        setStatusMessage(data.message || "Auto-fix completed.");
        if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
        statusTimerRef.current = setTimeout(() => setStatusMessage(""), 6000);
      } catch {
        setErrorMsg("Network error while running auto-fix.");
      } finally {
        setFixing(null);
      }
    },
    [fixing]
  );

  const handleAskAcrio = useCallback(
    async (promptText: string) => {
      const q = promptText.trim();
      if (!q || askingAcrio) return;
      setAskingAcrio(true);
      setErrorMsg("");
      try {
        const res = await fetch("/api/dev/issues-identifier", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "ask_acrio", prompt: q }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
          setErrorMsg(data?.error || "ACRIO analysis failed.");
          return;
        }
        if (data.report) setReport(data.report);
      } catch {
        setErrorMsg("Network error while asking ACRIO.");
      } finally {
        setAskingAcrio(false);
      }
    },
    [askingAcrio]
  );

  const handleToggleSite = useCallback((site: string) => {
    setSiteFilter((prev) => (prev === site ? "ALL" : site));
  }, []);

  const handleExportJson = () => {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `acrio-ecosystem-audit-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredIssues = useMemo(() => {
    if (!report) return [];
    const q = searchQuery.trim().toLowerCase();
    return report.issues.filter((iss) => {
      if (severityFilter !== "ALL" && iss.severity !== severityFilter) {
        return false;
      }
      if (siteFilter !== "ALL" && iss.site !== siteFilter) {
        return false;
      }
      if (categoryFilter !== "ALL" && iss.category !== categoryFilter) {
        return false;
      }
      if (q) {
        const hay =
          `${iss.title} ${iss.detail} ${iss.affectedEntity} ${iss.skuOrCode || ""} ${iss.sourceUrl || ""} ${iss.targetUrl || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [report, severityFilter, siteFilter, categoryFilter, searchQuery]);

  return (
    <div className="p-4 sm:p-6 space-y-5 w-full">
      <div className="border-b border-neutral-200 pb-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-2 py-0.5 rounded bg-neutral-900 text-white text-[11px] font-semibold">
              DEV MODE
            </span>
            <h1 className="text-lg sm:text-xl font-extrabold text-neutral-900 tracking-tight flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-[#008069]" />
              <span>ACRIO Ecosystem Issues Identifier</span>
            </h1>
          </div>
          <p className="text-xs text-neutral-600">
            Cross-site link auditor, R2 media &amp; variant photo verifier,
            pricing/spec discrepancy scanner, and live AI diagnostic console
            across{" "}
            <span className="font-mono font-semibold text-neutral-800">
              classicconcepts.in
            </span>
            ,{" "}
            <span className="font-mono font-semibold text-neutral-800">
              classicedge.in
            </span>
            ,{" "}
            <span className="font-mono font-semibold text-neutral-800">
              ccapl.cc
            </span>
            , and{" "}
            <span className="font-mono font-semibold text-neutral-800">
              chat.ccapl.cc
            </span>
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={scanning}
            onClick={() => void runAudit(true)}
            className="cc-btn cc-btn-sm bg-neutral-900 hover:bg-neutral-800 text-white min-h-11 sm:min-h-8 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${scanning ? "animate-spin" : ""}`}
            />
            <span>
              {scanning ? "Scanning Ecosystem..." : "Run Fresh Deep Scan"}
            </span>
          </button>

          <button
            type="button"
            disabled={Boolean(fixing)}
            onClick={() => void handleAutoFix("SYNC_SHORTLINKS")}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 disabled:opacity-50 cursor-pointer"
          >
            {fixing === "SYNC_SHORTLINKS" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Wrench className="w-3.5 h-3.5" />
            )}
            <span>Auto-Fix &amp; Sync Shortlinks</span>
          </button>

          <button
            type="button"
            disabled={Boolean(fixing)}
            onClick={() => void handleAutoFix("REFRESH_CATALOG_CACHE")}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 disabled:opacity-50 cursor-pointer"
          >
            {fixing === "REFRESH_CATALOG_CACHE" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>Flush &amp; Reload Caches</span>
          </button>

          {report && (
            <button
              type="button"
              onClick={handleExportJson}
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export JSON</span>
            </button>
          )}
        </div>
      </div>

      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {report && (
        <IssuesSiteHealthCards
          report={report}
          siteFilter={siteFilter}
          onToggleSite={handleToggleSite}
        />
      )}

      {report?.systemHealth && (
        <IssuesSystemHealthPanel
          systemHealth={report.systemHealth}
          fixing={fixing}
          onAutoFix={handleAutoFix}
        />
      )}

      <IssuesAcrioConsole
        askingAcrio={askingAcrio}
        report={report}
        onAskAcrio={handleAskAcrio}
      />

      <IssuesFindingsList
        severityFilter={severityFilter}
        setSeverityFilter={setSeverityFilter}
        categoryFilter={categoryFilter}
        setCategoryFilter={setCategoryFilter}
        siteFilter={siteFilter}
        setSiteFilter={setSiteFilter}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        loading={loading}
        filteredIssues={filteredIssues}
        fixing={fixing}
        onAutoFix={handleAutoFix}
      />
    </div>
  );
}
