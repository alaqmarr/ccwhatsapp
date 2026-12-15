import crypto from "node:crypto";
import {
  cleanDisplayProductName,
  ensureDatabasesBootstrapped,
  generateSixCharShortCode,
  getRawLibSqlClient,
  normalizePublicEcosystemUrl,
} from "@cc/database";
import {
  invalidateWhatsAppCacheTags,
  rememberWhatsAppCache,
} from "./redis-cache";

export interface CustomAdminLinkItem {
  id: string;
  code: string;
  title: string;
  targetUrl: string;
  linkType: "PRODUCT" | "CATALOG" | "QUOTE_PAYMENT" | "CUSTOM_ADMIN";
  productSlug: string | null;
  utmCampaign: string | null;
  createdByName: string;
  clicksCount: number;
  lastClickedAt: string | null;
  createdAt: string;
}

function mapLinkRow(r: Record<string, unknown>): CustomAdminLinkItem {
  const productSlug = r.product_slug ? String(r.product_slug) : null;
  const brandHint = productSlug?.startsWith("ce53:")
    ? "CLASSIC_EDGE_53"
    : productSlug?.startsWith("cc:")
    ? "CLASSIC_CONCEPTS"
    : undefined;
  return {
    id: String(r.id),
    code: String(r.code),
    title: String(r.title),
    targetUrl: normalizePublicEcosystemUrl(
      String(r.target_url || ""),
      brandHint
    ),
    linkType: String(
      r.link_type || "PRODUCT"
    ) as CustomAdminLinkItem["linkType"],
    productSlug,
    utmCampaign: r.utm_campaign ? String(r.utm_campaign) : null,
    createdByName: String(r.created_by_name || "Admin"),
    clicksCount: Number(r.clicks_count ?? 0),
    lastClickedAt: r.last_clicked_at ? String(r.last_clicked_at) : null,
    createdAt: String(r.created_at),
  };
}

export async function listCustomAdminLinks(): Promise<CustomAdminLinkItem[]> {
  return rememberWhatsAppCache(
    "custom-links:all",
    ["custom-links"],
    30,
    async () => {
      await ensureDatabasesBootstrapped();
      const conv = getRawLibSqlClient("conversations");
      const res = await conv.execute(
        `SELECT id, code, title, target_url, link_type, product_slug, utm_campaign, created_by_name, clicks_count, last_clicked_at, created_at
         FROM custom_links
         ORDER BY clicks_count DESC, created_at DESC`
      );
      return res.rows.map((r) => mapLinkRow(r as Record<string, unknown>));
    },
    { skipClone: true }
  );
}

