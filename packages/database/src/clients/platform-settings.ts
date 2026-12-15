import { ensureDatabasesBootstrapped } from "@cc/database/bootstrap";
import { resolvePostgresDatabaseUrl } from "./env-config";
import { getRawLibSqlClient } from "./handles";

export const PLATFORM_SETTINGS_KEY = "platform_settings";

export interface PlatformSettingsRecord {
  ratingRedirectUrl: string;
  ratingClickCount: number;
  lastRatingClickAt: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
}

const DEFAULT_PLATFORM_SETTINGS: PlatformSettingsRecord = {
  ratingRedirectUrl: "",
  ratingClickCount: 0,
  lastRatingClickAt: null,
  updatedAt: null,
  updatedByName: null,
};

/**
 * Validates and normalizes an external redirect URL configured in Settings.
 * Prevents javascript:/data: schemes and self-redirect loops back onto rate.ccapl.cc.
 */
export function validateRatingRedirectUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    return { ok: true, url: "" };
  }

  if (/[\r\n\0]/.test(trimmed) || trimmed.includes(" ")) {
    return {
      ok: false,
      error: "Please enter a valid web address without spaces.",
    };
  }

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.includes(":")
    ? trimmed
    : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      ok: false,
      error:
        "Please enter a valid link starting with https:// (for example https://g.page/r/...).",
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      error: "Only standard web links (https:// or http://) are allowed.",
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || (!host.includes(".") && host !== "localhost")) {
    return {
      ok: false,
      error: "Please enter a complete website link with a domain name.",
    };
  }

  if (host === "rate.ccapl.cc" || host === "rate.ccapl.in") {
    return {
      ok: false,
      error:
        "Target link cannot point back to rate.ccapl.cc. Enter your Google Review or feedback page URL instead.",
    };
  }

  return { ok: true, url: parsed.toString() };
}

function parseStoredPlatformSettings(rawJson: unknown): PlatformSettingsRecord {
  if (!rawJson) return { ...DEFAULT_PLATFORM_SETTINGS };
  try {
    const parsed = JSON.parse(String(rawJson)) as Record<string, unknown>;
    const clickCount = Number(parsed?.ratingClickCount ?? 0);
    return {
      ratingRedirectUrl: String(parsed?.ratingRedirectUrl || "").trim(),
      ratingClickCount:
        Number.isFinite(clickCount) && clickCount >= 0 ? Math.floor(clickCount) : 0,
      lastRatingClickAt: parsed?.lastRatingClickAt
        ? String(parsed.lastRatingClickAt)
        : null,
      updatedAt: parsed?.updatedAt ? String(parsed.updatedAt) : null,
      updatedByName: parsed?.updatedByName ? String(parsed.updatedByName) : null,
    };
  } catch {
    return { ...DEFAULT_PLATFORM_SETTINGS };
  }
}

export async function getPlatformSettings(): Promise<PlatformSettingsRecord> {
  await ensureDatabasesBootstrapped();
  const auth = getRawLibSqlClient("core_auth");
  const res = await auth.execute({
    sql: `SELECT value_json, updated_at FROM setup_state WHERE key = ? LIMIT 1`,
    args: [PLATFORM_SETTINGS_KEY],
  });

  const row = res.rows[0];
  if (!row) {
    return { ...DEFAULT_PLATFORM_SETTINGS };
  }

  const parsed = parseStoredPlatformSettings(row.value_json);
  if (!parsed.updatedAt && row.updated_at) {
    parsed.updatedAt = String(row.updated_at);
  }
  return parsed;
}

export async function updatePlatformSettings(input: {
  ratingRedirectUrl?: string;
  updatedByName?: string | null;
  resetRatingClicks?: boolean;
}): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  settings?: PlatformSettingsRecord;
}> {
  await ensureDatabasesBootstrapped();
  const existing = await getPlatformSettings();

  let nextUrl = existing.ratingRedirectUrl;
  if (input.ratingRedirectUrl !== undefined) {
    const validation = validateRatingRedirectUrl(input.ratingRedirectUrl);
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        error: validation.error,
      };
    }
    nextUrl = validation.url;
  }

  const nowIso = new Date().toISOString();
  const nextSettings: PlatformSettingsRecord = {
    ratingRedirectUrl: nextUrl,
    ratingClickCount: input.resetRatingClicks ? 0 : existing.ratingClickCount,
    lastRatingClickAt: input.resetRatingClicks ? null : existing.lastRatingClickAt,
    updatedAt: nowIso,
    updatedByName:
      input.updatedByName !== undefined
        ? String(input.updatedByName || "").trim() || null
        : existing.updatedByName,
  };

  const auth = getRawLibSqlClient("core_auth");
  await auth.execute({
    sql: `INSERT INTO setup_state (key, value_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT (key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at`,
    args: [PLATFORM_SETTINGS_KEY, JSON.stringify(nextSettings), nowIso],
  });

  return {
    ok: true,
    status: 200,
    settings: nextSettings,
  };
}

