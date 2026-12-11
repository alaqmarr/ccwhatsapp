"use client";

import React, { useState } from "react";
import { Bot, Loader2 } from "lucide-react";
import {
  QUICK_DIAGNOSTIC_PROMPTS,
  type EcosystemIssuesAuditReport,
} from "./issues-types";

export const IssuesAcrioConsole = React.memo(function IssuesAcrioConsole({
  askingAcrio,
  report,
  onAskAcrio,
}: {
  askingAcrio: boolean;
  report: EcosystemIssuesAuditReport | null;
  onAskAcrio: (promptText: string) => void;
}) {
  const [acrioPrompt, setAcrioPrompt] = useState("");
  return (
    <div className="bg-white border border-neutral-200 rounded-xl p-4 sm:p-5 shadow-2xs space-y-3.5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Bot className="w-4 h-4 text-[#008069]" />
          <h2 className="text-sm font-bold text-neutral-900">
            Run ACRIO Deep Diagnostic Analysis (claude-haiku-5-5)
          </h2>
        </div>
        <span className="text-[11px] text-neutral-500">
          ACRIO inspects all live findings, shortlinks, R2 media, and catalog
          specs
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {QUICK_DIAGNOSTIC_PROMPTS.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={askingAcrio}
            onClick={() => {
              setAcrioPrompt(preset);
              onAskAcrio(preset);
            }}
            className="min-h-11 sm:min-h-8 px-2.5 py-1.5 rounded-lg bg-neutral-50 hover:bg-[#e8f5f0] text-neutral-700 hover:text-[#008069] border border-neutral-200 hover:border-[#a7dfd0] text-xs font-medium transition-colors text-left cursor-pointer"
          >
            {preset}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          onAskAcrio(acrioPrompt);
        }}
        className="flex flex-col sm:flex-row gap-2"
      >
        <input
          type="text"
          aria-label="ACRIO diagnostic prompt"
          value={acrioPrompt}
          onChange={(e) => setAcrioPrompt(e.target.value)}
          placeholder="Ask ACRIO to inspect specific discrepancies, broken links, missing variant photos, or SKU conflicts..."
          className="flex-1 px-3.5 py-2 min-h-11 sm:min-h-9 rounded-lg border border-neutral-300 text-xs sm:text-sm text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
        />
        <button
          type="submit"
          disabled={askingAcrio || !acrioPrompt.trim()}
          className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 text-xs sm:text-sm disabled:opacity-50 shrink-0 cursor-pointer"
        >
          {askingAcrio ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Bot className="w-4 h-4" />
          )}
          <span>{askingAcrio ? "Analyzing..." : "Analyze with ACRIO"}</span>
        </button>
      </form>

      {report?.acrioAnalysis && (
        <div className="p-3.5 sm:p-4 rounded-xl bg-neutral-900 text-neutral-100 text-xs sm:text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] border border-neutral-800">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-neutral-800 text-xs text-emerald-300 font-semibold">
            <span>ACRIO Ecosystem Diagnostic Report</span>
            <span>Model: {report.acrioModel || "claude-haiku-5-5"}</span>
          </div>
          {report.acrioAnalysis}
        </div>
      )}
    </div>
  );
});
