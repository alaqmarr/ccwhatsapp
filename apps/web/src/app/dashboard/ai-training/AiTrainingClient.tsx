"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { BookOpen, FileText, FlaskConical, Megaphone, RefreshCw, ShieldAlert } from "lucide-react";
import { AiThinkingOrb, CardListSkeleton, ConfirmDialog, ElementErrorState } from "@cc/ui";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";
import { AiTrainingExamplesTab } from "./AiTrainingExamplesTab";
import type {
  AiTrainingInitialData,
  CatalogProductOption,
  CompanyDoc,
  CtwaAdMapping,
  RecentQuestionItem,
  TrainingExample,
  TrainingRule,
  WebsiteDoc,
} from "./ai-training-types";

const AiTrainingRulesTab = dynamic(() => import("./AiTrainingRulesTab"), {
  loading: () => <CardListSkeleton rows={4} />,
});

const AiTrainingDocsTab = dynamic(() => import("./AiTrainingDocsTab"), {
  loading: () => <CardListSkeleton rows={4} />,
});

const AiTrainingAdMapsTab = dynamic(() => import("./AiTrainingAdMapsTab"), {
  loading: () => <CardListSkeleton rows={4} />,
});

const AiTrainingSimulatorTab = dynamic(() => import("./AiTrainingSimulatorTab"), {
  loading: () => <CardListSkeleton rows={4} />,
});

