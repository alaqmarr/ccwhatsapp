import type { AuthenticatedUser } from "@cc/auth";
import { fetchLiveAnthropicActualCostsSnapshot } from "@cc/connections";
import {
  computeClaudeAiCostBreakdown,
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  readAiTraceLogs,
} from "@cc/database";
import { isDevRole } from "@cc/rbac";

function clientUnitRateForCategory(
  category: string,
  rates: {
    clientMarketingRateInr: number;
    clientOtherRateInr: number;
    clientFreeRequestRateInr: number;
  }
): number {
  const upper = String(category || "").toUpperCase();
  if (upper === "MARKETING") return rates.clientMarketingRateInr;
  if (
    upper === "SERVICE" ||
    upper === "FREE_CHAT" ||
    upper === "AI_AND_FREE_REQUESTS"
  ) {
    return rates.clientFreeRequestRateInr;
  }
  return rates.clientOtherRateInr;
}

function computeClientMonthlyPlanTotals(
  usageBilledInr: number,
  monthlyPlatformFeeInr: number,
  monthlyMinimumBillInr: number
) {
  const usageRounded = Number(usageBilledInr.toFixed(2));
  const platformFeeRounded = Number(monthlyPlatformFeeInr.toFixed(2));
  const minFloorRounded = Number(monthlyMinimumBillInr.toFixed(2));
  const basePlusUsage = Number((platformFeeRounded + usageRounded).toFixed(2));
  const minimumAdjustmentInr = Number(
    Math.max(0, minFloorRounded - basePlusUsage).toFixed(2)
  );
  const totalBilledInr = Number(
    (basePlusUsage + minimumAdjustmentInr).toFixed(2)
  );
  return {
    usageBilledInr: usageRounded,
    monthlyPlatformFeeInr: platformFeeRounded,
    monthlyMinimumBillInr: minFloorRounded,
    minimumAdjustmentInr,
    totalBilledInr,
  };
}

export async function loadPricingPayload(
  user: AuthenticatedUser,
  requestedScope?: string | null
) {
  if (isDevRole(user.role) && requestedScope === "dev") {
    return loadDevPricingPayload();
  }
  return loadCostBreakdownPayload(user);
}

