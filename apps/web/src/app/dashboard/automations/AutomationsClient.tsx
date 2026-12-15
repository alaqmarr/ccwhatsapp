"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Zap } from "lucide-react";
import {
  CardListSkeleton,
  ConfirmDialog,
  ElementErrorState,
} from "@cc/ui";
import {
  STARTER_PRESETS,
  type AutomationRule,
  type TeamOption,
  type TemplateOption,
} from "./automations-types";
import { AutomationSimulatorCard } from "./AutomationSimulatorCard";
import { AutomationRuleCard } from "./AutomationRuleCard";
import { AutomationRuleBuilderPanel } from "./AutomationRuleBuilderPanel";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";

export function AutomationsClient({
  initialData,
}: {
  initialData?: {
    teams: TeamOption[];
    approvedTemplates: TemplateOption[];
    automations: AutomationRule[];
  };
}) {
  const [loading, setLoading] = useState<boolean>(!initialData);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string>("");

  const [rules, setRules] = useState<AutomationRule[]>(
    initialData?.automations ?? []
  );
  const [teams, setTeams] = useState<TeamOption[]>(initialData?.teams ?? []);
  const [approvedTemplates, setApprovedTemplates] = useState<TemplateOption[]>(
    initialData?.approvedTemplates ?? []
  );

  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [presetRequest, setPresetRequest] = useState<{
    nonce: number;
    preset: (typeof STARTER_PRESETS)[number];
  } | null>(null);
  const [notice, setNotice] = useState<string>("");
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<boolean>(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [autoUrlHydrated, setAutoUrlHydrated] = useState(false);
  const autoFromPopstateRef = useRef(false);
  const pendingEditRuleRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(""), 3500);
  }, []);

  const loadRules = useCallback(async () => {
    setRefreshing(true);
    setLoadError("");
    try {
      const res = await fetch("/api/automations", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setRules(data.automations || []);
        if (Array.isArray(data.teams)) setTeams(data.teams);
        if (Array.isArray(data.approvedTemplates)) {
          setApprovedTemplates(data.approvedTemplates);
        }
      } else {
        setLoadError(
          data.error || "Could not load auto-reply rules right now."
        );
      }
    } catch {
      setLoadError(
        "Network error while loading auto-reply rules. Will retry automatically."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!initialData) {
      void loadRules();
    }
  }, [initialData, loadRules]);

  useEffect(() => {
    const sp = getClientSearchParams();
    const editId = sp.get("edit")?.trim();
    if (editId) pendingEditRuleRef.current = editId;
    setAutoUrlHydrated(true);
  }, []);

  useEffect(() => {
    const editId = pendingEditRuleRef.current;
    if (!editId || loading) return;
    pendingEditRuleRef.current = null;
    const match = rules.find((r) => r.id === editId);
    if (match) {
      setEditingRuleId(match.id);
    }
  }, [loading, rules]);

  usePopstateSync((params) => {
    autoFromPopstateRef.current = true;
    const editId = params.get("edit")?.trim() || null;
    if (editId) {
      const match = rules.find((r) => r.id === editId);
      if (match) setEditingRuleId(match.id);
    } else {
      pendingEditRuleRef.current = null;
      setEditingRuleId(null);
    }
    setTimeout(() => {
      autoFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!autoUrlHydrated || autoFromPopstateRef.current) return;
    if (pendingEditRuleRef.current) return;
    syncUrlParams(
      { edit: editingRuleId || null },
      editingRuleId ? "push" : "replace"
    );
  }, [autoUrlHydrated, editingRuleId]);

  const cancelEdit = useCallback(() => {
    setEditingRuleId(null);
  }, []);

  const startEditRule = useCallback((rule: AutomationRule) => {
    setEditingRuleId(rule.id);
  }, []);

  const toggleRule = useCallback(
    async (rule: AutomationRule) => {
      if (togglingId) return;
      setTogglingId(rule.id);
      const nextEnabled = !rule.isEnabled;
      try {
        const res = await fetch("/api/automations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "toggle",
            id: rule.id,
            isEnabled: nextEnabled,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          setRules((prev) =>
            prev.map((item) =>
              item.id === rule.id ? { ...item, isEnabled: nextEnabled } : item
            )
          );
        } else {
          flashNotice(data.error || "Admin permission required.");
        }
      } catch {
        flashNotice("Network error while updating rule.");
      } finally {
        setTogglingId(null);
      }
    },
    [flashNotice, togglingId]
  );

  const [pendingDeleteRule, setPendingDeleteRule] =
    useState<AutomationRule | null>(null);

  const deleteRule = useCallback((rule: AutomationRule) => {
    setPendingDeleteRule(rule);
  }, []);

  async function executeDeleteRule(rule: AutomationRule) {
    setDeleting(true);
    try {
      const res = await fetch("/api/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", id: rule.id }),
      });
      const data = await res.json().catch(() => ({}));
      setPendingDeleteRule(null);
      if (res.ok && data.ok) {
        if (editingRuleId === rule.id) setEditingRuleId(null);
        flashNotice("Rule deleted.");
        await loadRules();
      } else {
        flashNotice(data.error || "Could not delete rule.");
      }
    } catch {
      setPendingDeleteRule(null);
      flashNotice("Network error while deleting rule.");
    } finally {
      setDeleting(false);
    }
  }

  const editingRule = useMemo(
    () =>
      editingRuleId
        ? rules.find((r) => r.id === editingRuleId) ?? null
        : null,
    [editingRuleId, rules]
  );

  return (
    <div className="w-full p-3.5 sm:p-4 lg:p-6 space-y-5 sm:space-y-6 bg-neutral-50 min-h-dvh">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 pb-4">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-neutral-900 flex items-center gap-2">
            <Zap className="w-6 h-6 text-[#008069]" />
            <span>Instant Auto-Replies &amp; Routing Rules</span>
          </h1>
          <p className="text-xs sm:text-[13.5px] leading-relaxed text-neutral-600 mt-1">
            Auto-reply rules run before ACRIO AI. Matching common questions
            (GST, hours, order tracking, quick-reply buttons, or urgent bulk
            handoffs) gives customers an immediate answer.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {notice && (
            <div
              role="status"
              aria-live="polite"
              className="px-3.5 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-950"
            >
              {notice}
            </div>
          )}
          <button
            type="button"
            onClick={() => loadRules()}
            disabled={refreshing}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-neutral-200 px-4 py-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold text-neutral-700">
          1-Click Starter Templates:
        </span>
        {STARTER_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => {
              setEditingRuleId(null);
              setPresetRequest({ nonce: Date.now(), preset });
              flashNotice(
                `Loaded "${preset.label}" into the builder on the right.`
              );
            }}
            className="min-h-11 sm:min-h-8 px-2.5 py-1 rounded-lg bg-neutral-100 hover:bg-[#e7fce3] hover:text-[#008069] text-neutral-800 font-medium cursor-pointer transition-colors"
          >
            + {preset.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-5">
          <AutomationSimulatorCard onNotice={flashNotice} />

          <div className="space-y-3">
            {loading ? (
              <CardListSkeleton rows={4} />
            ) : loadError ? (
              <ElementErrorState
                title="Could not load auto-reply rules"
                message={loadError}
                onRetry={() => loadRules()}
                retrying={refreshing}
              />
            ) : rules.length === 0 ? (
              <div className="bg-white rounded-xl border border-neutral-200 p-6 text-center text-xs text-neutral-500">
                No auto-reply rules yet. Pick a 1-click starter above or create
                one on the right.
              </div>
            ) : (
              rules.map((r) => (
                <AutomationRuleCard
                  key={r.id}
                  rule={r}
                  onEdit={startEditRule}
                  onDelete={deleteRule}
                  onToggle={toggleRule}
                  toggling={togglingId === r.id}
                />
              ))
            )}
          </div>
        </div>

        <AutomationRuleBuilderPanel
          editingRule={editingRule}
          presetRequest={presetRequest}
          teams={teams}
          approvedTemplates={approvedTemplates}
          onCancelEdit={cancelEdit}
          onSaved={loadRules}
          onNotice={flashNotice}
        />
      </div>

      <ConfirmDialog
        open={Boolean(pendingDeleteRule)}
        title="Delete auto-reply rule?"
        description={
          pendingDeleteRule
            ? `Delete auto-reply rule "${pendingDeleteRule.name}"?`
            : ""
        }
        confirmLabel="Delete"
        destructive
        holdToConfirm
        busy={deleting}
        onCancel={() => setPendingDeleteRule(null)}
        onConfirm={() => {
          if (pendingDeleteRule) void executeDeleteRule(pendingDeleteRule);
        }}
      />
    </div>
  );
}