export async function resolveAndTrackRatingRedirect(options?: {
  incrementCounter?: boolean;
}): Promise<{
  configured: boolean;
  targetUrl: string | null;
  settings: PlatformSettingsRecord;
}> {
  const settings = await getPlatformSettings();
  const validation = validateRatingRedirectUrl(settings.ratingRedirectUrl);

  if (!validation.ok || !validation.url) {
    return {
      configured: false,
      targetUrl: null,
      settings,
    };
  }

  if (options?.incrementCounter !== false) {
    const nowIso = new Date().toISOString();
    const auth = getRawLibSqlClient("core_auth");
    const isPg = Boolean(resolvePostgresDatabaseUrl());
    if (isPg) {
      try {
        const res = await auth.execute({
          sql: `UPDATE setup_state
                SET value_json = (
                  jsonb_set(
                    jsonb_set(
                      value_json::jsonb,
                      '{ratingClickCount}',
                      to_jsonb(COALESCE((value_json::jsonb->>'ratingClickCount')::bigint, 0) + 1),
                      true
                    ),
                    '{lastRatingClickAt}',
                    to_jsonb(?::text),
                    true
                  )
                )::text
                WHERE key = ?
                RETURNING value_json`,
          args: [nowIso, PLATFORM_SETTINGS_KEY],
        });
        const rowVal = res.rows[0]?.value_json;
        if (typeof rowVal === "string" && rowVal.trim()) {
          const parsed = JSON.parse(rowVal) as Partial<PlatformSettingsRecord>;
          return {
            configured: true,
            targetUrl: validation.url,
            settings: {
              ...settings,
              ratingRedirectUrl: validation.url,
              ratingClickCount: Number(parsed.ratingClickCount ?? settings.ratingClickCount + 1),
              lastRatingClickAt: parsed.lastRatingClickAt ?? nowIso,
            },
          };
        }
      } catch {
        // fall through to standard upsert below
      }
    }
    const updated: PlatformSettingsRecord = {
      ...settings,
      ratingRedirectUrl: validation.url,
      ratingClickCount: settings.ratingClickCount + 1,
      lastRatingClickAt: nowIso,
    };
    await auth.execute({
      sql: `INSERT INTO setup_state (key, value_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT (key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at`,
      args: [PLATFORM_SETTINGS_KEY, JSON.stringify(updated), settings.updatedAt || nowIso],
    });
    return {
      configured: true,
      targetUrl: validation.url,
      settings: updated,
    };
  }

  return {
    configured: true,
    targetUrl: validation.url,
    settings: {
      ...settings,
      ratingRedirectUrl: validation.url,
    },
  };
}

/**
 * True for first-time Intro / Greeting WhatsApp templates meant only for new contacts
 * with no prior chat messages or orders.
 */
export function isFirstContactGreetingTemplate(tpl: {
  name?: string | null;
  headerText?: string | null;
  bodyText?: string | null;
}): boolean {
  const norm = String(tpl.name || "")
    .trim()
    .toLowerCase();
  if (!norm) return false;
  if (norm === "intro_template" || norm === "hello_world") return true;

  const spaced = norm.replace(/[_-]+/g, " ");
  if (
    /\b(?:order|tracking|dispatch|quote|quotation|invoice|payment|status|update|reminder|otp|alert)\b/i.test(
      spaced
    )
  ) {
    return false;
  }

  return /\b(?:intro|introduction|greeting|greetings|welcome|first contact|new lead)\b/i.test(
    spaced
  );
}

/**
 * Checks whether a conversation already has non-note message history OR a customer
 * has existing messages or completed orders on file.
 */
export async function hasExistingChatOrCustomerHistory(params: {
  conversationId?: string | null;
  customerPhone?: string | null;
}): Promise<boolean> {
  await ensureDatabasesBootstrapped();
  const conv = getRawLibSqlClient("conversations");
  const crm = getRawLibSqlClient("crm_orders");

  const convId = String(params.conversationId || "").trim();
  if (convId) {
    const mRes = await conv.execute({
      sql: `SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = ? AND message_type != 'INTERNAL_NOTE' LIMIT 1`,
      args: [convId],
    });
    if (Number(mRes.rows[0]?.cnt ?? 0) > 0) return true;
  }

  const rawPhone = String(params.customerPhone || "").trim();
  if (rawPhone) {
    const digits = rawPhone.replace(/\D/g, "");
    const suffix = digits.length >= 10 ? digits.slice(-10) : digits;
    const phoneVariants = Array.from(
      new Set([rawPhone, digits ? `+${digits}` : "", digits].filter(Boolean))
    );
    if (phoneVariants.length > 0) {
      const phPlaceholders = phoneVariants.map(() => "?").join(",");
      const [custOrderRes, priorChatMsgRes] = await Promise.all([
        crm.execute({
          sql: `SELECT total_orders_count FROM customers WHERE phone IN (${phPlaceholders}) LIMIT 1`,
          args: phoneVariants,
        }),
        conv.execute({
          sql: `SELECT COUNT(*) AS cnt
                FROM messages m
                INNER JOIN conversations c ON c.id = m.conversation_id
                WHERE (c.customer_phone IN (${phPlaceholders})${
                  suffix.length === 10 ? ` OR c.customer_phone LIKE ?` : ""
                })
                  AND m.message_type != 'INTERNAL_NOTE'
                LIMIT 1`,
          args:
            suffix.length === 10
              ? [...phoneVariants, `%${suffix}`]
              : phoneVariants,
        }),
      ]);
      if (Number(custOrderRes.rows[0]?.total_orders_count ?? 0) > 0) return true;
      if (Number(priorChatMsgRes.rows[0]?.cnt ?? 0) > 0) return true;
    }
  }

  return false;
}