export async function loadCostBreakdownPayload(user: AuthenticatedUser) {
  await ensureDatabasesBootstrapped();
  const bill = getRawLibSqlClient("billing_ops");

  const [cfgRes, summaryRes, recentRes] = await Promise.all([
    bill.execute(`SELECT * FROM pricing_config WHERE id = 'default' LIMIT 1`),
    bill.execute(
      `SELECT
         category,
         COUNT(*) as messageCount,
         SUM(client_unit_rate_inr) as totalClientBilled
       FROM message_billing_ledger
       GROUP BY category`
    ),
    bill.execute(
      `SELECT * FROM message_billing_ledger ORDER BY billed_at DESC LIMIT 25`
    ),
  ]);

  const cfg = (cfgRes.rows[0] || {}) as Record<string, unknown>;
  const clientMarketingRateInr = Number(cfg.client_marketing_rate_inr ?? 1.25);
  const clientOtherRateInr = Number(cfg.client_other_rate_inr ?? 0.45);
  const clientFreeRequestRateInr = Number(
    cfg.client_free_request_rate_inr ?? 0.25
  );
  const monthlyPlatformFeeInr = Number(cfg.monthly_platform_fee_inr ?? 5500.0);
  const monthlyMinimumBillInr = Number(cfg.monthly_minimum_bill_inr ?? 6750.0);

  const byCategory = summaryRes.rows.map((r) => {
    const category = String(r.category);
    return {
      category,
      messageCount: Number(r.messageCount ?? 0),
      unitRateInr: clientUnitRateForCategory(category, {
        clientMarketingRateInr,
        clientOtherRateInr,
        clientFreeRequestRateInr,
      }),
      totalBilledInr: Number(Number(r.totalClientBilled ?? 0).toFixed(2)),
    };
  });

  const aiReport = await readAiTraceLogs({ limit: 5000 });
  const aiAndFreeRequestsCount = aiReport.entries.length;
  if (aiAndFreeRequestsCount > 0 && clientFreeRequestRateInr > 0) {
    byCategory.push({
      category: "AI_AND_FREE_REQUESTS",
      messageCount: aiAndFreeRequestsCount,
      unitRateInr: clientFreeRequestRateInr,
      totalBilledInr: Number(
        (aiAndFreeRequestsCount * clientFreeRequestRateInr).toFixed(2)
      ),
    });
  }

  const totalMessages = byCategory.reduce((acc, x) => acc + x.messageCount, 0);
  const usageSum = byCategory.reduce((acc, x) => acc + x.totalBilledInr, 0);
  const planTotals = computeClientMonthlyPlanTotals(
    usageSum,
    monthlyPlatformFeeInr,
    monthlyMinimumBillInr
  );

  const recentEntries = recentRes.rows.map((r) => ({
    id: String(r.id),
    customerPhone: String(r.customer_phone),
    category: String(r.category),
    clientUnitRateInr: Number(r.client_unit_rate_inr ?? 0),
    staffName: String(r.staff_name),
    billedAt: String(r.billed_at),
  }));

  return {
    ok: true as const,
    viewMode: "client_set_pricing" as const,
    viewerIsDev: isDevRole(user.role),
    currency: "INR",
    rates: {
      marketingRateInr: clientMarketingRateInr,
      otherMessagesRateInr: clientOtherRateInr,
      freeRequestRateInr: clientFreeRequestRateInr,
      monthlyPlatformFeeInr: planTotals.monthlyPlatformFeeInr,
      monthlyMinimumBillInr: planTotals.monthlyMinimumBillInr,
    },
    totals: {
      totalMessages,
      usageBilledInr: planTotals.usageBilledInr,
      monthlyPlatformFeeInr: planTotals.monthlyPlatformFeeInr,
      minimumAdjustmentInr: planTotals.minimumAdjustmentInr,
      totalBilledInr: planTotals.totalBilledInr,
    },
    byCategory,
    recentEntries,
  };
}

