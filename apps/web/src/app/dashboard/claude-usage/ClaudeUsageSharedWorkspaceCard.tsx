"use client";

import React from "react";
import { formatUsd, type SharedWorkspaceSpendSummary } from "./claude-usage-types";

export function ClaudeUsageSharedWorkspaceCard({
  shared,
}: {
  shared: SharedWorkspaceSpendSummary;
}) {
  return (
    <div className="bg-white border border-sky-200 rounded-xl p-4 sm:p-5 shadow-2xs space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="px-2 py-0.5 rounded bg-sky-100 text-sky-900 text-[11px] font-semibold">
            Shared Workspace Spend
          </span>
          <h2 className="text-base font-extrabold text-neutral-900 mt-1">{shared.spendLabel}</h2>
          <p className="text-xs text-neutral-600">
            Both Acrio and Acro share workspace{" "}
            <code className="font-mono font-bold">{shared.workspaceId}</code>. Token usage is separated by API key ID below, while spend is reported at the workspace level.
          </p>
        </div>

        <div className="text-right">
          <div className="text-2xl sm:text-3xl font-black text-sky-950">
            {formatUsd(shared.totalSpendUsd)}
          </div>
          <div className="text-xs font-mono text-neutral-500">
            ({shared.totalSpendCents.toFixed(2)}¢ USD cents)
          </div>
        </div>
      </div>

      {shared.dailySpend.length > 0 && (
        <div className="overflow-x-auto border border-neutral-200 rounded-lg max-h-56 overflow-y-auto">
          <table className="w-full text-left border-collapse text-xs min-w-[560px]">
            <thead>
              <tr className="bg-neutral-50 border-b border-neutral-200 text-[11px] font-semibold text-neutral-600">
                <th className="py-2 px-3">Date (UTC)</th>
                <th className="py-2 px-3 text-right">USD Cents</th>
                <th className="py-2 px-3 text-right">Shared Workspace Spend (USD)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 font-mono text-[11px]">
              {shared.dailySpend.map((d) => (
                <tr key={d.dateUtc}>
                  <td className="py-1.5 px-3 text-neutral-800">{d.dateUtc}</td>
                  <td className="py-1.5 px-3 text-right text-neutral-600">
                    {d.amountCents.toFixed(2)}¢
                  </td>
                  <td className="py-1.5 px-3 text-right font-bold text-neutral-900">
                    {formatUsd(d.spendUsd)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
