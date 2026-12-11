import type { UserRole } from "@cc/rbac";
import {
  ensureDatabasesBootstrapped,
  getOrCreateExternalOrdersApiConfig,
  getRawLibSqlClient,
  getVerifiedLiveBrandAndTeamInfo,
  listOrdersAndQuotations,
  SHIPPING_PROVIDERS,
} from "@cc/database";
import { mapApprovedTemplateRow } from "@/lib/inbox-server/template-mapper";
import { rememberWhatsAppCache } from "@cc/storage";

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

  const [data, tplRes, priceRes, apiCfg, brandInfo] = await Promise.all([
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
    rememberWhatsAppCache(
      "orders:brand-team:v1",
      ["company-docs"],
      60,
      () =>
        Promise.race([
          getVerifiedLiveBrandAndTeamInfo().catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
        ]),
      { skipClone: true }
    ),
  ]);

  const salespersonPhones: Record<string, string> = {};
  const sharedOffice = new Set(["7337220568", "7901650662", "7901650663"]);
  for (const m of brandInfo?.teamMembers || []) {
    const cleanPhone = String(m.phone || "").trim();
    const last10 = cleanPhone.replace(/\D/g, "").slice(-10);
    if (!cleanPhone || last10.length < 10 || sharedOffice.has(last10)) continue;
    const fullLower = m.name.trim().toLowerCase();
    const firstLower = fullLower.split(/\s+/)[0] || "";
    if (fullLower) salespersonPhones[fullLower] = cleanPhone;
    if (firstLower && !salespersonPhones[firstLower]) {
      salespersonPhones[firstLower] = cleanPhone;
    }
  }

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
    salespersonPhones,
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
