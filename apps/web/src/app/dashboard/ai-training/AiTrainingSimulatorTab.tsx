"use client";

import React from "react";
import { CheckCircle2, FlaskConical, RotateCcw, Send } from "lucide-react";
import { AiThinkingOrb, StreamText, ThinkingLine } from "@cc/ui";
import type { SimTurn } from "./ai-training-types";

function formatContextKey(key: string): string {
  switch (key) {
    case "status":
      return "Conversation Status";
    case "activeProduct":
      return "Active Product";
    case "productHistory":
      return "Products Discussed";
    case "needsHumanHandoff":
      return "Team Handoff";
    case "smartCategory":
      return "Detected Topic";
    case "language":
      return "Language";
    case "tone":
      return "Tone";
    default:
      return key
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/_/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
  }
}

function formatContextValue(val: unknown): string {
  if (val === null || val === undefined || val === "") return "None";
  if (typeof val === "boolean") return val ? "Yes" : "No";
  if (Array.isArray(val)) {
    return val.length > 0 ? val.map((v) => String(v)).join(", ") : "None";
  }
  if (typeof val === "object") {
    const entries = Object.entries(val as Record<string, unknown>);
    if (entries.length === 0) return "None";
    return entries.map(([k, v]) => `${formatContextKey(k)}: ${formatContextValue(v)}`).join(", ");
  }
  return String(val);
}

export default function AiTrainingSimulatorTab({
  simTurns,
  simInput,
  setSimInput,
  simState,
  simBusy,
  onSendTurn,
  onReset,
}: {
  simTurns: SimTurn[];
  simInput: string;
  setSimInput: (v: string) => void;
  simState: Record<string, unknown> | undefined;
  simBusy: boolean;
  onSendTurn: (e: React.FormEvent) => void;
  onReset: () => void;
}) {
  const stateEntries = Object.entries(
    simState && Object.keys(simState).length > 0
      ? simState
      : { status: "Fresh conversation" }
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      <div className="lg:col-span-2 rounded-2xl border border-neutral-200/80 bg-white flex flex-col h-[460px] sm:h-[580px] overflow-hidden cc-bubble-surface">
        <div className="px-3.5 sm:px-4 py-2.5 sm:py-3 border-b border-neutral-200 bg-[#f0f2f5] flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-neutral-900 flex items-center gap-1.5 min-w-0">
            <FlaskConical className="w-4 h-4 text-[#008069] shrink-0" />
            <span className="truncate">
              Multi-Turn Conversation Test (Try switching Products A -&gt; B -&gt; C)
            </span>
          </div>
          <button
            type="button"
            onClick={onReset}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 text-[11px] font-medium cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset Chat</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3 bg-[#efeae2]">
          {simTurns.length === 0 ? (
            <div className="text-center py-6 sm:py-10 px-3 space-y-3">
              <div className="mx-auto w-20 h-20 rounded-full bg-white/95 border border-black/10 cc-bubble-surface flex items-center justify-center">
                <AiThinkingOrb
                  state="shaping"
                  size={64}
                  theme="light"
                  paused={!simBusy}
                  label="ACRIO Training Simulator ready"
                />
              </div>
              <div className="space-y-1">
                <p className="text-xs font-semibold text-neutral-900">
                  Test ACRIO with your latest rules and Q&amp;A examples
                </p>
                <p className="text-[11px] text-neutral-600 max-w-md mx-auto">
                  Start typing customer messages below or pick a quick test prompt.
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                {[
                  "Tell me about CCP054 podium",
                  "What is the price of CCP065 instead?",
                  "Actually, compare CCP065 and YN-JW1200 machine",
                ].map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => setSimInput(sample)}
                    className="cc-press min-h-11 sm:min-h-8 px-3 py-1.5 rounded-lg bg-white border border-neutral-300 text-[11px] font-medium text-neutral-800 hover:bg-neutral-50 hover:border-[#008069] hover:text-[#008069] transition-colors cursor-pointer"
                  >
                    <span>{sample}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            simTurns.map((t, idx) => (
              <div
                key={idx}
                className={`flex ${t.role === "assistant" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[92%] sm:max-w-[82%] rounded-lg px-3.5 py-2.5 text-xs shadow-2xs space-y-1.5 min-w-0 [overflow-wrap:anywhere] ${
                    t.role === "assistant"
                      ? "bg-[#d9fdd3] text-neutral-900"
                      : "bg-white text-neutral-900"
                  }`}
                >
                  <div className="font-semibold text-[11px] text-neutral-600">
                    {t.role === "assistant" ? "ACRIO AI" : "Test Customer"}
                  </div>
                  {t.role === "assistant" && idx === simTurns.length - 1 && !simBusy ? (
                    <StreamText
                      text={t.text}
                      wordDelayMs={20}
                      wordsPerStep={3}
                      className="block whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed"
                    />
                  ) : (
                    <div className="whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed">
                      {t.text}
                    </div>
                  )}
                  {t.meta && (
                    <div className="pt-1 border-t border-black/10 flex flex-wrap gap-1.5 text-[11px]">
                      {t.meta.activeProduct && (
                        <span className="px-1.5 py-0.5 rounded bg-white/80 font-medium text-neutral-800">
                          Active: {t.meta.activeProduct}
                        </span>
                      )}
                      {t.meta.needsHumanHandoff && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold">
                          Routed to Human Team
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
          {simBusy && (
            <div className="flex justify-end">
              <div className="px-3.5 py-2.5 rounded-xl bg-white border border-emerald-200/90 cc-bubble-surface text-xs font-medium text-[#008069] inline-flex items-center gap-2.5 min-w-[230px]">
                <AiThinkingOrb
                  state="solving"
                  size={20}
                  theme="light"
                  label="ACRIO solving test turn"
                />
                <ThinkingLine
                  steps={[
                    "Reading your test message...",
                    "Checking rules and product facts...",
                    "Writing ACRIO reply...",
                  ]}
                  size="xs"
                  showTrack
                />
              </div>
            </div>
          )}
        </div>

        <form
          onSubmit={onSendTurn}
          className="p-3 bg-white border-t border-neutral-200 flex items-center gap-2"
        >
          <input
            type="text"
            aria-label="Test customer message"
            value={simInput}
            onChange={(e) => setSimInput(e.target.value)}
            placeholder="Type test customer message (e.g., first ask product A, then switch to product B)..."
            className="flex-1 rounded-lg border border-neutral-300 px-3 py-2 text-xs"
          />
          <button
            type="submit"
            disabled={simBusy || !simInput.trim()}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Test</span>
          </button>
        </form>
      </div>

      <div className="rounded-2xl border border-neutral-200/80 bg-white p-4 space-y-3 h-fit cc-bubble-surface">
        <h3 className="text-xs font-bold text-neutral-900 flex items-center gap-1.5">
          <CheckCircle2 className="w-4 h-4 text-[#008069]" />
          <span>Live Context State Tracker</span>
        </h3>
        <p className="text-[11px] text-neutral-600">
          Shows what ACRIO currently locks onto as active product versus archived past products so products never mix together.
        </p>
        <dl className="rounded-lg bg-neutral-50 border border-neutral-200 divide-y divide-neutral-200 text-xs overflow-hidden">
          {stateEntries.map(([key, val]) => (
            <div key={key} className="px-3 py-2 flex items-start justify-between gap-3">
              <dt className="font-medium text-neutral-600 shrink-0">
                {formatContextKey(key)}
              </dt>
              <dd className="font-semibold text-neutral-900 text-right [overflow-wrap:anywhere]">
                {formatContextValue(val)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
