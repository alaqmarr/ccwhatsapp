import crypto from "node:crypto";
import { ensureDatabasesBootstrapped, getRawLibSqlClient } from "@cc/database";

export type BillingMessageCategory =
  | "MARKETING"
  | "UTILITY"
  | "AUTHENTICATION"
  | "ACRIO"
  | "SERVICE";

const PRICING_CACHE_TTL_MS = 30_000;
let pricingCacheEntry: {
  key: string;
  expiresAt: number;
  cfg: Record<string, unknown>;
} | null = null;

export function invalidateBillingPricingCache(): void {
  pricingCacheEntry = null;
}

/**
 * Dual-Ledger Billing Engine:
 * - Billed to client on ALL requests (including 24h staff replies & free requests):
 *   1. Staff 24h replies & free/cached requests (`SERVICE` -> client_free_request_rate_inr, Meta ₹0.00)
 *   2. ACRIO automated replies (`ACRIO` -> client_other_rate_inr)
 *   3. Templated messages (`MARKETING` -> client_marketing_rate_inr; `UTILITY` / `AUTHENTICATION` -> client_other_rate_inr)
 * - DEV sees actual Meta / AI cost + exact net margin per message!
 */
export async function recordDualPricingLedgerEntry(params: {
  messageId?: string;
  broadcastId?: string;
  conversationId?: string;
  customerPhone: string;
  category: BillingMessageCategory;
  staffName: string;
  deliveryMode?: "LIVE_META_CLOUD" | "SANDBOX_SIMULATOR" | "SEED";
}): Promise<{
  clientUnitRateInr: number;
  actualMetaUnitCostInr: number;
  marginInr: number;
}> {
  await ensureDatabasesBootstrapped();
  const bill = getRawLibSqlClient("billing_ops");
  const cacheKey = `${process.env.DATABASE_URL || process.env.PG_DATABASE_URL || ""}|${process.env.CC_DB_DIR || ""}`;
  const nowMs = Date.now();
  let cfg: Record<string, unknown>;
  if (
    pricingCacheEntry &&
    pricingCacheEntry.key === cacheKey &&
    nowMs < pricingCacheEntry.expiresAt
  ) {
    cfg = pricingCacheEntry.cfg;
  } else {
    const cfgRes = await bill.execute(
      `SELECT * FROM pricing_config WHERE id = 'default' LIMIT 1`
    );
    cfg = (cfgRes.rows[0] || {}) as Record<string, unknown>;
    if (cfgRes.rows.length > 0) {
      pricingCacheEntry = {
        key: cacheKey,
        expiresAt: nowMs + PRICING_CACHE_TTL_MS,
        cfg,
      };
    }
  }

  const clientMarketing = Number(cfg.client_marketing_rate_inr ?? 1.25);
  const clientOther = Number(cfg.client_other_rate_inr ?? 0.45);
  const clientFreeRequest = Number(cfg.client_free_request_rate_inr ?? 0.25);

  const metaMarketing = Number(cfg.actual_meta_marketing_rate_inr ?? 0.8631);
  const metaUtility = Number(cfg.actual_meta_utility_rate_inr ?? 0.115);
  const metaAuth = Number(cfg.actual_meta_auth_rate_inr ?? 0.115);
  const metaAcrio = Number(cfg.actual_meta_service_rate_inr ?? 0.0);

  const clientUnitRateInr =
    params.category === "MARKETING"
      ? clientMarketing
      : params.category === "SERVICE"
      ? clientFreeRequest
      : clientOther;

  let actualMetaUnitCostInr = metaUtility;
  if (params.category === "MARKETING") actualMetaUnitCostInr = metaMarketing;
  else if (params.category === "AUTHENTICATION") actualMetaUnitCostInr = metaAuth;
  else if (params.category === "ACRIO" || params.category === "SERVICE") {
    actualMetaUnitCostInr = metaAcrio;
  }

  const marginInr = Number(
    (clientUnitRateInr - actualMetaUnitCostInr).toFixed(4)
  );
  const deliveryMode = params.deliveryMode || "LIVE_META_CLOUD";

  await bill.execute({
    sql: `INSERT INTO message_billing_ledger (
      id, message_id, broadcast_id, conversation_id, customer_phone,
      category, client_unit_rate_inr, actual_meta_unit_cost_inr, margin_inr, delivery_mode, staff_name, billed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      `ldg_${crypto.randomUUID().slice(0, 10)}`,
      params.messageId || null,
      params.broadcastId || null,
      params.conversationId || null,
      params.customerPhone,
      params.category,
      clientUnitRateInr,
      actualMetaUnitCostInr,
      marginInr,
      deliveryMode,
      params.staffName,
      new Date().toISOString(),
    ],
  });

  return { clientUnitRateInr, actualMetaUnitCostInr, marginInr };
}
