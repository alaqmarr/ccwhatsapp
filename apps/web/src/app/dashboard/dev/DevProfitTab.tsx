"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { MetricStatCard } from "@cc/ui";
import {
  friendlyCategoryName,
  type DevAnalyticsSlice,
  type DevPricingPayload,
} from "./dev-types";
import { DevRateAndLedgerSection } from "./DevRateAndLedgerSection";

const DevProfitTab = React.memo(function DevProfitTab({
  pricing,
  analytics,
  range,
  onRangeChange,
  savingRates,
  onApplyProfitableMarketingRate,
  onSavedRates,
  onFlashBanner,
  onActionError,
}: {
  pricing: DevPricingPayload;
  analytics: DevAnalyticsSlice | null;
  range: string;
  onRangeChange: (r: string) => void;
  savingRates: boolean;
  onApplyProfitableMarketingRate?: (targetRateInr: number) => void;
  onSavedRates: () => Promise<void>;
  onFlashBanner: (msg: string, ms?: number) => void;
  onActionError: (msg: string) => void;
}) {
  const [clientMkt, setClientMkt] = useState<string>(
    String(pricing.rates.marketingRateInr ?? 1.25)
  );
  const [clientOther, setClientOther] = useState<string>(
    String(pricing.rates.otherMessagesRateInr ?? 0.45)
  );
  const [clientFreeReq, setClientFreeReq] = useState<string>(
    String(pricing.rates.freeRequestRateInr ?? 0.25)
  );
  const [monthlyFeeInput, setMonthlyFeeInput] = useState<string>(
    String(pricing.rates.monthlyPlatformFeeInr ?? 5500)
  );
  const [monthlyMin, setMonthlyMin] = useState<string>(
    String(pricing.rates.monthlyMinimumBillInr ?? 6750)
  );
  const [metaMkt, setMetaMkt] = useState<string>(
    String(pricing.rates.actualMetaMarketingRateInr ?? 0.8631)
  );
  const [metaUtil, setMetaUtil] = useState<string>(
    String(pricing.rates.actualMetaUtilityRateInr ?? 0.115)
  );
  const [metaAuth, setMetaAuth] = useState<string>(
    String(pricing.rates.actualMetaAuthRateInr ?? 0.115)
  );
  const [metaServ, setMetaServ] = useState<string>(
    String(pricing.rates.actualMetaServiceRateInr ?? 0.0)
  );
  const [gstRatePct, setGstRatePct] = useState<string>(
    String(pricing.rates.gstRatePct ?? 18)
  );
  const [usdToInrRate, setUsdToInrRate] = useState<string>(
    String(pricing.rates.usdToInrRate ?? 93.4)
  );
  const [savingLocal, setSavingLocal] = useState<boolean>(false);

  useEffect(() => {
    setClientMkt(String(pricing.rates.marketingRateInr ?? 1.25));
    setClientOther(String(pricing.rates.otherMessagesRateInr ?? 0.45));
    setClientFreeReq(String(pricing.rates.freeRequestRateInr ?? 0.25));
    setMonthlyFeeInput(String(pricing.rates.monthlyPlatformFeeInr ?? 5500));
    setMonthlyMin(String(pricing.rates.monthlyMinimumBillInr ?? 6750));
    setMetaMkt(String(pricing.rates.actualMetaMarketingRateInr ?? 0.8631));
    setMetaUtil(String(pricing.rates.actualMetaUtilityRateInr ?? 0.115));
    setMetaAuth(String(pricing.rates.actualMetaAuthRateInr ?? 0.115));
    setMetaServ(String(pricing.rates.actualMetaServiceRateInr ?? 0.0));
    setGstRatePct(String(pricing.rates.gstRatePct ?? 18));
    setUsdToInrRate(String(pricing.rates.usdToInrRate ?? 93.4));
  }, [pricing]);

  const handleSaveDevRates = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (savingLocal || savingRates) return;
      setSavingLocal(true);
      onActionError("");
      try {
        const res = await fetch("/api/pricing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clientMarketingRateInr: Number(clientMkt),
            clientOtherRateInr: Number(clientOther),
            clientFreeRequestRateInr: Number(clientFreeReq),
            monthlyPlatformFeeInr: Number(monthlyFeeInput),
            monthlyMinimumBillInr: Number(monthlyMin),
            actualMetaMarketingRateInr: Number(metaMkt),
            actualMetaUtilityRateInr: Number(metaUtil),
            actualMetaAuthRateInr: Number(metaAuth),
            actualMetaServiceRateInr: Number(metaServ),
            gstRatePct: Number(gstRatePct),
            usdToInrRate: Number(usdToInrRate),
          }),
        });
        const out = await res.json().catch(() => ({}));
        if (res.ok && out.ok) {
          onFlashBanner(
            "Updated client rates and actual Meta wholesale costs."
          );
          await onSavedRates();
        } else {
          onActionError(out.error || "Could not update rates.");
        }
      } catch {
        onActionError("Network error while updating rates.");
      } finally {
        setSavingLocal(false);
      }
    },
    [
      clientMkt,
      clientOther,
      clientFreeReq,
      monthlyFeeInput,
      monthlyMin,
      metaMkt,
      metaUtil,
      metaAuth,
      metaServ,
      gstRatePct,
      usdToInrRate,
      savingLocal,
      savingRates,
      onActionError,
      onFlashBanner,
      onSavedRates,
    ]
  );
  const activeGstPct = pricing.rates.gstRatePct ?? 18;
  const gstMult = 1 + activeGstPct / 100;
  const mktWithGst = pricing.rates.actualMetaMarketingRateInr * gstMult;
  const utilWithGst = pricing.rates.actualMetaUtilityRateInr * gstMult;
  const netProfit = pricing.totals.totalNetMarginInr;
  const netProfitPositive = netProfit >= 0;
  const aiWa = pricing.aiCosts?.whatsappHub;
  const aiWeb = pricing.aiCosts?.websitesOnly;
  const aiAll = pricing.aiCosts?.allEcosystem;
  const aiVoice = pricing.aiCosts?.voiceStt;
  const aiByModel = pricing.aiCosts?.byModel ?? [];
  const totalRequestsAllModels =
    pricing.aiCosts?.totalRequestsAllModels ?? aiAll?.tracesCount ?? 0;
  const freeOrCachedRequestsCount =
    pricing.aiCosts?.freeOrCachedRequestsCount ??
    Math.max(0, totalRequestsAllModels - (aiAll?.billedCalls ?? 0));
  const freeReqRate = pricing.rates.freeRequestRateInr ?? 0.25;
  const monthlyFee = pricing.totals.monthlyPlatformFeeInr ?? pricing.rates.monthlyPlatformFeeInr ?? 5500;
  const minAdj = pricing.totals.minimumAdjustmentInr ?? 0;
  const usageBilled = pricing.totals.usageBilledInr ?? pricing.totals.totalBilledInr;

  const acrioRow = pricing.byCategory.find((c) => c.category === "ACRIO");
  const acrioReplies = acrioRow?.messageCount ?? 0;
  const acrioAvgCostWithGst =
    acrioReplies > 0 && aiWa ? aiWa.totalWithGstInr / acrioReplies : 0;
  const recommendedMktInclGst = Number((mktWithGst * 1.15).toFixed(2));
  const recommendedAcrioRate = Number(
    Math.max(pricing.rates.otherMessagesRateInr, Math.ceil((acrioAvgCostWithGst + 0.05) * 10) / 10).toFixed(2)
  );

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricStatCard
          label="Client Billed Total"
          value={`₹${pricing.totals.totalBilledInr.toFixed(2)}`}
          subtext={`Usage ₹${usageBilled.toFixed(2)} + Base ₹${monthlyFee.toFixed(0)} + Min Adj ₹${minAdj.toFixed(2)} • Incl. ${activeGstPct}% GST: ₹${(pricing.totals.clientTotalInclGstInr ?? pricing.totals.totalBilledInr * gstMult).toFixed(2)}`}
        />
        <MetricStatCard
          label={`Actual Cost (incl. ${activeGstPct}% GST)`}
          value={`₹${pricing.totals.totalActualMetaCostInr.toFixed(2)}`}
          subtext={`Meta ₹${(pricing.totals.totalMetaWithGstInr ?? 0).toFixed(2)} + WA AI & Voice ₹${(aiWa?.totalWithGstInr ?? 0).toFixed(2)} (ex-GST ₹${(pricing.totals.totalActualCostExGstInr ?? 0).toFixed(2)})`}
        />
        <MetricStatCard
          label={`WhatsApp Net Profit (incl. ${activeGstPct}% GST)`}
          value={`${netProfitPositive ? "+" : "-"}₹${Math.abs(netProfit).toFixed(2)}`}
          subtext={`With GST Credit (Ex-GST): ${(pricing.totals.totalNetMarginExGstInr ?? 0) >= 0 ? "+" : "-"}₹${Math.abs(pricing.totals.totalNetMarginExGstInr ?? 0).toFixed(2)} • Margin ${pricing.totals.marginPercentage}%`}
        />
        <MetricStatCard
          label={`Full Ecosystem AI + Meta (${activeGstPct}% GST)`}
          value={`₹${(pricing.totals.totalEcosystemCostWithGstInr ?? pricing.totals.totalActualMetaCostInr).toFixed(2)}`}
          subtext={`All AI Models $${(aiAll?.totalUsd ?? 0).toFixed(4)} (${totalRequestsAllModels} reqs) • @ ₹${(pricing.aiCosts?.usdToInrRate ?? 93.4).toFixed(2)}/$`}
        />
      </div>

      <div className="p-4 rounded-lg bg-amber-50/70 border border-amber-200 text-xs text-amber-950 space-y-1.5">
        <div className="font-semibold text-amber-950">
          Break-Even &amp; Profit Advisor ({activeGstPct}% GST &amp; AI Unit Economics)
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-0.5">
          <div className="bg-white/90 rounded border border-amber-200/80 p-2.5">
            <div className="font-semibold text-neutral-900">Marketing Templates</div>
            <div className="text-neutral-600 mt-0.5 font-mono">
              Client: ₹{pricing.rates.marketingRateInr.toFixed(2)} vs Meta ₹{pricing.rates.actualMetaMarketingRateInr.toFixed(4)} (+GST ₹{mktWithGst.toFixed(4)})
            </div>
            <div className="mt-1 text-[11px] font-medium text-neutral-800">
              {mktWithGst > pricing.rates.marketingRateInr
                ? `Loss without GST ITC (-₹${(mktWithGst - pricing.rates.marketingRateInr).toFixed(4)}/msg). Set >= ₹${Math.max(1.1, recommendedMktInclGst).toFixed(2)} if GST-inclusive, or reclaim ITC (+₹${(pricing.rates.marketingRateInr - pricing.rates.actualMetaMarketingRateInr).toFixed(4)}/msg).`
                : `Profitable (+₹${(pricing.rates.marketingRateInr - mktWithGst).toFixed(4)}/msg incl. GST).`}
            </div>
          </div>
          <div className="bg-white/90 rounded border border-amber-200/80 p-2.5">
            <div className="font-semibold text-neutral-900">ACRIO Automated Replies</div>
            <div className="text-neutral-600 mt-0.5 font-mono">
              Client: ₹{pricing.rates.otherMessagesRateInr.toFixed(2)} vs Avg AI: ₹{acrioAvgCostWithGst.toFixed(2)}/reply ({acrioReplies} msgs)
            </div>
            <div className="mt-1 text-[11px] font-medium text-neutral-800">
              {acrioAvgCostWithGst > pricing.rates.otherMessagesRateInr
                ? `Historical avg AI cost exceeded ₹${pricing.rates.otherMessagesRateInr.toFixed(2)}. Break-even rate at current avg is ₹${recommendedAcrioRate.toFixed(2)} (or ~₹0.20 once new compact prompt/caching runs).`
                : `Profitable at ₹${pricing.rates.otherMessagesRateInr.toFixed(2)}/reply.`}
            </div>
          </div>
          <div className="bg-white/90 rounded border border-amber-200/80 p-2.5">
            <div className="font-semibold text-neutral-900">Utility &amp; Auth Templates</div>
            <div className="text-neutral-600 mt-0.5 font-mono">
              Client: ₹{pricing.rates.otherMessagesRateInr.toFixed(2)} vs Meta +GST: ₹{utilWithGst.toFixed(4)}
            </div>
            <div className="mt-1 text-[11px] font-medium text-emerald-800">
              Net +₹{(pricing.rates.otherMessagesRateInr - utilWithGst).toFixed(4)}/msg incl. GST.
            </div>
          </div>
        </div>
      </div>

      {mktWithGst > pricing.rates.marketingRateInr && (
        <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900 flex flex-wrap items-center justify-between gap-3">
          <div>
            <strong>Wholesale Margin Alert ({activeGstPct}% GST included):</strong> Meta India Marketing (₹{pricing.rates.actualMetaMarketingRateInr.toFixed(4)} + {activeGstPct}% GST = <strong>₹{mktWithGst.toFixed(4)}</strong>) exceeds your current Client Marketing charge of <strong>₹{pricing.rates.marketingRateInr.toFixed(2)}</strong> by <strong>₹{(mktWithGst - pricing.rates.marketingRateInr).toFixed(4)}/msg</strong> (if GST Input Credit is not reclaimed).
          </div>
          {onApplyProfitableMarketingRate && (
            <button
              type="button"
              disabled={savingLocal || savingRates}
              onClick={() => onApplyProfitableMarketingRate(Number(Math.max(1.15, recommendedMktInclGst).toFixed(2)))}
              className="min-h-11 sm:min-h-8 px-3 py-1.5 rounded-md bg-rose-700 hover:bg-rose-800 text-white font-semibold text-xs shrink-0 cursor-pointer"
            >
              Ensure Profit: Set ₹{Math.max(1.15, recommendedMktInclGst).toFixed(2)}
            </button>
          )}
        </div>
      )}

      {aiAll && (
        <div className="bg-white rounded-lg border border-neutral-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">
                All AI Models Usage &amp; Combined Costs (@ ₹{pricing.aiCosts?.usdToInrRate.toFixed(2)}/USD + {activeGstPct}% GST)
              </h2>
              <p className="text-xs text-neutral-500 mt-0.5">
                Combined spend across Claude Haiku 5.5 ($0.10/M in, $0.125/M cache W, $0.01/M cache R, $0.50/M out), Groq Whisper Turbo ($0.04/hr), OpenAI Mini Transcribe ($0.003/min), and cached/free requests billed to client at ₹{freeReqRate.toFixed(2)}/request.
              </p>
            </div>
            <Link
              href="/dashboard/claude-usage"
              className="text-xs font-semibold text-[#008069] hover:underline"
            >
              Compare with Anthropic Live Billing API
            </Link>
          </div>
          {pricing.liveAnthropicBilling?.configured && (
            <div className="p-3 rounded-lg bg-emerald-50/80 border border-emerald-200 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
              <div>
                <strong>Live Anthropic Billing API ({pricing.liveAnthropicBilling.workspaceName || "Classic Concepts"} • 30d):</strong>{" "}
                <span className="font-mono font-bold">
                  ₹{pricing.liveAnthropicBilling.totalWithGstInr.toFixed(2)}
                </span>{" "}
                <span className="text-emerald-800 font-mono">
                  (Base ₹{pricing.liveAnthropicBilling.baseInr.toFixed(2)} + GST ₹{pricing.liveAnthropicBilling.gstInr.toFixed(2)} | ${pricing.liveAnthropicBilling.workspaceSpendUsd.toFixed(4)})
                </span>
              </div>
              <div className="font-mono text-[11px] text-emerald-800">
                client_key: ${pricing.liveAnthropicBilling.clientKeyUsd.toFixed(4)} • admin_key: ${pricing.liveAnthropicBilling.adminKeyUsd.toFixed(4)}
                {typeof pricing.liveAnthropicBilling.organizationSpendUsd === "number" && (
                  <>
                    {" "}
                    • Org Total: ${pricing.liveAnthropicBilling.organizationSpendUsd.toFixed(2)}
                    {typeof pricing.liveAnthropicBilling.otherWorkspacesSpendUsd === "number" &&
                    pricing.liveAnthropicBilling.otherWorkspacesSpendUsd > 0
                      ? ` (+$${pricing.liveAnthropicBilling.otherWorkspacesSpendUsd.toFixed(2)} other workspaces)`
                      : ""}
                  </>
                )}
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3.5 rounded-lg bg-[#e8f5f0]/70 border border-[#a7dfd0] space-y-1">
              <div className="font-semibold text-[#005c4b]">WhatsApp Hub (ACRIO + Voice AI)</div>
              <div className="text-base font-bold text-[#005c4b] font-mono">
                ₹{(aiWa?.totalWithGstInr ?? 0).toFixed(2)}{" "}
                <span className="text-[11px] font-normal text-[#008069]">
                  (Base ₹{(aiWa?.baseInr ?? 0).toFixed(2)} + GST ₹{(aiWa?.gstInr ?? 0).toFixed(2)} | ${(aiWa?.totalUsd ?? 0).toFixed(4)})
                </span>
              </div>
              <div className="text-[11px] text-[#008069]">
                {aiWa?.billedCalls ?? 0} paid calls • Voice STT {aiVoice?.audioMinutes.toFixed(1) ?? "0.0"} mins ({aiVoice?.totalRequests ?? 0} notes) • Tokens In {(aiWa?.inputTokens ?? 0).toLocaleString("en-IN")} / Out {(aiWa?.outputTokens ?? 0).toLocaleString("en-IN")}
              </div>
            </div>
            <div className="p-3.5 rounded-lg bg-amber-50/70 border border-amber-200 space-y-1">
              <div className="font-semibold text-amber-950">Websites (classicconcepts.in + CE53)</div>
              <div className="text-base font-bold text-amber-950 font-mono">
                ₹{(aiWeb?.totalWithGstInr ?? 0).toFixed(2)}{" "}
                <span className="text-[11px] font-normal text-amber-800">
                  (Base ₹{(aiWeb?.baseInr ?? 0).toFixed(2)} + GST ₹{(aiWeb?.gstInr ?? 0).toFixed(2)} | ${(aiWeb?.totalUsd ?? 0).toFixed(4)})
                </span>
              </div>
              <div className="text-[11px] text-amber-800">
                {aiWeb?.billedCalls ?? 0} calls • In {(aiWeb?.inputTokens ?? 0).toLocaleString("en-IN")} • Cache W {(aiWeb?.cacheWriteTokens ?? 0).toLocaleString("en-IN")} • R {(aiWeb?.cacheReadTokens ?? 0).toLocaleString("en-IN")} • Out {(aiWeb?.outputTokens ?? 0).toLocaleString("en-IN")}
              </div>
            </div>
            <div className="p-3.5 rounded-lg bg-neutral-50 border border-neutral-300 space-y-1">
              <div className="font-semibold text-neutral-900">All AI Models Combined Total</div>
              <div className="text-base font-bold text-neutral-900 font-mono">
                ₹{aiAll.totalWithGstInr.toFixed(2)}{" "}
                <span className="text-[11px] font-normal text-neutral-600">
                  (Base ₹{aiAll.baseInr.toFixed(2)} + GST ₹{aiAll.gstInr.toFixed(2)} | ${aiAll.totalUsd.toFixed(4)})
                </span>
              </div>
              <div className="text-[11px] text-neutral-600">
                {totalRequestsAllModels} total requests ({aiAll.billedCalls} paid, {freeOrCachedRequestsCount} cached/free billed @ ₹{freeReqRate.toFixed(2)} = ₹{(totalRequestsAllModels * freeReqRate).toFixed(2)})
              </div>
            </div>
          </div>

          <div className="overflow-x-auto pt-1">
            <table className="w-full text-left border-collapse text-xs min-w-[760px]">
              <thead>
                <tr className="border-b border-neutral-200 text-neutral-500">
                  <th className="py-2 pr-3 font-medium">AI Model / Provider</th>
                  <th className="py-2 px-3 font-medium">Requests</th>
                  <th className="py-2 px-3 font-medium">Paid / Cached</th>
                  <th className="py-2 px-3 font-medium">Usage (Tokens / Audio)</th>
                  <th className="py-2 px-3 text-right font-medium">USD</th>
                  <th className="py-2 px-3 text-right font-medium">Base (₹)</th>
                  <th className="py-2 px-3 text-right font-medium">{activeGstPct}% GST</th>
                  <th className="py-2 pl-3 text-right font-medium">Total Incl. GST</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {aiByModel.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-4 text-center text-neutral-500">
                      No AI model calls logged yet.
                    </td>
                  </tr>
                ) : (
                  aiByModel.map((row) => {
                    const usageDetail =
                      row.provider === "Groq" || row.provider === "OpenAI" || row.audioSeconds > 0
                        ? `${(row.audioSeconds / 60).toFixed(2)} min (${row.audioSeconds.toFixed(1)}s)`
                        : row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens > 0
                        ? `In ${row.inputTokens.toLocaleString("en-IN")} • R ${row.cacheReadTokens.toLocaleString("en-IN")} • Out ${row.outputTokens.toLocaleString("en-IN")}`
                        : "Cache / Free bypass (0 tokens)";
                    return (
                      <tr key={row.model}>
                        <td className="py-2.5 pr-3 font-medium text-neutral-900">
                          <span>{row.label}</span>
                          <span className="block text-[11px] font-mono text-neutral-500">
                            {row.provider} • {row.model}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-neutral-800">
                          {row.totalRequests}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-neutral-600">
                          {row.billedCalls} / {row.cachedOrFreeCalls}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-neutral-600">
                          {usageDetail}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-neutral-700">
                          ${row.totalUsd.toFixed(4)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-neutral-700">
                          ₹{row.baseInr.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-neutral-600">
                          ₹{row.gstInr.toFixed(2)}
                        </td>
                        <td className="py-2.5 pl-3 text-right font-mono font-semibold text-neutral-900">
                          ₹{row.totalWithGstInr.toFixed(2)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              {aiByModel.length > 0 && (
                <tfoot>
                  <tr className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold text-neutral-900">
                    <td className="py-2.5 pr-3">Combined Total (All Models)</td>
                    <td className="py-2.5 px-3 font-mono">{totalRequestsAllModels}</td>
                    <td className="py-2.5 px-3 font-mono">
                      {aiAll.billedCalls} / {freeOrCachedRequestsCount}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-neutral-600">
                      {(aiAll.inputTokens + aiAll.outputTokens + aiAll.cacheReadTokens + aiAll.cacheWriteTokens).toLocaleString("en-IN")} tok • {(aiVoice?.audioMinutes ?? 0).toFixed(2)} min audio
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono">
                      ${aiAll.totalUsd.toFixed(4)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono">
                      ₹{aiAll.baseInr.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono">
                      ₹{aiAll.gstInr.toFixed(2)}
                    </td>
                    <td className="py-2.5 pl-3 text-right font-mono text-[#005c4b]">
                      ₹{aiAll.totalWithGstInr.toFixed(2)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {analytics && (
        <div className="bg-white rounded-lg border border-neutral-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">
                Period Profit & Traffic Analytics
              </h2>
              <p className="text-xs text-neutral-500 mt-0.5">
                Compare message volume, client billing, actual Meta + WhatsApp AI spend (incl. {activeGstPct}% GST), and net profit by time window.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: "today", label: "Today" },
                { id: "7d", label: "7 Days" },
                { id: "30d", label: "30 Days" },
                { id: "90d", label: "90 Days" },
                { id: "all", label: "All Time" },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onRangeChange(opt.id)}
                  className={`min-h-11 sm:min-h-8 px-2.5 py-1.5 rounded text-xs font-medium cursor-pointer ${
                    range === opt.id
                      ? "bg-neutral-900 text-white"
                      : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-neutral-50 border border-neutral-200">
              <div className="text-neutral-500">Period Client Billed</div>
              <div className="text-base font-bold text-neutral-900 mt-1 font-mono">
                ₹{(analytics.kpis.clientBilledInr ?? 0).toFixed(2)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-neutral-50 border border-neutral-200">
              <div className="text-neutral-500">Meta + {activeGstPct}% GST</div>
              <div className="text-base font-bold text-neutral-900 mt-1 font-mono">
                ₹{(analytics.kpis.metaWholesaleWithGstInr ?? 0).toFixed(2)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-sky-50/60 border border-sky-200">
              <div className="text-sky-800 font-medium">WA AI + {activeGstPct}% GST</div>
              <div className="text-base font-bold text-sky-950 mt-1 font-mono">
                ₹{(analytics.kpis.whatsappAiCostWithGstInr ?? 0).toFixed(2)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-amber-50/60 border border-amber-200">
              <div className="text-amber-800 font-medium">Sites AI + {activeGstPct}% GST</div>
              <div className="text-base font-bold text-amber-950 mt-1 font-mono">
                ₹{((analytics.kpis.ecosystemAiCostWithGstInr ?? 0) - (analytics.kpis.whatsappAiCostWithGstInr ?? 0)).toFixed(2)}
              </div>
            </div>
            <div
              className={`p-3 rounded-lg border ${
                (analytics.kpis.netMarginInr ?? 0) >= 0
                  ? "bg-emerald-50 border-emerald-200"
                  : "bg-rose-50 border-rose-200"
              }`}
            >
              <div
                className={`font-medium ${
                  (analytics.kpis.netMarginInr ?? 0) >= 0 ? "text-emerald-800" : "text-rose-800"
                }`}
              >
                Period Net Profit
              </div>
              <div
                className={`text-base font-bold mt-1 font-mono ${
                  (analytics.kpis.netMarginInr ?? 0) >= 0 ? "text-emerald-900" : "text-rose-900"
                }`}
              >
                {(analytics.kpis.netMarginInr ?? 0) >= 0 ? "+" : "-"}₹
                {Math.abs(analytics.kpis.netMarginInr ?? 0).toFixed(2)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-sky-50/40 border border-sky-200">
              <div className="text-sky-800 font-medium">AI Tokens In / Out</div>
              <div className="text-sm font-bold text-sky-950 mt-1 font-mono">
                {(analytics.kpis.aiTokensIn ?? 0).toLocaleString("en-IN")} /{" "}
                {(analytics.kpis.aiTokensOut ?? 0).toLocaleString("en-IN")}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-neutral-50 border border-neutral-200">
              <div className="text-neutral-500">ACRIO Turns</div>
              <div className="text-base font-bold text-neutral-900 mt-1 font-mono">
                {analytics.kpis.acrioRepliesCount}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-neutral-50 border border-neutral-200">
              <div className="text-neutral-500">Templates / Staff</div>
              <div className="text-base font-bold text-neutral-900 mt-1 font-mono">
                {analytics.kpis.templateMessagesCount} / {analytics.kpis.freeStaffRepliesCount}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="bg-white rounded-lg border border-neutral-200 p-5 space-y-3">
        <h2 className="text-sm font-semibold text-neutral-900">
          Profit & Margin by Message Category (Meta Rates + Actual AI + {activeGstPct}% GST)
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs min-w-[740px]">
            <thead>
              <tr className="border-b border-neutral-200 text-neutral-500">
                <th className="py-2.5 pr-3 font-medium">Message Type</th>
                <th className="py-2.5 px-3 font-medium">Count</th>
                <th className="py-2.5 px-3 font-medium">Client Rate</th>
                <th className="py-2.5 px-3 font-medium">Client Total</th>
                <th className="py-2.5 px-3 font-medium">Base Cost</th>
                <th className="py-2.5 px-3 font-medium">{activeGstPct}% GST</th>
                <th className="py-2.5 px-3 font-medium">Total Cost Incl. GST</th>
                <th className="py-2.5 pl-3 text-right font-medium">Net Profit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {pricing.byCategory.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-neutral-500">
                    No paid messages recorded yet.
                  </td>
                </tr>
              ) : (
                pricing.byCategory.map((c) => {
                  const baseCost = (c.metaBaseCostInr ?? 0) + (c.aiBaseCostInr ?? 0);
                  const gstCost = (c.metaGstInr ?? 0) + (c.aiGstInr ?? 0);
                  const totalCost = c.actualMetaCostInr ?? 0;
                  const margin = c.netMarginInr ?? 0;
                  return (
                    <tr key={c.category}>
                      <td className="py-3 pr-3 font-medium text-neutral-900">
                        {friendlyCategoryName(c.category)}
                        {c.category === "ACRIO" && (
                          <span className="block text-[11px] font-normal text-[#008069]">
                            Meta 24h fee ₹0 + Real WhatsApp Claude Haiku tokens
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-neutral-700">{c.messageCount}</td>
                      <td className="py-3 px-3 font-mono">₹{c.unitRateInr.toFixed(2)}</td>
                      <td className="py-3 px-3 font-mono font-semibold text-neutral-900">
                        ₹{c.totalBilledInr.toFixed(2)}
                      </td>
                      <td className="py-3 px-3 font-mono text-neutral-600">
                        ₹{baseCost.toFixed(2)}
                      </td>
                      <td className="py-3 px-3 font-mono text-neutral-600">
                        ₹{gstCost.toFixed(2)}
                      </td>
                      <td className="py-3 px-3 font-mono font-medium text-neutral-900">
                        ₹{totalCost.toFixed(2)}
                      </td>
                      <td
                        className={`py-3 pl-3 text-right font-mono font-semibold ${
                          margin >= 0 ? "text-emerald-700" : "text-rose-700"
                        }`}
                      >
                        {margin >= 0 ? "+" : "-"}₹{Math.abs(margin).toFixed(2)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <DevRateAndLedgerSection
        pricing={pricing}
        activeGstPct={activeGstPct}
        mktWithGst={mktWithGst}
        utilWithGst={utilWithGst}
        gstMult={gstMult}
        rateForm={{
          clientMkt,
          setClientMkt,
          clientOther,
          setClientOther,
          clientFreeReq,
          setClientFreeReq,
          monthlyFee: monthlyFeeInput,
          setMonthlyFee: setMonthlyFeeInput,
          monthlyMin,
          setMonthlyMin,
          metaMkt,
          setMetaMkt,
          metaUtil,
          setMetaUtil,
          metaAuth,
          setMetaAuth,
          metaServ,
          setMetaServ,
          gstRatePct,
          setGstRatePct,
          usdToInrRate,
          setUsdToInrRate,
          savingRates: savingLocal || savingRates,
          onSaveDevRates: (e) => void handleSaveDevRates(e),
        }}
      />
    </div>
  );
});

export default DevProfitTab;
