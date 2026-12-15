import crypto from "node:crypto";
import { getRawLibSqlClient } from "./handles";

export interface SavedAiTranslationRecord {
  cacheKey: string;
  direction: "INBOUND_TO_EN" | "OUTBOUND_NATIVE";
  sourceLanguage: string;
  sourceLanguageCode: string;
  targetLanguage: string;
  targetLanguageCode: string;
  script: string;
  sourceText: string;
  translatedText: string;
  hitCount: number;
  createdAt: string;
  lastUsedAt: string;
}

const CREATE_AI_TRANSLATION_CACHE_SQL = `
  CREATE TABLE IF NOT EXISTS ai_translation_cache (
    cache_key TEXT PRIMARY KEY,
    direction TEXT NOT NULL,
    source_language TEXT NOT NULL,
    source_language_code TEXT NOT NULL,
    target_language TEXT NOT NULL,
    target_language_code TEXT NOT NULL,
    script TEXT NOT NULL DEFAULT 'NATIVE',
    source_text TEXT NOT NULL,
    translated_text TEXT NOT NULL,
    hit_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL
  )
`;

function isMissingTableError(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || "").toLowerCase();
  return (
    (msg.includes("no such table") ||
      msg.includes("does not exist") ||
      msg.includes("42p01")) &&
    msg.includes("ai_translation_cache")
  );
}

async function ensureTranslationCacheTable(): Promise<void> {
  const conv = getRawLibSqlClient("conversations");
  await conv.execute(CREATE_AI_TRANSLATION_CACHE_SQL);
}

export function buildAiTranslationCacheKey(params: {
  direction: "INBOUND_TO_EN" | "OUTBOUND_NATIVE";
  targetLanguageCode: string;
  script?: string;
  text: string;
}): string {
  const normalizedText = String(params.text || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  const target = String(params.targetLanguageCode || "en")
    .trim()
    .toLowerCase();
  const script = String(params.script || "NATIVE")
    .trim()
    .toUpperCase();
  return crypto
    .createHash("sha256")
    .update(`${params.direction}|${target}|${script}|${normalizedText}`)
    .digest("hex");
}

export async function getSavedAiTranslation(
  cacheKey: string
): Promise<SavedAiTranslationRecord | null> {
  const conv = getRawLibSqlClient("conversations");
  let res;
  try {
    res = await conv.execute({
      sql: `SELECT cache_key, direction, source_language, source_language_code,
                   target_language, target_language_code, script, source_text,
                   translated_text, hit_count, created_at, last_used_at
            FROM ai_translation_cache
            WHERE cache_key = ?
            LIMIT 1`,
      args: [cacheKey],
    });
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    await ensureTranslationCacheTable();
    return null;
  }

  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row || !row.translated_text) return null;

  const nowIso = new Date().toISOString();
  void conv
    .execute({
      sql: `UPDATE ai_translation_cache
            SET hit_count = hit_count + 1, last_used_at = ?
            WHERE cache_key = ?`,
      args: [nowIso, cacheKey],
    })
    .catch(() => {});

  return {
    cacheKey: String(row.cache_key),
    direction:
      String(row.direction) === "OUTBOUND_NATIVE"
        ? "OUTBOUND_NATIVE"
        : "INBOUND_TO_EN",
    sourceLanguage: String(row.source_language || ""),
    sourceLanguageCode: String(row.source_language_code || ""),
    targetLanguage: String(row.target_language || ""),
    targetLanguageCode: String(row.target_language_code || ""),
    script: String(row.script || "NATIVE"),
    sourceText: String(row.source_text || ""),
    translatedText: String(row.translated_text || ""),
    hitCount: Number(row.hit_count ?? 0),
    createdAt: String(row.created_at || nowIso),
    lastUsedAt: nowIso,
  };
}

export async function saveAiTranslation(input: {
  cacheKey: string;
  direction: "INBOUND_TO_EN" | "OUTBOUND_NATIVE";
  sourceLanguage: string;
  sourceLanguageCode: string;
  targetLanguage: string;
  targetLanguageCode: string;
  script?: string;
  sourceText: string;
  translatedText: string;
}): Promise<void> {
  const cleanSource = String(input.sourceText || "").trim();
  const cleanTranslated = String(input.translatedText || "").trim();
  if (!cleanSource || !cleanTranslated || !input.cacheKey) return;

  const conv = getRawLibSqlClient("conversations");
  const nowIso = new Date().toISOString();
  const args = [
    input.cacheKey,
    input.direction,
    input.sourceLanguage,
    input.sourceLanguageCode,
    input.targetLanguage,
    input.targetLanguageCode,
    String(input.script || "NATIVE").toUpperCase(),
    cleanSource,
    cleanTranslated,
    nowIso,
    nowIso,
  ];
  const sql = `INSERT INTO ai_translation_cache (
      cache_key, direction, source_language, source_language_code,
      target_language, target_language_code, script, source_text,
      translated_text, hit_count, created_at, last_used_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET
      source_language = excluded.source_language,
      source_language_code = excluded.source_language_code,
      target_language = excluded.target_language,
      target_language_code = excluded.target_language_code,
      script = excluded.script,
      translated_text = excluded.translated_text,
      last_used_at = excluded.last_used_at`;

  try {
    await conv.execute({ sql, args });
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    await ensureTranslationCacheTable();
    await conv.execute({ sql, args });
  }
}

export async function clearAiTranslationCacheTableForTests(): Promise<void> {
  const conv = getRawLibSqlClient("conversations");
  try {
    await conv.execute(`DELETE FROM ai_translation_cache`);
  } catch (err) {
    if (isMissingTableError(err)) {
      await ensureTranslationCacheTable();
      return;
    }
    throw err;
  }
}