export function AiTrainingClient({
  initialData,
}: {
  initialData?: AiTrainingInitialData;
}) {
  const [tab, setTab] = useState<"QA" | "RULES" | "DOCS" | "AD_MAPS" | "SIMULATOR">("QA");
  const [canEdit, setCanEdit] = useState<boolean>(initialData?.canEdit ?? true);
  const [examples, setExamples] = useState<TrainingExample[]>(initialData?.examples ?? []);
  const [rules, setRules] = useState<TrainingRule[]>(initialData?.rules ?? []);
  const [adMappings, setAdMappings] = useState<CtwaAdMapping[]>(initialData?.adMappings ?? []);
  const [companyDocs, setCompanyDocs] = useState<CompanyDoc[]>(initialData?.documents ?? []);
  const [websiteDocs, setWebsiteDocs] = useState<WebsiteDoc[]>(initialData?.websiteDocuments ?? []);
  const [products, setProducts] = useState<CatalogProductOption[]>(initialData?.products ?? []);
  const [recentQuestions, setRecentQuestions] = useState<RecentQuestionItem[]>(
    initialData?.recentCustomerQuestions ?? []
  );
  const [loading, setLoading] = useState(!initialData);
  const [simBusy, setSimBusy] = useState(false);
  const [toast, setToast] = useState("");

  const [editExId, setEditExId] = useState<string | null>(null);
  const [editRuleId, setEditRuleId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    kind: "example" | "rule";
    id: string;
  } | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [togglingId, setTogglingId] = useState("");
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [aitUrlHydrated, setAitUrlHydrated] = useState(false);
  const aitFromPopstateRef = useRef(false);
  const pendingEditExRef = useRef<string | null>(null);
  const pendingEditRuleRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(""), 3200);
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [res, docsRes] = await Promise.all([
        fetch("/api/ai-training", { cache: "no-store" }),
        fetch("/api/company-documents", { cache: "no-store" }),
      ]);
      const data = await res.json().catch(() => ({}));
      const docsData = await docsRes.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setLoadError(data.error || "Could not load AI training entries.");
        return;
      }
      setExamples(data.examples || []);
      setRules(data.rules || []);
      setAdMappings(data.adMappings || []);
      if (typeof data.canEdit === "boolean") {
        setCanEdit(data.canEdit);
      }
      setProducts(data.products || []);
      setRecentQuestions(data.recentCustomerQuestions || []);
      if (docsRes.ok && docsData.ok) {
        setCompanyDocs(docsData.documents || []);
        setWebsiteDocs(docsData.websiteDocuments || []);
      } else if (!docsRes.ok) {
        setLoadError(docsData.error || "Could not load company documents.");
      }
    } catch {
      setLoadError("Network error while loading AI Training Studio.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!initialData) {
      void loadData();
    }
  }, [initialData, loadData]);

  useEffect(() => {
    const sp = getClientSearchParams();
    const t = (sp.get("tab") || "").toUpperCase();
    if (t === "QA" || t === "RULES" || t === "DOCS" || t === "AD_MAPS" || t === "SIMULATOR") {
      setTab(t);
    }
    const exId = sp.get("editEx")?.trim();
    if (exId) pendingEditExRef.current = exId;
    const rlId = sp.get("editRule")?.trim();
    if (rlId) pendingEditRuleRef.current = rlId;
    setAitUrlHydrated(true);
  }, []);

  useEffect(() => {
    const exId = pendingEditExRef.current;
    if (!exId || loading) return;
    pendingEditExRef.current = null;
    const match = examples.find((e) => e.id === exId);
    if (match) {
      startEditExample(match);
    }
  }, [examples, loading]);

  useEffect(() => {
    const rlId = pendingEditRuleRef.current;
    if (!rlId || loading) return;
    pendingEditRuleRef.current = null;
    const match = rules.find((r) => r.id === rlId);
    if (match) {
      setEditRuleId(match.id);
      setTab("RULES");
    }
  }, [rules, loading]);

  usePopstateSync((params) => {
    aitFromPopstateRef.current = true;
    const t = (params.get("tab") || "").toUpperCase();
    setTab(
      t === "RULES" || t === "DOCS" || t === "AD_MAPS" || t === "SIMULATOR"
        ? t
        : "QA"
    );
    const exId = params.get("editEx")?.trim() || null;
    if (exId) {
      const match = examples.find((e) => e.id === exId);
      if (match) startEditExample(match);
    } else {
      pendingEditExRef.current = null;
      setEditExId(null);
    }
    const rlId = params.get("editRule")?.trim() || null;
    if (rlId) {
      const match = rules.find((r) => r.id === rlId);
      if (match) {
        setEditRuleId(match.id);
      }
    } else {
      pendingEditRuleRef.current = null;
      setEditRuleId(null);
    }
    setTimeout(() => {
      aitFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!aitUrlHydrated || aitFromPopstateRef.current) return;
    if (pendingEditExRef.current || pendingEditRuleRef.current) return;
    syncUrlParams(
      {
        tab: tab !== "QA" ? tab : null,
        editEx: editExId || null,
        editRule: editRuleId || null,
      },
      "push"
    );
  }, [aitUrlHydrated, tab, editExId, editRuleId]);

  const startEditExample = useCallback((ex: TrainingExample) => {
    setEditExId(ex.id);
    setTab("QA");
  }, []);

  const cancelEditExample = useCallback(() => {
    setEditExId(null);
  }, []);

  const cancelEditRule = useCallback(() => {
    setEditRuleId(null);
  }, []);

  const startEditRule = useCallback((r: TrainingRule) => {
    setEditRuleId(r.id);
  }, []);

  const handleSelectTab = useCallback(
    (nextTab: "QA" | "RULES" | "DOCS" | "AD_MAPS" | "SIMULATOR") => {
      setTab(nextTab);
    if (nextTab !== "QA") {
      pendingEditExRef.current = null;
      setEditExId(null);
    }
    if (nextTab !== "RULES") {
      pendingEditRuleRef.current = null;
      setEditRuleId(null);
    }
  }, []);

  const toggleExample = useCallback(
    async (ex: TrainingExample) => {
      if (togglingId) return;
      setTogglingId(ex.id);
      const nextEnabled = !ex.isEnabled;
      try {
        const res = await fetch("/api/ai-training", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "upsert_example",
            ...ex,
            isEnabled: nextEnabled,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          notify(data.error || "Could not update training entry.");
          return;
        }
        setExamples((prev) =>
          prev.map((item) =>
            item.id === ex.id ? { ...item, isEnabled: nextEnabled } : item
          )
        );
      } catch {
        notify("Network error while updating training entry.");
      } finally {
        setTogglingId("");
      }
    },
    [notify, togglingId]
  );

  const removeExample = useCallback((id: string) => {
    setPendingDelete({ kind: "example", id });
  }, []);

  const toggleRule = useCallback(
    async (r: TrainingRule) => {
      if (togglingId) return;
      setTogglingId(r.id);
      const nextEnabled = !r.isEnabled;
      try {
        const res = await fetch("/api/ai-training", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "upsert_rule",
            ...r,
            isEnabled: nextEnabled,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          notify(data.error || "Could not update rule.");
          return;
        }
        setRules((prev) =>
          prev.map((item) =>
            item.id === r.id ? { ...item, isEnabled: nextEnabled } : item
          )
        );
      } catch {
        notify("Network error while updating rule.");
      } finally {
        setTogglingId("");
      }
    },
    [notify, togglingId]
  );

  const removeRule = useCallback((id: string) => {
    setPendingDelete({ kind: "rule", id });
  }, []);

  async function confirmDeleteItem() {
    if (!pendingDelete || deletingItem) return;
    setDeletingItem(true);
    try {
      const action =
        pendingDelete.kind === "example" ? "delete_example" : "delete_rule";
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: pendingDelete.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        notify(data.error || "Could not delete item.");
        return;
      }
      if (pendingDelete.kind === "example") {
        notify("Training example removed.");
        if (editExId === pendingDelete.id) setEditExId(null);
      } else {
        notify("Rule removed.");
        if (editRuleId === pendingDelete.id) setEditRuleId(null);
      }
      setPendingDelete(null);
      await loadData();
    } catch {
      notify("Network error while deleting item.");
    } finally {
      setDeletingItem(false);
    }
  }

  const editingExample = useMemo(
    () => (editExId ? examples.find((e) => e.id === editExId) ?? null : null),
    [editExId, examples]
  );
  const editingRule = useMemo(
    () => (editRuleId ? rules.find((r) => r.id === editRuleId) ?? null : null),
    [editRuleId, rules]
  );

  return (
    <div className="p-4 sm:p-6 w-full space-y-6">
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm z-50 px-4 py-2.5 rounded-lg bg-neutral-900 text-white text-xs font-semibold shadow-xl text-center sm:text-left [overflow-wrap:anywhere]"
        >
          {toast}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 pb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200/80 text-neutral-800 flex items-center justify-center shrink-0">
            <AiThinkingOrb
              state="shaping"
              size={20}
              theme="light"
              paused={!loading && !simBusy}
              label="ACRIO AI Training Studio"
            />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-neutral-900">
              AI Training Studio (ACRIO)
            </h1>
            <p className="text-xs text-neutral-600">
              Give ACRIO instructions on what to do for specific situations, save verified fixed answers, set strict rules, and test replies before going live.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void loadData()}
          className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {loadError && (
        <ElementErrorState
          compact
          title="Could not load AI Training Studio"
          message={loadError}
          onRetry={() => void loadData()}
          retrying={loading}
        />
      )}

      <div
        role="tablist"
        aria-label="AI Training sections"
        className="flex flex-wrap items-center gap-2 border-b border-neutral-200 pb-3"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "QA"}
          onClick={() => handleSelectTab("QA")}
          className={`min-h-11 sm:min-h-9 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
            tab === "QA"
              ? "bg-neutral-900 text-white"
              : "bg-white border border-neutral-200 text-neutral-700 hover:bg-neutral-50"
          }`}
        >
          <BookOpen className="w-3.5 h-3.5" />
          <span>Instructions &amp; Q&amp;A ({examples.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "RULES"}
          onClick={() => handleSelectTab("RULES")}
          className={`min-h-11 sm:min-h-9 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
            tab === "RULES"
              ? "bg-neutral-900 text-white"
              : "bg-white border border-neutral-200 text-neutral-700 hover:bg-neutral-50"
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          <span>Behavior Rules ({rules.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "DOCS"}
          onClick={() => handleSelectTab("DOCS")}
          className={`min-h-11 sm:min-h-9 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
            tab === "DOCS"
              ? "bg-neutral-900 text-white"
              : "bg-white border border-neutral-200 text-neutral-700 hover:bg-neutral-50"
          }`}
        >
          <FileText className="w-3.5 h-3.5" />
          <span>Company Documents ({companyDocs.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "AD_MAPS"}
          onClick={() => handleSelectTab("AD_MAPS")}
          className={`min-h-11 sm:min-h-9 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
            tab === "AD_MAPS"
              ? "bg-neutral-900 text-white"
              : "bg-white border border-neutral-200 text-neutral-700 hover:bg-neutral-50"
          }`}
        >
          <Megaphone className="w-3.5 h-3.5" />
          <span>Ad-to-Product Map ({adMappings.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "SIMULATOR"}
          onClick={() => handleSelectTab("SIMULATOR")}
          className={`min-h-11 sm:min-h-9 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
            tab === "SIMULATOR"
              ? "bg-[#008069] text-white"
              : "bg-[#e8f5f0] border border-[#a7dfd0] text-[#005c4b] hover:bg-[#d7efe6]"
          }`}
        >
          <FlaskConical className="w-3.5 h-3.5" />
          <span>Test AI Live (Multi-Turn Simulator)</span>
        </button>
      </div>

      {tab === "QA" && (
        <AiTrainingExamplesTab
          examples={examples}
          products={products}
          recentQuestions={recentQuestions}
          editingExample={editingExample}
          togglingId={togglingId}
          notify={notify}
          onSaved={loadData}
          onCancelEdit={cancelEditExample}
          onStartEditExample={startEditExample}
          onToggleExample={toggleExample}
          onRemoveExample={removeExample}
        />
      )}

      {tab === "RULES" && (
        <AiTrainingRulesTab
          rules={rules}
          editingRule={editingRule}
          togglingId={togglingId}
          notify={notify}
          onSaved={loadData}
          onCancelEdit={cancelEditRule}
          onStartEditRule={startEditRule}
          onToggleRule={toggleRule}
          onRemoveRule={removeRule}
        />
      )}

      {tab === "SIMULATOR" && (
        <AiTrainingSimulatorTab
          notify={notify}
          onBusyChange={setSimBusy}
        />
      )}

      {tab === "DOCS" && (
        <AiTrainingDocsTab
          canManageDocs={canEdit}
          companyDocs={companyDocs}
          websiteDocs={websiteDocs}
          notify={notify}
          onReload={loadData}
        />
      )}

      {tab === "AD_MAPS" && (
        <AiTrainingAdMapsTab
          adMappings={adMappings}
          products={products}
          canEdit={canEdit}
          notify={notify}
          onReload={loadData}
        />
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={
          pendingDelete?.kind === "example"
            ? "Delete training instruction?"
            : "Delete AI rule?"
        }
        description="This removes the item from ACRIO training memory and cannot be undone."
        confirmLabel="Delete"
        destructive
        busy={deletingItem}
        onConfirm={() => void confirmDeleteItem()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
