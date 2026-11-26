import { CLAUDE_HAIKU_RATES_USD_PER_1M } from "@cc/database";
import { loadSavedBillingConfigFromDb } from "./api-client";
import { getClaudeUsageAndSpendComparison } from "./comparison-report";
import type { TokenMetrics, UsagePresetRange } from "./types";

export interface LiveAnthropicActualCostsSnapshot {
  configured: boolean;
  source: "ANTHROPIC_LIVE_API";
  organizationName: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  startingAtUtc: string;
  endingAtUtc: string;
  workspaceSpendUsd: number;
  organizationSpendUsd: number | null;
  otherWorkspacesSpendUsd: number | null;
  baseInr: number;
  gstInr: number;
  totalWithGstInr: number;
  clientKeyId: string | null;
  clientKeyTokens: TokenMetrics;
  clientKeyUsd: number;
  clientKeyWithGstInr: number;
  adminKeyId: string | null;
  adminKeyTokens: TokenMetrics;
  adminKeyUsd: number;
  adminKeyWithGstInr: number;
}

function computeUsdFromHaikuTokens(tokens: TokenMetrics): number {
  const usd =
    (tokens.inputTokens * CLAUDE_HAIKU_RATES_USD_PER_1M.input +
      tokens.outputTokens * CLAUDE_HAIKU_RATES_USD_PER_1M.output +
      tokens.cacheWriteTokens * CLAUDE_HAIKU_RATES_USD_PER_1M.cacheWrite5m +
      tokens.cacheReadTokens * CLAUDE_HAIKU_RATES_USD_PER_1M.cacheRead) /
    1_000_000;
  return Number(usd.toFixed(6));
}

async function hasConfiguredAnthropicOrgAdminKey(): Promise<boolean> {
  const envKey = String(
    process.env.ANTHROPIC_ORG_ADMIN_API_KEY ||
      process.env.ACRIO_ANTHROPIC_ORG_ADMIN_API_KEY ||
      process.env.ACRO_ANTHROPIC_ORG_ADMIN_API_KEY ||
      (String(process.env.ANTHROPIC_ADMIN_API_KEY || "").startsWith("sk-ant-admin")
        ? process.env.ANTHROPIC_ADMIN_API_KEY
        : "")
  ).trim();
  if (envKey.startsWith("sk-ant-admin")) return true;

  const saved = await loadSavedBillingConfigFromDb().catch(
    () => ({} as Record<string, string>)
  );
  return (
    String(saved.ANTHROPIC_ORG_ADMIN_API_KEY || "").startsWith("sk-ant-admin") ||
    String(saved.ACRIO_ANTHROPIC_ORG_ADMIN_API_KEY || "").startsWith("sk-ant-admin") ||
    String(saved.ACRO_ANTHROPIC_ORG_ADMIN_API_KEY || "").startsWith("sk-ant-admin")
  );
}

/**
 * Queries Anthropic's official Organization Billing API (`cost_report` + `usage_report/messages`,
 * cached for 5m) for the isolated Classic Concepts workspace whenever an Org Admin key is configured.
 * Safely returns `null` when unconfigured, offline, or timed out.
 */
export async function fetchLiveAnthropicActualCostsSnapshot(opts?: {
  preset?: UsagePresetRange;
  startingAtUtc?: string | null;
  endingAtUtc?: string | null;
  usdToInrRate?: number;
  gstRatePct?: number;
  timeoutMs?: number;
}): Promise<LiveAnthropicActualCostsSnapshot | null> {
  if (!(await hasConfiguredAnthropicOrgAdminKey())) {
    return null;
  }

  const usdToInr =
    typeof opts?.usdToInrRate === "number" && opts.usdToInrRate > 0
      ? opts.usdToInrRate
      : 93.4;
  const gstPct =
    typeof opts?.gstRatePct === "number" && opts.gstRatePct >= 0
      ? opts.gstRatePct
      : 18;
  const gstMult = 1 + gstPct / 100;
  const timeoutMs = opts?.timeoutMs ?? 3500;

  try {
    const report = await Promise.race([
      getClaudeUsageAndSpendComparison({
        preset: opts?.startingAtUtc ? "custom" : opts?.preset || "30d",
        startingAt: opts?.startingAtUtc ?? null,
        endingAt: opts?.endingAtUtc ?? null,
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);

    if (!report || !report.ok) return null;
    if (
      report.overallStatus === "MISSING_CONFIG" ||
      report.overallStatus === "FETCH_ERROR"
    ) {
      return null;
    }

    const clientKeyUsd = computeUsdFromHaikuTokens(report.acrio.tokens);
    const adminKeyUsd = computeUsdFromHaikuTokens(report.acro.tokens);
    const wsRawUsd =
      report.sharedWorkspaceSpend?.totalSpendUsd ??
      report.acrio.totalSpendUsd ??
      Number((clientKeyUsd + adminKeyUsd).toFixed(6));
    const workspaceSpendUsd = Number(wsRawUsd.toFixed(4));
    const baseInr = Number((workspaceSpendUsd * usdToInr).toFixed(2));
    const gstInr = Number((baseInr * (gstPct / 100)).toFixed(2));
    const totalWithGstInr = Number((baseInr + gstInr).toFixed(2));

    return {
      configured: true,
      source: "ANTHROPIC_LIVE_API",
      organizationName: report.acrio.identity.organizationName,
      workspaceId:
        report.sharedWorkspaceSpend?.workspaceId ||
        report.acrio.identity.workspaceId ||
        null,
      workspaceName:
        report.sharedWorkspaceSpend?.workspaceName ||
        report.acrio.identity.workspaceName ||
        "Classic Concepts",
      startingAtUtc: report.startingAtUtc,
      endingAtUtc: report.endingAtUtc,
      workspaceSpendUsd,
      organizationSpendUsd: report.organizationTotalSpendUsd,
      otherWorkspacesSpendUsd: report.otherWorkspacesSpendUsd ?? null,
      baseInr,
      gstInr,
      totalWithGstInr,
      clientKeyId: report.acrio.identity.apiKeyId,
      clientKeyTokens: report.acrio.tokens,
      clientKeyUsd,
      clientKeyWithGstInr: Number((clientKeyUsd * usdToInr * gstMult).toFixed(2)),
      adminKeyId: report.acro.identity.apiKeyId,
      adminKeyTokens: report.acro.tokens,
      adminKeyUsd,
      adminKeyWithGstInr: Number((adminKeyUsd * usdToInr * gstMult).toFixed(2)),
    };
  } catch {
    return null;
  }
}