export async function createCustomAdminLink(params: {
  code?: string;
  title: string;
  targetUrl: string;
  linkType?: CustomAdminLinkItem["linkType"];
  productSlug?: string;
  utmCampaign?: string;
  createdByName: string;
}): Promise<{ ok: boolean; link?: CustomAdminLinkItem; error?: string }> {
  await ensureDatabasesBootstrapped();
  const conv = getRawLibSqlClient("conversations");

  const trimmedUrl = params.targetUrl.trim();
  const isSafeRelative = trimmedUrl.startsWith("/") && !trimmedUrl.startsWith("//");
  let isSafeHttp = false;
  if (!isSafeRelative) {
    try {
      const parsed = new URL(trimmedUrl);
      isSafeHttp = parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      isSafeHttp = false;
    }
  }
  if (!isSafeRelative && !isSafeHttp) {
    return {
      ok: false,
      error: "Target URL must start with https://, http://, or /.",
    };
  }

  const rawRequested = (params.code || "").trim().replace(/^\/+/, "");
  let finalCode = "";

  if (rawRequested) {
    // Allow numbers, mixed-case letters, and URL-safe special characters (- _ @ + $ = ! ~ .)
    const sanitized = rawRequested
      .replace(/[\s/?#"'<>\\`^*]/g, "")
      .slice(0, 6);
    if (!sanitized) {
      return {
        ok: false,
        error: "Short ID must use URL-safe characters (up to 6 characters).",
      };
    }
    const existing = await conv.execute({
      sql: `SELECT id FROM custom_links WHERE LOWER(code) = LOWER(?) LIMIT 1`,
      args: [sanitized],
    });
    if (existing.rows.length > 0) {
      return {
        ok: false,
        error: `Short ID "${sanitized}" is already in use. Leave blank for an instant 6-character ID or pick another.`,
      };
    }
    finalCode = sanitized;
  } else {
    // Generate a unique 6-character URL-safe short ID (A-Z, a-z, 0-9, -, @, +, $, =)
    for (let attempt = 0; attempt < 25; attempt++) {
      const candidate = generateSixCharShortCode();
      const existing = await conv.execute({
        sql: `SELECT id FROM custom_links WHERE LOWER(code) = LOWER(?) LIMIT 1`,
        args: [candidate],
      });
      if (existing.rows.length === 0) {
        finalCode = candidate;
        break;
      }
    }
    if (!finalCode) {
      finalCode = generateSixCharShortCode(`${Date.now()}-${Math.random()}`);
    }
  }

  const id = `lnk_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  await conv.execute({
    sql: `INSERT INTO custom_links (
      id, code, title, target_url, link_type, product_slug, utm_campaign, created_by_name, clicks_count, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    args: [
      id,
      finalCode,
      cleanDisplayProductName(params.title.trim()),
      params.targetUrl.trim(),
      params.linkType || "CUSTOM_ADMIN",
      params.productSlug || null,
      params.utmCampaign || null,
      params.createdByName,
      now,
    ],
  });

  const created = await conv.execute({
    sql: `SELECT id, code, title, target_url, link_type, product_slug, utm_campaign, created_by_name, clicks_count, last_clicked_at, created_at
          FROM custom_links WHERE id = ? LIMIT 1`,
    args: [id],
  });

  await invalidateWhatsAppCacheTags(["custom-links"]);

  return {
    ok: true,
    link: created.rows[0]
      ? mapLinkRow(created.rows[0] as Record<string, unknown>)
      : undefined,
  };
}

interface CachedShortLinkEntry {
  item: CustomAdminLinkItem;
  rawTarget: string;
}

const SHORTLINK_MISS_ERR = "SHORTLINK_NOT_FOUND";

async function lookupCustomLinkInDb(
  decoded: string
): Promise<CachedShortLinkEntry | null> {
  await ensureDatabasesBootstrapped();
  const conv = getRawLibSqlClient("conversations");
  const selectCols = `id, code, title, target_url, link_type, product_slug, utm_campaign, created_by_name, clicks_count, last_clicked_at, created_at`;

  // 1. Exact code lookup (uses unique code index)
  let res = await conv.execute({
    sql: `SELECT ${selectCols} FROM custom_links WHERE code = ? LIMIT 1`,
    args: [decoded],
  });

  // 2. Case-insensitive code lookup (uses LOWER(code) index)
  if (!res.rows[0]) {
    res = await conv.execute({
      sql: `SELECT ${selectCols} FROM custom_links WHERE LOWER(code) = LOWER(?) LIMIT 1`,
      args: [decoded],
    });
  }

  // 3. Indexed product_slug lookup (uses LOWER(product_slug) index)
  if (!res.rows[0]) {
    res = await conv.execute({
      sql: `SELECT ${selectCols} FROM custom_links
            WHERE LOWER(product_slug) IN (LOWER(?), LOWER(?), LOWER(?))
            LIMIT 1`,
      args: [decoded, `cc:product:${decoded}`, `ce53:machine:${decoded}`],
    });
  }

  // 4. Fallback URL substring scan only when indexed lookups do not match
  if (!res.rows[0]) {
    res = await conv.execute({
      sql: `SELECT ${selectCols} FROM custom_links
            WHERE LOWER(target_url) LIKE LOWER(?)
            LIMIT 1`,
      args: [`%/${decoded}%`],
    });
  }

  if (!res.rows[0]) return null;
  const rawRow = res.rows[0] as Record<string, unknown>;
  return {
    item: mapLinkRow(rawRow),
    rawTarget: String(rawRow.target_url || ""),
  };
}

export async function resolveAndTrackCustomLink(
  code: string
): Promise<CustomAdminLinkItem | null> {
  let decoded = String(code || "").trim();
  try {
    decoded = decodeURIComponent(decoded).trim();
  } catch {
    // Keep raw
  }
  if (!decoded) return null;

  const dbScope = String(process.env.DATABASE_DATA_DIR || "default").slice(-32);
  const cacheKey = `shortlink:resolve:${dbScope}:${decoded.toLowerCase()}`;

  // Cache only non-null link matches so newly inserted links resolve immediately
  let cached: CachedShortLinkEntry | null = null;
  try {
    cached = await rememberWhatsAppCache<CachedShortLinkEntry>(
      cacheKey,
      ["custom-links"],
      60,
      async () => {
        const found = await lookupCustomLinkInDb(decoded);
        if (!found) throw new Error(SHORTLINK_MISS_ERR);
        return found;
      },
      { skipClone: true }
    );
  } catch {
    return null;
  }

  await ensureDatabasesBootstrapped();
  const conv = getRawLibSqlClient("conversations");
  const nextTarget = cached.item.targetUrl || cached.rawTarget;
  const nowIso = new Date().toISOString();

  let updRes = await conv.execute({
    sql: `UPDATE custom_links
          SET clicks_count = clicks_count + 1,
              last_clicked_at = ?,
              target_url = CASE WHEN target_url != ? THEN ? ELSE target_url END
          WHERE id = ?
          RETURNING clicks_count`,
    args: [nowIso, nextTarget, nextTarget, cached.item.id],
  });

  // If cached row disappeared (e.g. deleted or sandbox reset), invalidate and reload once
  if (updRes.rows.length === 0) {
    await invalidateWhatsAppCacheTags(["custom-links"]);
    const fresh = await lookupCustomLinkInDb(decoded);
    if (!fresh) return null;
    cached = fresh;
    const freshTarget = fresh.item.targetUrl || fresh.rawTarget;
    updRes = await conv.execute({
      sql: `UPDATE custom_links
            SET clicks_count = clicks_count + 1,
                last_clicked_at = ?,
                target_url = CASE WHEN target_url != ? THEN ? ELSE target_url END
            WHERE id = ?
            RETURNING clicks_count`,
      args: [nowIso, freshTarget, freshTarget, fresh.item.id],
    });
  }

  const nextClicks = Number(
    updRes.rows[0]?.clicks_count ?? cached.item.clicksCount + 1
  );
  return { ...cached.item, clicksCount: nextClicks };
}

export {
  WHATSAPP_REDIS_MAX_BYTES,
  WHATSAPP_CACHE_TAGS,
  type WhatsAppCacheTag,
  type WhatsAppCacheHitTier,
  type RememberWhatsAppCacheOptions,
  rememberWhatsAppCache,
  rememberWhatsAppCacheWithMeta,
  invalidateWhatsAppCacheTags,
  getWhatsAppCacheSummary,
} from "./redis-cache";
