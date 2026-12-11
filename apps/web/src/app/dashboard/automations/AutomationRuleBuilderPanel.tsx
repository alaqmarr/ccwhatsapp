"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { SHORTLINK_PUBLIC_ORIGIN } from "@cc/ui";
import {
  ACTION_LABELS,
  STARTER_PRESETS,
  TRIGGER_LABELS,
  type AutomationRule,
  type TeamOption,
  type TemplateOption,
} from "./automations-types";

export const AutomationRuleBuilderPanel = React.memo(
  function AutomationRuleBuilderPanel({
    editingRule,
    presetRequest,
    teams,
    approvedTemplates,
    onCancelEdit,
    onSaved,
    onNotice,
  }: {
    editingRule: AutomationRule | null;
    presetRequest: {
      nonce: number;
      preset: (typeof STARTER_PRESETS)[number];
    } | null;
    teams: TeamOption[];
    approvedTemplates: TemplateOption[];
    onCancelEdit: () => void;
    onSaved: () => Promise<void>;
    onNotice: (msg: string) => void;
  }) {
    const [name, setName] = useState<string>("");
    const [description, setDescription] = useState<string>("");
    const [triggerType, setTriggerType] = useState<string>("KEYWORD");
    const [triggerCondition, setTriggerCondition] = useState<string>(
      "podium, lectern, stage"
    );
    const [actionType, setActionType] = useState<string>("AUTO_REPLY");
    const [replyText, setReplyText] = useState<string>(
      `Hello! Thank you for messaging Classic Concepts. Share the size and quantity you need, or browse our short links (${SHORTLINK_PUBLIC_ORIGIN}) while we check your message.`
    );
    const [smartCategory, setSmartCategory] = useState<string>("Podiums & Stage");
    const [priority, setPriority] = useState<string>("HIGH");
    const [teamId, setTeamId] = useState<string>("team_sales");
    const [templateName, setTemplateName] = useState<string>(
      approvedTemplates[0]?.name || ""
    );
    const [priorityOrder, setPriorityOrder] = useState<number>(50);
    const [stopFurtherAi, setStopFurtherAi] = useState<boolean>(true);
    const [saving, setSaving] = useState<boolean>(false);

    const resetLocalFields = useCallback(() => {
      setName("");
      setDescription("");
      setTriggerType("KEYWORD");
      setTriggerCondition("podium, lectern, stage");
      setActionType("AUTO_REPLY");
      setSmartCategory("Podiums & Stage");
      setPriority("HIGH");
      setTeamId("team_sales");
      setPriorityOrder(50);
      setStopFurtherAi(true);
    }, []);

    useEffect(() => {
      if (!templateName && approvedTemplates[0]?.name) {
        setTemplateName(approvedTemplates[0].name);
      }
    }, [approvedTemplates, templateName]);

    useEffect(() => {
      if (!editingRule) {
        resetLocalFields();
        return;
      }
      setName(editingRule.name);
      setDescription(editingRule.description);
      setTriggerType(editingRule.triggerType);
      setTriggerCondition(editingRule.triggerCondition);
      setActionType(editingRule.actionType);
      const p = editingRule.actionPayload || {};
      setReplyText(String(p.replyText || ""));
      setSmartCategory(String(p.smartCategory || "General Enquiry"));
      setPriority(String(p.priority || "NORMAL"));
      setTeamId(String(p.teamId || "team_sales"));
      setTemplateName(
        String(p.templateName || approvedTemplates[0]?.name || "")
      );
      setPriorityOrder(Number(editingRule.priorityOrder ?? 50));
      setStopFurtherAi(
        p.stopFurtherAi !== undefined
          ? Boolean(p.stopFurtherAi)
          : editingRule.actionType !== "SMART_TAG"
      );
    }, [editingRule, approvedTemplates, resetLocalFields]);

    useEffect(() => {
      if (!presetRequest) return;
      const { preset } = presetRequest;
      setName(preset.name);
      setDescription(preset.description);
      setTriggerType(preset.triggerType);
      setTriggerCondition(preset.triggerCondition);
      setActionType(preset.actionType);
      setReplyText(preset.replyText);
      setSmartCategory(preset.smartCategory);
      setPriority(preset.priority);
      setStopFurtherAi(preset.stopFurtherAi);
    }, [presetRequest]);

    async function handleSaveRule(e: React.FormEvent) {
      e.preventDefault();
      if (saving) return;
      const actionPayload: Record<string, unknown> = {
        smartCategory,
        priority,
        stopFurtherAi,
      };
      if (actionType === "AUTO_REPLY" || actionType === "COMBO") {
        actionPayload.replyText = replyText.trim();
      }
      if (actionType === "ASSIGN_TEAM" || actionType === "COMBO") {
        actionPayload.teamId = teamId || "team_sales";
      }
      if (actionType === "SEND_APPROVED_TEMPLATE") {
        actionPayload.templateName = templateName;
      }

      const cleanCondition =
        triggerType === "FIRST_CONTACT" || triggerType === "ORDER_INQUIRY"
          ? "*"
          : triggerCondition.trim() || "*";

      setSaving(true);
      try {
        const res = await fetch("/api/automations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: editingRule ? "update" : "create",
            id: editingRule?.id || undefined,
            name: name.trim(),
            description: description.trim(),
            triggerType,
            triggerCondition: cleanCondition,
            actionType,
            actionPayload,
            priorityOrder,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          onNotice(
            editingRule ? "Rule updated." : "New auto-reply rule saved."
          );
          resetLocalFields();
          onCancelEdit();
          await onSaved();
        } else {
          onNotice(data.error || "Could not save rule.");
        }
      } catch {
        onNotice("Network error while saving rule.");
      } finally {
        setSaving(false);
      }
    }

    const editingRuleId = editingRule?.id ?? null;

    return (
      <div className="lg:col-span-5 bg-white rounded-xl border border-neutral-200 p-4 sm:p-5 space-y-4 shadow-2xs lg:sticky lg:top-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-neutral-900">
            {editingRuleId ? "Edit Auto-Reply Rule" : "Create Auto-Reply Rule"}
          </h2>
          {editingRuleId && (
            <button
              type="button"
              onClick={() => {
                resetLocalFields();
                onCancelEdit();
              }}
              className="min-h-11 sm:min-h-7 inline-flex items-center gap-1 text-xs text-neutral-500 hover:text-neutral-900 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Cancel Edit</span>
            </button>
          )}
        </div>

        <form onSubmit={(e) => void handleSaveRule(e)} className="space-y-3 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
          <div className="sm:col-span-3">
            <label htmlFor="auto-rule-name" className="block font-medium text-neutral-700 mb-1">
              Rule Name
            </label>
            <input
              id="auto-rule-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Podium Enquiry Instant Reply"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2"
            />
          </div>
          <div>
            <label htmlFor="auto-rule-order" className="block font-medium text-neutral-700 mb-1">
              Order #
            </label>
            <input
              id="auto-rule-order"
              type="number"
              min={1}
              max={999}
              value={priorityOrder}
              onChange={(e) => setPriorityOrder(Number(e.target.value))}
              className="w-full rounded-lg border border-neutral-300 px-2.5 py-2"
            />
          </div>
        </div>

        <div>
          <label htmlFor="auto-rule-desc" className="block font-medium text-neutral-700 mb-1">
            Short Summary
          </label>
          <input
            id="auto-rule-desc"
            type="text"
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Explains to staff what this rule handles"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label htmlFor="auto-rule-trigger" className="block font-medium text-neutral-700 mb-1">
              When to Trigger
            </label>
            <select
              id="auto-rule-trigger"
              value={triggerType}
              onChange={(e) => setTriggerType(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 bg-white"
            >
              {Object.entries(TRIGGER_LABELS).map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="auto-rule-action" className="block font-medium text-neutral-700 mb-1">
              Action to Run
            </label>
            <select
              id="auto-rule-action"
              value={actionType}
              onChange={(e) => setActionType(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 bg-white"
            >
              {Object.entries(ACTION_LABELS).map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {triggerType !== "FIRST_CONTACT" &&
          triggerType !== "ORDER_INQUIRY" && (
            <div>
              <label htmlFor="auto-rule-condition" className="block font-medium text-neutral-700 mb-1">
                {triggerType === "OUT_OF_HOURS_IST"
                  ? "Quiet Hours Window IST (24h format, e.g. 19:30-09:30)"
                  : triggerType === "BUTTON_PAYLOAD"
                  ? "Button Tap ID or Button Text (comma separated)"
                  : triggerType === "REGEX"
                  ? "Pattern Match Expression"
                  : "Matching Words or Phrases (comma separated)"}
              </label>
              <input
                id="auto-rule-condition"
                type="text"
                required
                value={triggerCondition}
                onChange={(e) => setTriggerCondition(e.target.value)}
                placeholder={
                  triggerType === "OUT_OF_HOURS_IST"
                    ? "19:30-09:30"
                    : "podium, lectern, stage"
                }
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono"
              />
            </div>
          )}

        {(actionType === "ASSIGN_TEAM" || actionType === "COMBO") && (
          <div>
            <label htmlFor="auto-rule-team" className="block font-medium text-neutral-700 mb-1">
              Target Team for Handoff (+ Staff Email Alert)
            </label>
            <select
              id="auto-rule-team"
              value={teamId}
              onChange={(e) => setTeamId(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 bg-white"
            >
              <option value="team_sales">Sales Team (Default)</option>
              {teams
                .filter((t) => t.id !== "team_sales")
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </select>
          </div>
        )}

        {actionType === "SEND_APPROVED_TEMPLATE" && (
          <div>
            <label htmlFor="auto-rule-template" className="block font-medium text-neutral-700 mb-1">
              WhatsApp-Approved Template
            </label>
            {approvedTemplates.length === 0 ? (
              <p className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                No WhatsApp-approved templates yet. Submit and sync a template in
                the Templates page first.
              </p>
            ) : (
              <select
                id="auto-rule-template"
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 bg-white"
              >
                {approvedTemplates.map((tpl) => (
                  <option key={tpl.id} value={tpl.name}>
                    {tpl.name} ({tpl.category})
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label htmlFor="auto-rule-category" className="block font-medium text-neutral-700 mb-1">
              Product Topic Tag
            </label>
            <select
              id="auto-rule-category"
              value={smartCategory}
              onChange={(e) => setSmartCategory(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 bg-white"
            >
              <option value="Podiums & Stage">Podiums & Stage</option>
              <option value="Awards & Trophies">Awards & Trophies</option>
              <option value="Hotel & Banquet">Hotel & Banquet</option>
              <option value="Machines & Polishing">Machines & Polishing</option>
              <option value="Custom Fabrication">Custom Fabrication</option>
              <option value="Order & Delivery">Order & Delivery</option>
              <option value="General Enquiry">General Enquiry</option>
            </select>
          </div>
          <div>
            <label htmlFor="auto-rule-priority" className="block font-medium text-neutral-700 mb-1">
              Urgency
            </label>
            <select
              id="auto-rule-priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 bg-white"
            >
              <option value="URGENT">Urgent</option>
              <option value="HIGH">High</option>
              <option value="NORMAL">Normal</option>
            </select>
          </div>
        </div>

        {(actionType === "AUTO_REPLY" || actionType === "COMBO") && (
          <div>
            <label htmlFor="auto-rule-reply" className="block font-medium text-neutral-700 mb-1">
              Automatic WhatsApp Reply
            </label>
            <textarea
              id="auto-rule-reply"
              rows={4}
              required
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2"
            />
          </div>
        )}

        <label htmlFor="auto-rule-stop-ai" className="flex items-start gap-2 p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200 cursor-pointer">
          <input
            id="auto-rule-stop-ai"
            type="checkbox"
            checked={stopFurtherAi}
            onChange={(e) => setStopFurtherAi(e.target.checked)}
            className="mt-0.5 rounded border-emerald-400"
          />
          <div>
            <div className="font-semibold text-emerald-950">
              Stop ACRIO AI when this rule matches (avoids extra AI replies)
            </div>
            <p className="text-[11px] text-emerald-900 mt-0.5">
              Keep checked when this rule already answers or assigns the chat so
              the AI assistant does not reply twice.
            </p>
          </div>
        </label>

        <button
          type="submit"
          disabled={saving}
          className="cc-btn cc-btn-primary w-full min-h-11 sm:min-h-9 cursor-pointer disabled:opacity-50"
        >
          <Plus className="w-4 h-4" />
          <span>
            {saving
              ? "Saving..."
              : editingRuleId
              ? "Update Rule"
              : "Save Auto-Reply Rule"}
          </span>
        </button>
      </form>
    </div>
    );
  }
);