export async function loadDevPricingPayload() {
  await ensureDatabasesBootstrapped();
  const bill = getRawLibSqlClient("billing_ops");

  const [cfgRes, summaryRes, modeSummaryRes, recentRes] = await Promise.all([
    bill.execute(`SELECT * FROM pricing_config WHERE id = 'default' LIMIT 1`),
    bill.execute(
      `SELECT
         category,
         COUNT(*) as messageCount,
         SUM(CASE WHEN COALESCE(delivery_mode, 'LIVE_META_CLOUD') = 'LIVE_META_CLOUD' THEN 1 ELSE 0 END) as liveMessageCount,
         SUM(client_unit_rate_inr) as totalClientBilled,
         SUM(actual_meta_unit_cost_inr) as totalActualMetaCost,
         SUM(margin_inr) as totalMargin
       FROM message_billing_ledger
       GROUP BY category`
    ),
    bill.execute(
      `SELECT
         COALESCE(delivery_mode, 'LIVE_META_CLOUD') as deliveryMode,
         COUNT(*) as cnt,
         SUM(client_unit_rate_inr) as billed
       FROM message_billing_ledger
       GROUP BY COALESCE(delivery_mode, 'LIVE_META_CLOUD')`
    ),
    bill.execute(
      `SELECT * FROM message_billing_ledger ORDER BY billed_at DESC LIMIT 25`
    ),
  ]);

  const cfg = (cfgRes.rows[0] || {}) as Record<string, unknown>;
  const clientMarketingRateInr = Number(cfg.client_marketing_rate_inr ?? 1.25);
  const clientOtherRateInr = Number(cfg.client_other_rate_inr ?? 0.45);
  const clientFreeRequestRateInr = Number(
    cfg.client_free_request_rate_inr ?? 0.25
  );
  const monthlyPlatformFeeInr = Number(cfg.monthly_platform_fee_inr ?? 5500.0);
  const monthlyMinimumBillInr = Number(cfg.monthly_minimum_bill_inr ?? 6750.0);
  const actualMetaMarketingRateInr = Number(cfg.actual_meta_marketing_rate_inr ?? 0.8631);
  const actualMetaUtilityRateInr = Number(cfg.actual_meta_utility_rate_inr ?? 0.115);
  const actualMetaAuthRateInr = Number(cfg.actual_meta_auth_rate_inr ?? 0.115);
  const actualMetaServiceRateInr = Number(cfg.actual_meta_service_rate_inr ?? 0.0);
  const gstRatePct = Number(cfg.gst_rate_pct ?? 18.0);
  const usdToInrRate = Number(cfg.usd_to_inr_rate ?? 93.4);
  const gstMultiplier = 1 + gstRatePct / 100;

  const aiReport = await readAiTraceLogs({ limit: 5000 });
  const [aiCosts, liveAnthropicBilling] = await Promise.all([
    Promise.resolve(
      computeClaudeAiCostBreakdown(aiReport.entries, {
        usdToInrRate,
        gstRatePct,
      })
    ),
    fetchLiveAnthropicActualCostsSnapshot({
      preset: "30d",
      usdToInrRate,
      gstRatePct,
    }).catch(() => null),
  ]);

  const metaRateForCategory = (cat: string): number => {
    switch (String(cat || "").toUpperCase()) {
      case "MARKETING":
        return actualMetaMarketingRateInr;
      case "UTILITY":
        return actualMetaUtilityRateInr;
      case "AUTHENTICATION":
        return actualMetaAuthRateInr;
      case "ACRIO":
      case "SERVICE":
        return actualMetaServiceRateInr;
      default:
        return actualMetaUtilityRateInr;
    }
  };

  let metaBaseTotal = 0;
  let metaGstTotal = 0;

  // When ai.logs has zero local WA traces (e.g. cold host) but Anthropic live billing API has real workspace spend, use live client_key cost
  const waAiBaseInr =
    aiCosts.whatsappHub.totalWithGstInr > 0
      ? aiCosts.whatsappHub.baseInr
      : liveAnthropicBilling?.configured
      ? Number((liveAnthropicBilling.clientKeyUsd * usdToInrRate).toFixed(2))
      : 0;
  const waAiGstInr =
    aiCosts.whatsappHub.totalWithGstInr > 0
      ? aiCosts.whatsappHub.gstInr
      : liveAnthropicBilling?.configured
      ? Number((waAiBaseInr * (gstRatePct / 100)).toFixed(2))
      : 0;
  const waAiWithGstInr =
    aiCosts.whatsappHub.totalWithGstInr > 0
      ? aiCosts.whatsappHub.totalWithGstInr
      : Number((waAiBaseInr + waAiGstInr).toFixed(2));

  const voiceBaseInr = aiCosts.voiceStt?.baseInr ?? 0;
  const voiceGstInr = aiCosts.voiceStt?.gstInr ?? 0;
  const voiceWithGstInr = aiCosts.voiceStt?.totalWithGstInr ?? 0;
  const haikuOnlyWaBaseInr = Math.max(0, Number((waAiBaseInr - voiceBaseInr).toFixed(2)));
  const haikuOnlyWaGstInr = Math.max(0, Number((waAiGstInr - voiceGstInr).toFixed(2)));
  const haikuOnlyWaWithGstInr = Math.max(
    0,
    Number((waAiWithGstInr - voiceWithGstInr).toFixed(2))
  );
  let attachedWaHaiku = false;

  const byCategory = summaryRes.rows.map((r) => {
    const category = String(r.category);
    const messageCount = Number(r.messageCount ?? 0);
    const liveCount = Number(r.liveMessageCount ?? messageCount);
    const clientRate = clientUnitRateForCategory(category, {
      clientMarketingRateInr,
      clientOtherRateInr,
      clientFreeRequestRateInr,
    });
    const totalBilledInr = Number(Number(r.totalClientBilled ?? 0).toFixed(2));
    const metaUnitBase = metaRateForCategory(category);
    const metaBaseInr = Number((liveCount * metaUnitBase).toFixed(4));
    const metaGstInr = Number((metaBaseInr * (gstRatePct / 100)).toFixed(4));
    const metaWithGstInr = Number((metaBaseInr + metaGstInr).toFixed(4));

    metaBaseTotal += metaBaseInr;
    metaGstTotal += metaGstInr;

    const isAcrio = category === "ACRIO";
    if (isAcrio) attachedWaHaiku = true;
    const aiBaseInr = isAcrio ? haikuOnlyWaBaseInr : 0;
    const aiGstInr = isAcrio ? haikuOnlyWaGstInr : 0;
    const aiWithGstInr = isAcrio ? haikuOnlyWaWithGstInr : 0;

    const actualCombinedBaseInr = Number((metaBaseInr + aiBaseInr).toFixed(2));
    const actualCombinedWithGstInr = Number((metaWithGstInr + aiWithGstInr).toFixed(2));
    const netMarginExGstInr = Number((totalBilledInr - actualCombinedBaseInr).toFixed(2));
    const netMarginWithGstInr = Number((totalBilledInr - actualCombinedWithGstInr).toFixed(2));

    return {
      category,
      messageCount,
      unitRateInr: clientRate,
      totalBilledInr,
      metaUnitRateInr: metaUnitBase,
      metaBaseCostInr: metaBaseInr,
      metaGstInr,
      metaWithGstInr,
      aiBaseCostInr: aiBaseInr,
      aiGstInr,
      aiWithGstInr,
      actualMetaCostInr: actualCombinedWithGstInr,
      netMarginExGstInr,
      netMarginInr: netMarginWithGstInr,
    };
  });

  if (aiCosts.totalRequestsAllModels > 0 && clientFreeRequestRateInr > 0) {
    const reqCount = aiCosts.totalRequestsAllModels;
    const reqBilledInr = Number((reqCount * clientFreeRequestRateInr).toFixed(2));
    const aiBaseCostInr = attachedWaHaiku ? voiceBaseInr : waAiBaseInr;
    const aiGstInr = attachedWaHaiku ? voiceGstInr : waAiGstInr;
    const aiWithGstInr = attachedWaHaiku ? voiceWithGstInr : waAiWithGstInr;
    byCategory.push({
      category: "AI_AND_FREE_REQUESTS",
      messageCount: reqCount,
      unitRateInr: clientFreeRequestRateInr,
      totalBilledInr: reqBilledInr,
      metaUnitRateInr: 0,
      metaBaseCostInr: 0,
      metaGstInr: 0,
      metaWithGstInr: 0,
      aiBaseCostInr,
      aiGstInr,
      aiWithGstInr,
      actualMetaCostInr: aiWithGstInr,
      netMarginExGstInr: Number((reqBilledInr - aiBaseCostInr).toFixed(2)),
      netMarginInr: Number((reqBilledInr - aiWithGstInr).toFixed(2)),
    });
  }

  const totalMessages = byCategory.reduce((acc, x) => acc + x.messageCount, 0);
  const usageSum = byCategory.reduce((acc, x) => acc + x.totalBilledInr, 0);
  const planTotals = computeClientMonthlyPlanTotals(
    usageSum,
    monthlyPlatformFeeInr,
    monthlyMinimumBillInr
  );
  const totalClientBilledInr = planTotals.totalBilledInr;
  const clientGstInr = Number((totalClientBilledInr * (gstRatePct / 100)).toFixed(2));
  const clientTotalInclGstInr = Number((totalClientBilledInr + clientGstInr).toFixed(2));

  let liveMessagesCount = 0;
  let liveClientBilledInr = 0;
  let sandboxOrSeedMessagesCount = 0;
  let sandboxOrSeedBilledInr = 0;
  for (const mr of modeSummaryRes.rows) {
    const mode = String(mr.deliveryMode || "LIVE_META_CLOUD");
    const cnt = Number(mr.cnt ?? 0);
    const billed = Number(mr.billed ?? 0);
    if (mode === "LIVE_META_CLOUD") {
      liveMessagesCount += cnt;
      liveClientBilledInr += billed;
    } else {
      sandboxOrSeedMessagesCount += cnt;
      sandboxOrSeedBilledInr += billed;
    }
  }

  const recentEntries = recentRes.rows.map((r) => {
    const category = String(r.category);
    const clientRate = Number(r.client_unit_rate_inr ?? 0);
    const deliveryMode = String(r.delivery_mode || "LIVE_META_CLOUD");
    const isLive = deliveryMode === "LIVE_META_CLOUD";
    const unitMetaBase = isLive ? metaRateForCategory(category) : 0;
    const unitMetaWithGst = Number((unitMetaBase * gstMultiplier).toFixed(4));
    return {
      id: String(r.id),
      customerPhone: String(r.customer_phone),
      category,
      clientUnitRateInr: clientRate,
      staffName: String(r.staff_name),
      billedAt: String(r.billed_at),
      deliveryMode,
      actualMetaUnitCostInr: unitMetaBase,
      actualMetaUnitWithGstInr: unitMetaWithGst,
      marginInr: Number((clientRate - unitMetaWithGst).toFixed(4)),
    };
  });

  const totalMetaBaseInr = Number(metaBaseTotal.toFixed(2));
  const totalMetaGstInr = Number(metaGstTotal.toFixed(2));
  const totalMetaWithGstInr = Number((totalMetaBaseInr + totalMetaGstInr).toFixed(2));

  const totalActualCostExGstInr = Number(
    (totalMetaBaseInr + waAiBaseInr).toFixed(2)
  );
  const totalActualGstInr = Number(
    (totalMetaGstInr + waAiGstInr).toFixed(2)
  );
  const totalActualMetaCostInr = Number(
    (totalMetaWithGstInr + waAiWithGstInr).toFixed(2)
  );
  const totalNetMarginExGstInr = Number(
    (totalClientBilledInr - totalActualCostExGstInr).toFixed(2)
  );
  const totalNetMarginInr = Number(
    (totalClientBilledInr - totalActualMetaCostInr).toFixed(2)
  );
  const effectiveEcosystemAiWithGstInr =
    liveAnthropicBilling?.configured &&
    liveAnthropicBilling.totalWithGstInr > aiCosts.allEcosystem.totalWithGstInr
      ? liveAnthropicBilling.totalWithGstInr
      : aiCosts.allEcosystem.totalWithGstInr;
  const totalEcosystemCostWithGstInr = Number(
    (totalMetaWithGstInr + effectiveEcosystemAiWithGstInr).toFixed(2)
  );

  return {
    ok: true as const,
    viewMode: "dev_actual_and_margin" as const,
    currency: "INR",
    rates: {
      marketingRateInr: clientMarketingRateInr,
      otherMessagesRateInr: clientOtherRateInr,
      freeRequestRateInr: clientFreeRequestRateInr,
      monthlyPlatformFeeInr: planTotals.monthlyPlatformFeeInr,
      monthlyMinimumBillInr: planTotals.monthlyMinimumBillInr,
      actualMetaMarketingRateInr,
      actualMetaUtilityRateInr,
      actualMetaAuthRateInr,
      actualMetaServiceRateInr,
      gstRatePct,
      usdToInrRate,
    },
    totals: {
      totalMessages,
      liveMessagesCount,
      liveClientBilledInr: Number(liveClientBilledInr.toFixed(2)),
      sandboxOrSeedMessagesCount,
      sandboxOrSeedBilledInr: Number(sandboxOrSeedBilledInr.toFixed(2)),
      usageBilledInr: planTotals.usageBilledInr,
      monthlyPlatformFeeInr: planTotals.monthlyPlatformFeeInr,
      minimumAdjustmentInr: planTotals.minimumAdjustmentInr,
      totalBilledInr: totalClientBilledInr,
      clientGstInr,
      clientTotalInclGstInr,
      totalMetaBaseInr,
      totalMetaGstInr,
      totalMetaWithGstInr,
      totalActualCostExGstInr,
      totalActualGstInr,
      totalActualMetaCostInr,
      totalNetMarginExGstInr,
      totalNetMarginInr,
      totalEcosystemCostWithGstInr,
      marginPercentage:
        totalClientBilledInr > 0
          ? Number(((totalNetMarginInr / totalClientBilledInr) * 100).toFixed(1))
          : 0,
    },
    aiCosts,
    liveAnthropicBilling,
    byCategory,
    recentEntries,
  };
}
