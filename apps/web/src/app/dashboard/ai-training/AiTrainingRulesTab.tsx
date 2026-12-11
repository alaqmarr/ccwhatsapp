"use client";

import React, { useEffect, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { formatRuleScopeLabel, type TrainingRule } from "./ai-training-types";

const SavedRulesList = React.memo(function SavedRulesList({
  rules,
  togglingId,
  onToggleRule,
  onStartEditRule,
  onRemoveRule,
}: {
  rules: TrainingRule[];
  togglingId: string;
  onToggleRule: (r: TrainingRule) => void;
  onStartEditRule: (r: TrainingRule) => void;
  onRemoveRule: (id: string) => void;
}) {
  return (
    <div className="space-y-3">
      {rules.length === 0 ? (
        <div className="p-8 rounded-xl border border-dashed border-neutral-300 bg-white text-center text-xs text-neutral-500">
          No custom rules saved yet. Add instructions here to strictly control tone, quoting, or handoffs.
        </div>
      ) : (
        rules.map((r) => (
          <div
            key={r.id}
            className={`rounded-xl border p-4 bg-white space-y-2 ${
              r.isEnabled ? "border-neutral-200" : "border-neutral-200 opacity-60"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-neutral-900">{r.title}</div>
                <div className="text-[11px] text-neutral-500">
                  Scope: {formatRuleScopeLabel(r.scope)} • {r.createdByName || "Team"}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={togglingId === r.id}
                  onClick={() => onToggleRule(r)}
                  aria-label={r.isEnabled ? `Pause rule ${r.title}` : `Activate rule ${r.title}`}
                  className={`cc-btn cc-btn-sm min-h-11 sm:min-h-8 text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                    r.isEnabled
                      ? "bg-emerald-100 text-emerald-900 border border-emerald-200"
                      : "bg-neutral-200 text-neutral-700 border border-neutral-300"
                  }`}
                >
                  {r.isEnabled ? "Active" : "Paused"}
                </button>
                <button
                  type="button"
                  onClick={() => onStartEditRule(r)}
                  aria-label={`Edit rule ${r.title}`}
                  className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center p-1.5 rounded hover:bg-neutral-100 text-neutral-600 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveRule(r.id)}
                  aria-label={`Delete rule ${r.title}`}
                  className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center p-1.5 rounded hover:bg-red-50 text-red-600 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <p className="text-xs text-neutral-800 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {r.ruleText}
            </p>
          </div>
        ))
      )}
    </div>
  );
});

const AiTrainingRulesTab = React.memo(function AiTrainingRulesTab({
  rules,
  editingRule,
  togglingId = "",
  notify,
  onSaved,
  onCancelEdit,
  onStartEditRule,
  onToggleRule,
  onRemoveRule,
}: {
  rules: TrainingRule[];
  editingRule: TrainingRule | null;
  togglingId?: string;
  notify: (msg: string) => void;
  onSaved: () => Promise<void>;
  onCancelEdit: () => void;
  onStartEditRule: (r: TrainingRule) => void;
  onToggleRule: (r: TrainingRule) => void;
  onRemoveRule: (id: string) => void;
}) {
  const [ruleTitle, setRuleTitle] = useState("");
  const [ruleText, setRuleText] = useState("");
  const [ruleScope, setRuleScope] = useState<"BOTH" | "CUSTOMER_CHAT" | "STAFF_COPILOT">("BOTH");
  const [saving, setSaving] = useState(false);

  function resetRuleForm() {
    onCancelEdit();
    setRuleTitle("");
    setRuleText("");
    setRuleScope("BOTH");
  }

  useEffect(() => {
    if (!editingRule) return;
    setRuleTitle(editingRule.title);
    setRuleText(editingRule.ruleText);
    setRuleScope(editingRule.scope);
  }, [editingRule]);

  async function saveRule(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_rule",
          id: editingRule?.id || undefined,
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
      notify(editingRule ? "AI rule updated." : "AI rule saved.");
      resetRuleForm();
      await onSaved();
    } catch {
      notify("Network error while saving rule.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      <form
        onSubmit={(e) => void saveRule(e)}
        className="rounded-xl border border-neutral-200 bg-white p-5 space-y-4 h-fit shadow-2xs"
      >
        <h2 className="text-sm font-semibold text-neutral-900">
          {editingRule ? "Edit Behavior Rule" : "Add Mandatory AI Instruction"}
        </h2>
        <div>
          <label htmlFor="rule-title" className="block text-[11px] font-medium text-neutral-700 mb-1">
            Rule Title
          </label>
          <input
            id="rule-title"
            type="text"
            required
            value={ruleTitle}
            onChange={(e) => setRuleTitle(e.target.value)}
            placeholder="Never confirm delivery timelines for custom orders without team"
            className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-xs"
          />
        </div>
        <div>
          <label htmlFor="rule-scope" className="block text-[11px] font-medium text-neutral-700 mb-1">
            Applies To
          </label>
          <select
            id="rule-scope"
            value={ruleScope}
            onChange={(e) =>
              setRuleScope(e.target.value as "BOTH" | "CUSTOMER_CHAT" | "STAFF_COPILOT")
            }
            className="w-full rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs bg-white"
          >
            <option value="BOTH">Both Customer Chats & Staff Copilot</option>
            <option value="CUSTOMER_CHAT">Customer WhatsApp Replies Only</option>
            <option value="STAFF_COPILOT">Internal @ACRIO Notes Only</option>
          </select>
        </div>
        <div>
          <label htmlFor="rule-text" className="block text-[11px] font-medium text-neutral-700 mb-1">
            Clear Rule Instruction
          </label>
          <textarea
            id="rule-text"
            rows={4}
            required
            value={ruleText}
            onChange={(e) => setRuleText(e.target.value)}
            placeholder="Write a direct rule ACRIO must obey in every reply..."
            className="w-full rounded-lg border border-neutral-300 p-2.5 text-xs"
          />
        </div>
        <div className="flex justify-end gap-2">
          {editingRule && (
            <button
              type="button"
              onClick={resetRuleForm}
              className="cc-btn cc-btn-secondary min-h-11 sm:min-h-9 cursor-pointer"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={saving}
            className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 cursor-pointer disabled:opacity-50"
          >
            {saving ? "Saving..." : editingRule ? "Update Rule" : "Save Rule"}
          </button>
        </div>
      </form>

      <SavedRulesList
        rules={rules}
        togglingId={togglingId}
        onToggleRule={onToggleRule}
        onStartEditRule={onStartEditRule}
        onRemoveRule={onRemoveRule}
      />
    </div>
  );
});

export default AiTrainingRulesTab;
