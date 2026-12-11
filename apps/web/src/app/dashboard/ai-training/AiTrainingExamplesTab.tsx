"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Bot, Pencil, Plus, Trash2 } from "lucide-react";
import { formatDateTimeIst } from "@cc/ui";
import type {
  CatalogProductOption,
  RecentQuestionItem,
  TrainingExample,
} from "./ai-training-types";

const SavedExamplesList = React.memo(function SavedExamplesList({
  examples,
  togglingId,
  onStartEditExample,
  onToggleExample,
  onRemoveExample,
}: {
  examples: TrainingExample[];
  togglingId: string;
  onStartEditExample: (ex: TrainingExample) => void;
  onToggleExample: (ex: TrainingExample) => void;
  onRemoveExample: (id: string) => void;
}) {
  return (
    <div className="space-y-3">
      <h3 className="text-xs font-bold text-neutral-800">
        Active &amp; Saved Instructions and Q&amp;A ({examples.length})
      </h3>
      {examples.length === 0 ? (
        <div className="p-8 rounded-xl border border-dashed border-neutral-300 bg-white text-center text-xs text-neutral-500">
          No instructions or Q&amp;A pairs saved yet. Add one above or pick a recent message from the right.
        </div>
      ) : (
        examples.map((ex) => (
          <div
            key={ex.id}
            className={`rounded-xl border p-4 bg-white space-y-2 cc-card-surface ${
              ex.isEnabled ? "border-neutral-200/80" : "border-neutral-200 opacity-60"
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-neutral-900">{ex.title}</span>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                      ex.guidanceType === "INSTRUCTION"
                        ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                        : "bg-neutral-100 text-neutral-700"
                    }`}
                  >
                    {ex.guidanceType === "INSTRUCTION" ? "What to do" : "Fixed answer"}
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-neutral-100 text-neutral-700 text-[11px] font-medium">
                    {ex.category}
                  </span>
                  {ex.priority === "HIGH" && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[11px] font-semibold">
                      High priority
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-neutral-500">
                  Updated by {ex.createdByName || "Team"} • {formatDateTimeIst(ex.updatedAt)}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={togglingId === ex.id}
                  onClick={() => onToggleExample(ex)}
                  aria-label={ex.isEnabled ? `Pause ${ex.title}` : `Activate ${ex.title}`}
                  className={`cc-btn cc-btn-sm min-h-11 sm:min-h-8 text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                    ex.isEnabled
                      ? "bg-emerald-100 text-emerald-900 border border-emerald-200"
                      : "bg-neutral-200 text-neutral-700 border border-neutral-300"
                  }`}
                >
                  <span>{ex.isEnabled ? "Active" : "Paused"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onStartEditExample(ex)}
                  aria-label={`Edit ${ex.title}`}
                  className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center p-1.5 rounded hover:bg-neutral-100 text-neutral-600 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveExample(ex.id)}
                  aria-label={`Delete ${ex.title}`}
                  className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center p-1.5 rounded hover:bg-red-50 text-red-600 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="text-xs bg-neutral-50 border border-neutral-100 rounded-lg p-2.5">
              <span className="font-semibold text-neutral-700">
                {ex.guidanceType === "INSTRUCTION" ? "When this happens: " : "When asked: "}
              </span>
              <span className="text-neutral-800 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {ex.customerQuestion}
              </span>
            </div>
            <div className="text-xs bg-[#e7fce3]/60 border border-[#b7ebaf] rounded-lg p-2.5">
              <span className="font-semibold text-[#008069]">
                {ex.guidanceType === "INSTRUCTION"
                  ? "What ACRIO must do: "
                  : "Approved answer: "}
              </span>
              <span className="text-neutral-900 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {ex.idealAnswer}
              </span>
            </div>
            {ex.doNotSay && (
              <div className="text-[11.5px] text-red-800 bg-red-50 border border-red-100 rounded-lg px-2.5 py-1.5">
                <strong>Avoid: </strong>
                {ex.doNotSay}
              </div>
            )}
          </div>
        ))
      )}
    </div>
  );
});

