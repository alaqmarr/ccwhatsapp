import type { UserRole } from "@cc/rbac";
import {
  ensureDatabasesBootstrapped,
  getOrCreateExternalOrdersApiConfig,
  getRawLibSqlClient,
  listOrdersAndQuotations,
  SHIPPING_PROVIDERS,
} from "@cc/database";
import { mapApprovedTemplateRow } from "@/lib/inbox-server/template-mapper";

function maskApiKey(key: string): string {
  if (key.length <= 10) return "••••••••";
  return `${key.slice(0, 8)}••••••••${key.slice(-4)}`;
}

export async function loadOrdersDashboardPayload(opts: {
  userRole: UserRole;
  statusFilter?: string;
  query?: string;
  limit?: number;
}) {
  await ensureDatabasesBootstrapped();
  const mkt = getRawLibSqlClient("marketing");
  const bill = getRawLibSqlClient("billing_ops");

  const [data, tplRes, priceRes, apiCfg] = await Promise.all([
    listOrdersAndQuotations({
      statusFilter: opts.statusFilter || "ALL",
      query: opts.query || "",
      limit: opts.limit ?? 300,
    }),
    mkt.execute(
      `SELECT * FROM templates WHERE approval_status = 'APPROVED' ORDER BY name ASC`
    ),
    bill
      .execute(`SELECT client_marketing_rate_inr, client_other_rate_inr FROM pricing_config LIMIT 1`)
      .catch(() => ({ rows: [] as Record<string, unknown>[] })),
    getOrCreateExternalOrdersApiConfig(),
  ]);

  const approvedTemplates = tplRes.rows.map((r) =>
    mapApprovedTemplateRow(r as Record<string, unknown>)
  );

  const canManageApiKey = ["DEV", "SUPERADMIN", "MANAGER", "ADMIN"].includes(
    opts.userRole
  );
  const canRotateApiKey = ["DEV", "SUPERADMIN"].includes(opts.userRole);

  const pRow = priceRes.rows[0] as Record<string, unknown> | undefined;
  const rates = {
    marketingRateInr: Number(pRow?.client_marketing_rate_inr ?? 0.95),
    otherRateInr: Number(pRow?.client_other_rate_inr ?? 0.3),
  };

  return {
    ok: true as const,
    orders: data.orders,
    quotations: data.quotations,
    stageCounts: data.stageCounts,
    approvedTemplates,
    rates,
    providers: SHIPPING_PROVIDERS,
    apiIntegration: {
      baseUrl: "https://api.ccapl.cc/v1",
      apiKey: canManageApiKey ? apiCfg.apiKey : maskApiKey(apiCfg.apiKey),
      keySource: apiCfg.source,
      updatedAt: apiCfg.updatedAt,
      canViewFullKey: canManageApiKey,
      canRotateApiKey,
    },
  };
}
