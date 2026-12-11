"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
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
  SimTurn,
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
  const [docTitle, setDocTitle] = useState("GST Certificate");
  const [docSlug, setDocSlug] = useState("gst-certificate");
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [docCategory, setDocCategory] = useState<"COMPLIANCE" | "CATALOGUE" | "BANKING" | "COMPANY_PROFILE">("COMPLIANCE");
  const [docNumber, setDocNumber] = useState("");
  const [docKeywords, setDocKeywords] = useState("gst, gstin, tax certificate, gst certificate");
  const [docUploading, setDocUploading] = useState(false);
  const [products, setProducts] = useState<CatalogProductOption[]>(initialData?.products ?? []);
  const [recentQuestions, setRecentQuestions] = useState<RecentQuestionItem[]>(
    initialData?.recentCustomerQuestions ?? []
  );
  const [loading, setLoading] = useState(!initialData);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState("");

  // Q&A & Action Instruction editor
  const [editExId, setEditExId] = useState<string | null>(null);
  const [exGuidanceType, setExGuidanceType] = useState<"INSTRUCTION" | "FIXED_ANSWER">("INSTRUCTION");
  const [exTitle, setExTitle] = useState("");
  const [exCategory, setExCategory] = useState("Handling & Routing");
  const [exQuestion, setExQuestion] = useState("");
  const [exAnswer, setExAnswer] = useState("");
  const [exDoNotSay, setExDoNotSay] = useState("");
  const [exProductSlug, setExProductSlug] = useState("");
  const [exPriority, setExPriority] = useState<"HIGH" | "NORMAL">("HIGH");

  // Rule editor
  const [editRuleId, setEditRuleId] = useState<string | null>(null);
  const [ruleTitle, setRuleTitle] = useState("");
  const [ruleText, setRuleText] = useState("");
  const [ruleScope, setRuleScope] = useState<"BOTH" | "CUSTOMER_CHAT" | "STAFF_COPILOT">("BOTH");

  // Simulator state
  const [simTurns, setSimTurns] = useState<SimTurn[]>([]);
  const [simInput, setSimInput] = useState("");
  const [simState, setSimState] = useState<Record<string, unknown> | undefined>(undefined);
  const [simBusy, setSimBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{
    kind: "example" | "rule";
    id: string;
  } | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [togglingId, setTogglingId] = useState("");
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aitUrlHydratedRef = useRef(false);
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
    aitUrlHydratedRef.current = true;
  }, []);

  useEffect(() => {
    const exId = pendingEditExRef.current;
    if (!exId) return;
    const match = examples.find((e) => e.id === exId);
    if (match) {
      pendingEditExRef.current = null;
      startEditExample(match);
    }
  }, [examples]);

  useEffect(() => {
    const rlId = pendingEditRuleRef.current;
    if (!rlId) return;
    const match = rules.find((r) => r.id === rlId);
    if (match) {
      pendingEditRuleRef.current = null;
      setEditRuleId(match.id);
      setRuleTitle(match.title);
      setRuleText(match.ruleText);
      setRuleScope(match.scope);
      setTab("RULES");
    }
  }, [rules]);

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
        setRuleTitle(match.title);
        setRuleText(match.ruleText);
        setRuleScope(match.scope);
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
    if (!aitUrlHydratedRef.current || aitFromPopstateRef.current) return;
    if (pendingEditExRef.current || pendingEditRuleRef.current) return;
    syncUrlParams(
      {
        tab: tab !== "QA" ? tab : null,
        editEx: editExId || null,
        editRule: editRuleId || null,
      },
      "push"
    );
  }, [tab, editExId, editRuleId]);

  function resetExampleForm(defaultMode: "INSTRUCTION" | "FIXED_ANSWER" = "INSTRUCTION") {
    setEditExId(null);
    setExGuidanceType(defaultMode);
    setExTitle("");
    setExCategory(defaultMode === "INSTRUCTION" ? "Handling & Routing" : "Product Knowledge");
    setExQuestion("");
    setExAnswer("");
    setExDoNotSay("");
    setExProductSlug("");
    setExPriority("HIGH");
  }

  function startEditExample(ex: TrainingExample) {
    setEditExId(ex.id);
    setExGuidanceType(ex.guidanceType === "INSTRUCTION" ? "INSTRUCTION" : "FIXED_ANSWER");
    setExTitle(ex.title);
    setExCategory(ex.category);
    setExQuestion(ex.customerQuestion);
    setExAnswer(ex.idealAnswer);
    setExDoNotSay(ex.doNotSay);
    setExProductSlug(ex.productSlug);
    setExPriority(ex.priority);
    setTab("QA");
  }

  async function saveExample(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_example",
          id: editExId || undefined,
          title: exTitle,
          category: exCategory,
          guidanceType: exGuidanceType,
          customerQuestion: exQuestion,
          idealAnswer: exAnswer,
          doNotSay: exDoNotSay,
          productSlug: exProductSlug,
          priority: exPriority,
          isEnabled: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        notify(data.error || "Could not save training entry.");
        return;
      }
      notify(
        editExId
          ? exGuidanceType === "INSTRUCTION"
            ? "Action instruction updated."
            : "Fixed answer updated."
          : exGuidanceType === "INSTRUCTION"
          ? "Action instruction saved."
          : "Fixed answer saved."
      );
      resetExampleForm(exGuidanceType);
      await loadData();
    } catch {
      notify("Network error while saving training entry.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleExample(ex: TrainingExample) {
    if (togglingId) return;
    setTogglingId(ex.id);
    try {
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "upsert_example", ...ex, isEnabled: !ex.isEnabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        notify(data.error || "Could not update training entry.");
        return;
      }
      await loadData();
    } catch {
      notify("Network error while updating training entry.");
    } finally {
      setTogglingId("");
    }
  }

  async function removeExample(id: string) {
    setPendingDelete({ kind: "example", id });
  }

  function resetRuleForm() {
    setEditRuleId(null);
    setRuleTitle("");
    setRuleText("");
    setRuleScope("BOTH");
  }

  async function saveRule(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_rule",
          id: editRuleId || undefined,
          title: ruleTitle,
          ruleText,
          scope: ruleScope,
          isEnabled: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        notify(data.error || "Could not save rule.");
        return;
      }
      notify(editRuleId ? "AI rule updated." : "AI rule saved.");
      resetRuleForm();
      await loadData();
    } catch {
      notify("Network error while saving rule.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleRule(r: TrainingRule) {
    if (togglingId) return;
    setTogglingId(r.id);
    try {
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "upsert_rule", ...r, isEnabled: !r.isEnabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        notify(data.error || "Could not update rule.");
        return;
      }
      await loadData();
    } catch {
      notify("Network error while updating rule.");
    } finally {
      setTogglingId("");
    }
  }

  async function removeRule(id: string) {
    setPendingDelete({ kind: "rule", id });
  }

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
        if (editExId === pendingDelete.id) resetExampleForm();
      } else {
        notify("Rule removed.");
        if (editRuleId === pendingDelete.id) resetRuleForm();
      }
      setPendingDelete(null);
      await loadData();
    } catch {
      notify("Network error while deleting item.");
    } finally {
      setDeletingItem(false);
    }
  }

  async function sendSimulatorTurn(e: React.FormEvent) {
    e.preventDefault();
    const q = simInput.trim();
    if (!q || simBusy) return;
    setSimBusy(true);
    setSimInput("");
    const priorTurns = simTurns.map((t) => ({ role: t.role, text: t.text }));
    setSimTurns((prev) => [...prev, { role: "customer", text: q }]);

    try {
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "simulate", question: q, turns: priorTurns, state: simState }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.result) {
        notify(data.error || "Simulator run failed.");
        return;
      }
      const r = data.result;
      setSimState(r.nextState);
      setSimTurns((prev) => [
        ...prev,
        {
          role: "assistant",
          text: String(r.replyText || ""),
          meta: {
            needsHumanHandoff: Boolean(r.needsHumanHandoff),
            smartCategory: String(r.smartCategory || ""),
            activeProduct: r.nextState?.activeProduct || null,
            productHistory: Array.isArray(r.nextState?.productHistory)
              ? r.nextState.productHistory
              : [],
          },
        },
      ]);
    } catch {
      notify("Network error while running simulator turn.");
    } finally {
      setSimBusy(false);
    }
  }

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
              paused={!loading && !saving && !simBusy}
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
          onClick={() => setTab("QA")}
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
          onClick={() => setTab("RULES")}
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
          onClick={() => setTab("DOCS")}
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
          onClick={() => setTab("AD_MAPS")}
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
          onClick={() => setTab("SIMULATOR")}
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
          togglingId={togglingId}
          form={{
            editExId,
            exGuidanceType,
            setExGuidanceType,
            exTitle,
            setExTitle,
            exCategory,
            setExCategory,
            exQuestion,
            setExQuestion,
            exAnswer,
            setExAnswer,
            exDoNotSay,
            setExDoNotSay,
            exProductSlug,
            setExProductSlug,
            exPriority,
            setExPriority,
            saving,
            onSaveExample: (e) => void saveExample(e),
            onResetForm: resetExampleForm,
            onLoadRecentQuestion: (rq, mode) => {
              setEditExId(null);
              setExGuidanceType(mode);
              setExTitle(
                mode === "INSTRUCTION"
                  ? `Handle: ${rq.question.slice(0, 38)}`
                  : `FAQ: ${rq.question.slice(0, 40)}`
              );
              setExQuestion(rq.question);
              setExAnswer("");
              setExCategory(
                mode === "INSTRUCTION" ? "Handling & Routing" : "Mistake Fix"
              );
              notify(
                mode === "INSTRUCTION"
                  ? "Loaded message to write an action instruction."
                  : "Loaded message to set a fixed answer."
              );
            },
          }}
          onStartEditExample={startEditExample}
          onToggleExample={(ex) => void toggleExample(ex)}
          onRemoveExample={(id) => void removeExample(id)}
        />
      )}

      {tab === "RULES" && (
        <AiTrainingRulesTab
          rules={rules}
          editRuleId={editRuleId}
          ruleTitle={ruleTitle}
          setRuleTitle={setRuleTitle}
          ruleText={ruleText}
          setRuleText={setRuleText}
          ruleScope={ruleScope}
          setRuleScope={setRuleScope}
          saving={saving}
          togglingId={togglingId}
          onSaveRule={(e) => void saveRule(e)}
          onResetRuleForm={resetRuleForm}
          onStartEditRule={(r) => {
            setEditRuleId(r.id);
            setRuleTitle(r.title);
            setRuleText(r.ruleText);
            setRuleScope(r.scope);
          }}
          onToggleRule={(r) => void toggleRule(r)}
          onRemoveRule={(id) => void removeRule(id)}
        />
      )}

      {tab === "SIMULATOR" && (
        <AiTrainingSimulatorTab
          simTurns={simTurns}
          simInput={simInput}
          setSimInput={setSimInput}
          simState={simState}
          simBusy={simBusy}
          onSendTurn={(e) => void sendSimulatorTurn(e)}
          onReset={() => {
            setSimTurns([]);
            setSimState(undefined);
          }}
        />
      )}

      {tab === "DOCS" && (
        <AiTrainingDocsTab
          canManageDocs={canEdit}
          companyDocs={companyDocs}
          websiteDocs={websiteDocs}
          docTitle={docTitle}
          setDocTitle={setDocTitle}
          docSlug={docSlug}
          setDocSlug={setDocSlug}
          slugManuallyEdited={slugManuallyEdited}
          setSlugManuallyEdited={setSlugManuallyEdited}
          docCategory={docCategory}
          setDocCategory={setDocCategory}
          docNumber={docNumber}
          setDocNumber={setDocNumber}
          docKeywords={docKeywords}
          setDocKeywords={setDocKeywords}
          docUploading={docUploading}
          setDocUploading={setDocUploading}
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
