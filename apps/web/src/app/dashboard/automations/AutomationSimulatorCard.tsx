"use client";

import React, { useState } from "react";
import { Play, ShieldCheck } from "lucide-react";
import { AiThinkingOrb } from "@cc/ui";
import { ACTION_LABELS, type DryRunResult } from "./automations-types";

export const AutomationSimulatorCard = React.memo(function AutomationSimulatorCard({
  onNotice,
}: {
  onNotice: (msg: string) => void;
}) {
  const [simText, setSimText] = useState<string>(
    "Hi, do you provide a GST tax invoice for 10 podiums?"
  );
  const [simButtonPayload, setSimButtonPayload] = useState<string>("");
  const [simFirstContact, setSimFirstContact] = useState<boolean>(false);
  const [simLoading, setSimLoading] = useState<boolean>(false);
  const [simResult, setSimResult] = useState<DryRunResult | null>(null);

  async function handleRunSimulation(e: React.FormEvent) {
    e.preventDefault();
    setSimLoading(true);
    try {
      const res = await fetch("/api/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test_rule",
          sampleText: simText,
          isFirstContact: simFirstContact,
          buttonPayload: simButtonPayload.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setSimResult(data.simulation || null);
      } else {
        onNotice(data.error || "Simulation failed.");
      }
    } catch {
      onNotice("Network error while running test.");
    } finally {
      setSimLoading(false);
    }
  }

  return (
    <div className="bg-white rounded-xl border border-neutral-200 p-4 sm:p-5 space-y-3.5 shadow-2xs">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-bold text-neutral-900 flex items-center gap-1.5">
            <Play className="w-4 h-4 text-[#008069]" />
            <span>Live Rule &amp; Order Lookup Simulator (Live Test)</span>
          </h2>
          <p className="text-xs text-neutral-500 mt-0.5">
            Test what happens when a customer sends a message or taps a button
            before making a rule live.
          </p>
        </div>
      </div>

      <form onSubmit={(e) => void handleRunSimulation(e)} className="space-y-2.5 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input
            type="text"
            aria-label="Sample customer message or order ID"
            value={simText}
            onChange={(e) => setSimText(e.target.value)}
            placeholder="Type a sample customer message or order ID (e.g. CC-2609)..."
            className="sm:col-span-2 rounded-lg border border-neutral-300 px-3 py-2"
          />
          <input
            type="text"
            aria-label="Optional button tap label"
            value={simButtonPayload}
            onChange={(e) => setSimButtonPayload(e.target.value)}
            placeholder="Optional button tap label"
            className="rounded-lg border border-neutral-300 px-3 py-2 font-mono"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="sim-first-contact" className="inline-flex items-center gap-1.5 text-neutral-700 cursor-pointer">
            <input
              id="sim-first-contact"
              type="checkbox"
              checked={simFirstContact}
              onChange={(e) => setSimFirstContact(e.target.checked)}
              className="rounded border-neutral-300"
            />
            <span>Simulate first-time new customer</span>
          </label>
          <button
            type="submit"
            disabled={simLoading}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 cursor-pointer"
          >
            {simLoading ? (
              <AiThinkingOrb
                state="solving"
                size={20}
                theme="dark"
                label="Testing pipeline"
              />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            <span>{simLoading ? "Testing..." : "Test Pipeline"}</span>
          </button>
        </div>
      </form>

      {simResult && (
        <div className="rounded-lg bg-neutral-50 border border-neutral-200 p-3 space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {simResult.orderLookupDetected.explicitOrderId ||
            simResult.orderLookupDetected.asksAboutOrder ? (
              <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 font-semibold">
                Automatic Order Lookup Triggered (
                {simResult.orderLookupDetected.explicitOrderId ||
                  "Order Status Query"}
                )
              </span>
            ) : null}

            <span
              className={`px-2 py-0.5 rounded font-semibold inline-flex items-center gap-1 ${
                simResult.matchedRules.some((m) => m.stopFurtherAi) ||
                simResult.orderLookupDetected.explicitOrderId
                  ? "bg-emerald-100 text-emerald-900"
                  : "bg-[#e8f5f0] text-[#005c4b]"
              }`}
            >
              {simResult.matchedRules.some((m) => m.stopFurtherAi) ||
              simResult.orderLookupDetected.explicitOrderId ? (
                <>
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Answered Instantly (Rule / Order Lookup)</span>
                </>
              ) : (
                <>
                  <AiThinkingOrb
                    state="working"
                    size={20}
                    theme="light"
                    paused
                    label="ACRIO AI"
                  />
                  <span>Continues to ACRIO AI</span>
                </>
              )}
            </span>
          </div>

          {simResult.matchedRules.length === 0 ? (
            <p className="text-neutral-600">
              No custom auto-reply rule matched this text.
            </p>
          ) : (
            <div className="space-y-1.5">
              {simResult.matchedRules.map((m) => (
                <div
                  key={m.id}
                  className="p-2 rounded bg-white border border-neutral-200 space-y-1"
                >
                  <div className="font-semibold text-neutral-900 flex items-center justify-between">
                    <span>Matched: {m.name}</span>
                    <span className="text-[11px] text-neutral-500">
                      {ACTION_LABELS[m.actionType] || m.actionType}
                    </span>
                  </div>
                  {m.simulatedReply && (
                    <p className="text-neutral-700 bg-[#e7fce3]/60 px-2.5 py-1.5 rounded">
                      {m.simulatedReply}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