const RecentCustomerQuestionsCard = React.memo(function RecentCustomerQuestionsCard({
  recentQuestions,
  onLoadRecentQuestion,
}: {
  recentQuestions: RecentQuestionItem[];
  onLoadRecentQuestion: (
    rq: RecentQuestionItem,
    mode: "INSTRUCTION" | "FIXED_ANSWER"
  ) => void;
}) {
  return (
    <div className="rounded-xl border border-neutral-200 bg-white p-4 space-y-3 h-fit shadow-2xs">
      <h3 className="text-xs font-bold text-neutral-900 flex items-center gap-1.5">
        <Bot className="w-3.5 h-3.5 text-[#008069]" />
        <span>Turn Recent Chat Messages Into Training</span>
      </h3>
      <p className="text-[11px] text-neutral-600">
        Pick any message below to teach ACRIO what action to take or set a fixed reply.
      </p>
      <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
        {recentQuestions.length === 0 ? (
          <p className="text-xs text-neutral-500">
            No recent inbound text messages found yet.
          </p>
        ) : (
          recentQuestions.map((rq) => (
            <div
              key={rq.id}
              className="p-2.5 rounded-lg border border-neutral-200 bg-neutral-50/80 space-y-1.5"
            >
              <div className="flex items-center justify-between text-[11px] text-neutral-500 gap-2">
                <span className="font-semibold text-neutral-800 truncate">
                  {rq.customerName}
                </span>
                <span className="shrink-0">{formatDateTimeIst(rq.createdAt)}</span>
              </div>
              <p className="text-xs text-neutral-800 line-clamp-3 [overflow-wrap:anywhere]">
                {rq.question}
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => onLoadRecentQuestion(rq, "INSTRUCTION")}
                  className="min-h-11 sm:min-h-7 px-2 py-1 rounded text-[11px] font-semibold text-[#008069] hover:bg-emerald-50 cursor-pointer"
                >
                  + Give Instruction
                </button>
                <button
                  type="button"
                  onClick={() => onLoadRecentQuestion(rq, "FIXED_ANSWER")}
                  className="min-h-11 sm:min-h-7 px-2 py-1 rounded text-[11px] font-medium text-neutral-700 hover:bg-neutral-200/70 cursor-pointer"
                >
                  + Fixed Answer
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
});

export const AiTrainingExamplesTab = React.memo(function AiTrainingExamplesTab({
  examples,
  products,
  recentQuestions,
  editingExample,
  togglingId = "",
  notify,
  onSaved,
  onCancelEdit,
  onStartEditExample,
  onToggleExample,
  onRemoveExample,
}: {
  examples: TrainingExample[];
  products: CatalogProductOption[];
  recentQuestions: RecentQuestionItem[];
  editingExample: TrainingExample | null;
  togglingId?: string;
  notify: (msg: string) => void;
  onSaved: () => Promise<void>;
  onCancelEdit: () => void;
  onStartEditExample: (ex: TrainingExample) => void;
  onToggleExample: (ex: TrainingExample) => void;
  onRemoveExample: (id: string) => void;
}) {
  const [exGuidanceType, setExGuidanceType] = useState<"INSTRUCTION" | "FIXED_ANSWER">(
    "INSTRUCTION"
  );
  const [exTitle, setExTitle] = useState("");
  const [exCategory, setExCategory] = useState("Handling & Routing");
  const [exQuestion, setExQuestion] = useState("");
  const [exAnswer, setExAnswer] = useState("");
  const [exDoNotSay, setExDoNotSay] = useState("");
  const [exProductSlug, setExProductSlug] = useState("");
  const [exPriority, setExPriority] = useState<"HIGH" | "NORMAL">("HIGH");
  const [saving, setSaving] = useState(false);

  const resetExampleForm = useCallback(
    (defaultMode: "INSTRUCTION" | "FIXED_ANSWER" = "INSTRUCTION") => {
      onCancelEdit();
      setExGuidanceType(defaultMode);
      setExTitle("");
      setExCategory(
        defaultMode === "INSTRUCTION"
          ? "Handling & Routing"
          : "Product Knowledge"
      );
      setExQuestion("");
      setExAnswer("");
      setExDoNotSay("");
      setExProductSlug("");
      setExPriority("HIGH");
    },
    [onCancelEdit]
  );

  useEffect(() => {
    if (!editingExample) return;
    setExGuidanceType(
      editingExample.guidanceType === "INSTRUCTION"
        ? "INSTRUCTION"
        : "FIXED_ANSWER"
    );
    setExTitle(editingExample.title);
    setExCategory(editingExample.category);
    setExQuestion(editingExample.customerQuestion);
    setExAnswer(editingExample.idealAnswer);
    setExDoNotSay(editingExample.doNotSay);
    setExProductSlug(editingExample.productSlug);
    setExPriority(editingExample.priority);
  }, [editingExample]);

  const handleLoadRecentQuestion = useCallback(
    (rq: RecentQuestionItem, mode: "INSTRUCTION" | "FIXED_ANSWER") => {
      onCancelEdit();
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
    [notify, onCancelEdit]
  );

  async function saveExample(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_example",
          id: editingExample?.id || undefined,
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
        editingExample
          ? exGuidanceType === "INSTRUCTION"
            ? "Action instruction updated."
            : "Fixed answer updated."
          : exGuidanceType === "INSTRUCTION"
          ? "Action instruction saved."
          : "Fixed answer saved."
      );
      resetExampleForm(exGuidanceType);
      await onSaved();
    } catch {
      notify("Network error while saving training entry.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      <div className="lg:col-span-2 space-y-5">
        <form
          onSubmit={(e) => void saveExample(e)}
          className="rounded-2xl border border-neutral-200/80 bg-white p-5 space-y-4 cc-bubble-surface"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 pb-2.5">
            <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-[#008069]" />
              <span>
                {editingExample
                  ? exGuidanceType === "INSTRUCTION"
                    ? "Edit Action Instruction"
                    : "Edit Verified Fixed Answer"
                  : "Teach ACRIO What to Do or Say"}
              </span>
            </h2>
            {editingExample && (
              <button
                type="button"
                onClick={() => resetExampleForm()}
                className="text-xs text-neutral-600 underline cursor-pointer"
              >
                Cancel edit
              </button>
            )}
          </div>

          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-neutral-700">
              Training Mode
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setExGuidanceType("INSTRUCTION");
                  if (exCategory === "Product Knowledge") {
                    setExCategory("Handling & Routing");
                  }
                }}
                className={`text-left rounded-lg border px-3 py-2 cursor-pointer transition ${
                  exGuidanceType === "INSTRUCTION"
                    ? "border-[#008069] bg-emerald-50/70 text-neutral-900"
                    : "border-neutral-200 bg-neutral-50/70 text-neutral-600 hover:bg-neutral-100"
                }`}
              >
                <div className="text-xs font-semibold">
                  Instruction (What ACRIO should do)
                </div>
                <div className="text-[11px] text-neutral-600 mt-0.5">
                  Tell ACRIO how to handle, assign, decline, or reply dynamically.
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setExGuidanceType("FIXED_ANSWER");
                  if (exCategory === "Handling & Routing") {
                    setExCategory("Product Knowledge");
                  }
                }}
                className={`text-left rounded-lg border px-3 py-2 cursor-pointer transition ${
                  exGuidanceType === "FIXED_ANSWER"
                    ? "border-neutral-900 bg-neutral-100 text-neutral-900"
                    : "border-neutral-200 bg-neutral-50/70 text-neutral-600 hover:bg-neutral-100"
                }`}
              >
                <div className="text-xs font-semibold">
                  Fixed Answer (Exact Q&amp;A reply)
                </div>
                <div className="text-[11px] text-neutral-600 mt-0.5">
                  Use a verified standard reply when a specific question comes in.
                </div>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="ex-title" className="block text-[11px] font-medium text-neutral-700 mb-1">
                Short Title
              </label>
              <input
                id="ex-title"
                type="text"
                required
                value={exTitle}
                onChange={(e) => setExTitle(e.target.value)}
                placeholder={
                  exGuidanceType === "INSTRUCTION"
                    ? "Handle outside supplier pitch"
                    : "GST & Bulk Pricing Policy"
                }
                className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label htmlFor="ex-category" className="block text-[11px] font-medium text-neutral-700 mb-1">
                Topic / Category
              </label>
              <select
                id="ex-category"
                value={exCategory}
                onChange={(e) => setExCategory(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs bg-white"
              >
                <option value="Handling & Routing">Handling &amp; Routing</option>
                <option value="Staff Command / Assignment">Staff Command / Assignment</option>
                <option value="Vendor / Spam / Ignore">Vendor / Spam / Ignore</option>
                <option value="Product Knowledge">Product Knowledge</option>
                <option value="Pricing & Bulk">Pricing &amp; Bulk</option>
                <option value="Shipping & Crating">Shipping &amp; Crating</option>
                <option value="Machine Service & Parts">Machine Service &amp; Parts</option>
                <option value="Custom Work & Logo">Custom Work &amp; Logo</option>
                <option value="Mistake Fix">Fix Past AI Mistake</option>
              </select>
            </div>
            <div>
              <label htmlFor="ex-priority" className="block text-[11px] font-medium text-neutral-700 mb-1">
                Priority
              </label>
              <select
                id="ex-priority"
                value={exPriority}
                onChange={(e) =>
                  setExPriority(e.target.value as "HIGH" | "NORMAL")
                }
                className="w-full rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs bg-white"
              >
                <option value="HIGH">High (Always check first)</option>
                <option value="NORMAL">Normal</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="ex-product" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Link to Catalog Product (optional)
            </label>
            <select
              id="ex-product"
              value={exProductSlug}
              onChange={(e) => setExProductSlug(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs bg-white"
            >
              <option value="">General / Applies to any matching message</option>
              {products.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name} {p.sku ? `(${p.sku})` : ""} - {p.brandLabel}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ex-question" className="block text-[11px] font-medium text-neutral-700 mb-1">
              {exGuidanceType === "INSTRUCTION"
                ? "When This Message or Situation Happens (Trigger / Example)"
                : "Customer Question or Keywords"}
            </label>
            <textarea
              id="ex-question"
              rows={2}
              required
              value={exQuestion}
              onChange={(e) => setExQuestion(e.target.value)}
              placeholder={
                exGuidanceType === "INSTRUCTION"
                  ? "Example: Supplier offering B2B laminates, rate card, or staff writing 'Assign to Shilpa'"
                  : "Example: Do you ship podiums to Bangalore with GST invoice and logo printing?"
              }
              className="w-full rounded-lg border border-neutral-300 p-2.5 text-xs"
            />
          </div>

          <div>
            <label htmlFor="ex-answer" className="block text-[11px] font-medium text-neutral-700 mb-1">
              {exGuidanceType === "INSTRUCTION"
                ? "Instruction: What ACRIO Should Do"
                : "Exact Verified Answer ACRIO Should Give"}
            </label>
            <textarea
              id="ex-answer"
              rows={3}
              required
              value={exAnswer}
              onChange={(e) => setExAnswer(e.target.value)}
              placeholder={
                exGuidanceType === "INSTRUCTION"
                  ? "Explain step by step what to do: e.g. Recognize this is a vendor sales pitch, do NOT pitch our products, politely thank them and decline, or hand over to the team."
                  : "Write in plain everyday English. Give exact steps, timelines, or policies."
              }
              className="w-full rounded-lg border border-neutral-300 p-2.5 text-xs"
            />
          </div>

          <div>
            <label htmlFor="ex-do-not-say" className="block text-[11px] font-medium text-neutral-700 mb-1">
              {exGuidanceType === "INSTRUCTION"
                ? "What ACRIO Must Avoid / Never Do (optional)"
                : "What NOT to Say / Common Trap to Avoid (optional)"}
            </label>
            <input
              id="ex-do-not-say"
              type="text"
              value={exDoNotSay}
              onChange={(e) => setExDoNotSay(e.target.value)}
              placeholder={
                exGuidanceType === "INSTRUCTION"
                  ? "e.g. Never list podiums or machines when someone is only pitching us their own raw materials"
                  : "e.g. Never quote flat shipping rates for custom crates without knowing city"
              }
              className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-xs"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 cursor-pointer disabled:opacity-50"
            >
              <span>
                {saving
                  ? "Saving..."
                  : editingExample
                  ? exGuidanceType === "INSTRUCTION"
                    ? "Update Instruction"
                    : "Update Fixed Answer"
                  : exGuidanceType === "INSTRUCTION"
                  ? "Save Instruction"
                  : "Save Fixed Answer"}
              </span>
            </button>
          </div>
        </form>

        <SavedExamplesList
          examples={examples}
          togglingId={togglingId}
          onStartEditExample={onStartEditExample}
          onToggleExample={onToggleExample}
          onRemoveExample={onRemoveExample}
        />
      </div>

      <RecentCustomerQuestionsCard
        recentQuestions={recentQuestions}
        onLoadRecentQuestion={handleLoadRecentQuestion}
      />
    </div>
  );
});
