import { getRawLibSqlClient } from "@cc/database/clients/handles";
import {
  formatUtcToIstServer,
  type AiLogsQuerySummary,
  type AiTraceLogEntry,
} from "./types-and-format";

const INSERT_SQL = `
  INSERT INTO ai_trace_logs (
    id, timestamp_utc, website, outcome_source, response_cache_status,
    catalog_cache_status, product_lookup_triggered, input_tokens, output_tokens,
    thinking_tokens, cache_read_tokens, cache_creation_tokens, error_text, payload_json
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (id) DO NOTHING
`;

function entryToParams(entry: AiTraceLogEntry): (string | number | null)[] {
  return [
    entry.id,
    entry.timestampUtc,
    entry.website,
    entry.outcomeSource,
    entry.responseCacheStatus,
    entry.catalogCacheStatus,
    entry.productLookupTriggered ? 1 : 0,
    Number(entry.tokenUsage?.inputTokens ?? 0) || 0,
    Number(entry.tokenUsage?.outputTokens ?? 0) || 0,
    Number(entry.tokenUsage?.thinkingTokens ?? 0) || 0,
    Number(entry.tokenUsage?.cacheReadInputTokens ?? 0) || 0,
    Number(entry.tokenUsage?.cacheCreationInputTokens ?? 0) || 0,
    entry.error ? String(entry.error) : null,
    JSON.stringify(entry),
  ];
}

export async function insertAiTraceEntryPg(entry: AiTraceLogEntry): Promise<boolean> {
  const bill = getRawLibSqlClient("billing_ops");
  const res = await bill.execute({
    sql: INSERT_SQL,
    args: entryToParams(entry),
  });
  return Number(res.rowsAffected ?? 0) > 0;
}

export async function batchInsertAiTraceEntriesPg(entries: AiTraceLogEntry[]): Promise<number> {
  if (entries.length === 0) return 0;
  const bill = getRawLibSqlClient("billing_ops");
  let inserted = 0;
  for (const e of entries) {
    const res = await bill.execute({
      sql: INSERT_SQL,
      args: entryToParams(e),
    });
    inserted += Number(res.rowsAffected ?? 0);
  }
  return inserted;
}

export async function hasAnyAiTraceRowsPg(): Promise<boolean> {
  const bill = getRawLibSqlClient("billing_ops");
  const res = await bill.execute(`SELECT 1 AS ok FROM ai_trace_logs LIMIT 1`);
  return res.rows.length > 0;
}

export async function getSyncStateOffsetPg(filePath: string): Promise<{
  lastByteOffset: number;
  lastSizeBytes: number;
} | null> {
  const bill = getRawLibSqlClient("billing_ops");
  const res = await bill.execute({
    sql: `SELECT last_byte_offset, last_size_bytes FROM ai_log_sync_state WHERE file_path = ? LIMIT 1`,
    args: [filePath],
  });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    lastByteOffset: Number(row.last_byte_offset ?? 0),
    lastSizeBytes: Number(row.last_size_bytes ?? 0),
  };
}

export async function upsertSyncStateOffsetPg(
  filePath: string,
  lastByteOffset: number,
  lastSizeBytes: number
): Promise<void> {
  const bill = getRawLibSqlClient("billing_ops");
  await bill.execute({
    sql: `INSERT INTO ai_log_sync_state (file_path, last_byte_offset, last_size_bytes, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(file_path) DO UPDATE SET
            last_byte_offset = excluded.last_byte_offset,
            last_size_bytes = excluded.last_size_bytes,
            updated_at = excluded.updated_at`,
    args: [filePath, lastByteOffset, lastSizeBytes, new Date().toISOString()],
  });
}

export async function clearAiTracePg(): Promise<void> {
  const bill = getRawLibSqlClient("billing_ops");
  await bill.execute(`DELETE FROM ai_trace_logs`);
  await bill.execute(`DELETE FROM ai_log_sync_state`);
}

export async function queryAiTraceSummaryAndEntriesPg(filters?: {
  website?: string;
  outcome?: string;
  cache?: string;
  search?: string;
  sinceUtc?: string;
  limit?: number;
}): Promise<Omit<AiLogsQuerySummary, "filePath" | "fileSizeBytes" | "totalLines" | "rawTail">> {
  const bill = getRawLibSqlClient("billing_ops");

  const where: string[] = [];
  const args: (string | number | null)[] = [];
  const q = (filters?.search || "").trim().toLowerCase();
  const webFilter = (filters?.website || "ALL").toUpperCase();
  const outFilter = (filters?.outcome || "ALL").toUpperCase();
  const cacheFilter = (filters?.cache || "ALL").toUpperCase();
  const sinceUtc = filters?.sinceUtc || "";
  const limit = Math.min(Math.max(filters?.limit ?? 150, 1), 5000);

  if (sinceUtc) {
    where.push("timestamp_utc >= ?");
    args.push(sinceUtc);
  }
  if (webFilter !== "ALL") {
    where.push("website = ?");
    args.push(webFilter);
  }
  if (outFilter !== "ALL") {
    where.push("outcome_source = ?");
    args.push(outFilter);
  }
  if (cacheFilter === "HIT") {
    where.push("(response_cache_status = 'HIT' OR catalog_cache_status = 'HIT')");
  } else if (cacheFilter === "MISS") {
    where.push("(response_cache_status = 'MISS' OR catalog_cache_status = 'MISS')");
  }
  if (q) {
    where.push("LOWER(payload_json) LIKE ?");
    args.push(`%${q}%`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

  const [aggRes, webRes, filtAggRes, entryRes] = await Promise.all([
    bill.execute(
      `SELECT
         COUNT(*) AS totalEntries,
         COALESCE(SUM(CASE WHEN outcome_source = 'LIVE_AI' THEN 1 ELSE 0 END), 0) AS liveAiCount,
         COALESCE(SUM(CASE WHEN outcome_source = 'RESPONSE_CACHE' OR response_cache_status = 'HIT' OR catalog_cache_status = 'HIT' THEN 1 ELSE 0 END), 0) AS cacheHitCount,
         COALESCE(SUM(CASE WHEN outcome_source = 'LOCAL_FALLBACK' THEN 1 ELSE 0 END), 0) AS localFallbackCount,
         COALESCE(SUM(CASE WHEN product_lookup_triggered = 1 THEN 1 ELSE 0 END), 0) AS productLookupCount,
         COALESCE(SUM(CASE WHEN outcome_source = 'ERROR' OR (error_text IS NOT NULL AND error_text != '') THEN 1 ELSE 0 END), 0) AS errorCount,
         COALESCE(SUM(input_tokens), 0) AS totalInputTokens,
         COALESCE(SUM(output_tokens), 0) AS totalOutputTokens,
         COALESCE(SUM(thinking_tokens), 0) AS totalThinkingTokens,
         COALESCE(SUM(cache_read_tokens), 0) AS totalCacheReadInputTokens,
         COALESCE(SUM(cache_creation_tokens), 0) AS totalCacheCreationInputTokens
       FROM ai_trace_logs`
    ),
    bill.execute(
      `SELECT
         website,
         COUNT(*) AS cnt,
         COALESCE(SUM(input_tokens), 0) AS inTok,
         COALESCE(SUM(output_tokens), 0) AS outTok
       FROM ai_trace_logs
       GROUP BY website`
    ),
    bill.execute({
      sql: `SELECT
              COALESCE(SUM(input_tokens), 0) AS filteredInputTokens,
              COALESCE(SUM(output_tokens), 0) AS filteredOutputTokens
            FROM ai_trace_logs
            ${whereSql}`,
      args,
    }),
    bill.execute({
      sql: `SELECT payload_json
            FROM ai_trace_logs
            ${whereSql}
            ORDER BY timestamp_utc DESC
            LIMIT ?`,
      args: [...args, limit],
    }),
  ]);

  const agg = (aggRes.rows[0] || {}) as Record<string, unknown>;
  const filtAgg = (filtAggRes.rows[0] || {}) as Record<string, unknown>;

  const byWebsite = {
    WHATSAPP_HUB: 0,
    CLASSIC_CONCEPTS: 0,
    CLASSIC_EDGE_53: 0,
  };
  const tokensByWebsite = {
    WHATSAPP_HUB: { inputTokens: 0, outputTokens: 0 },
    CLASSIC_CONCEPTS: { inputTokens: 0, outputTokens: 0 },
    CLASSIC_EDGE_53: { inputTokens: 0, outputTokens: 0 },
  };
  for (const r of webRes.rows as Array<Record<string, unknown>>) {
    const web = String(r.website || "");
    if (web in byWebsite) {
      const k = web as keyof typeof byWebsite;
      byWebsite[k] = Number(r.cnt ?? 0);
      tokensByWebsite[k] = {
        inputTokens: Number(r.inTok ?? r.intok ?? 0),
        outputTokens: Number(r.outTok ?? r.outtok ?? 0),
      };
    }
  }

  const entries: AiTraceLogEntry[] = [];
  for (const row of entryRes.rows as Array<Record<string, unknown>>) {
    try {
      const parsed = JSON.parse(String(row.payload_json || "{}")) as AiTraceLogEntry;
      if (parsed && parsed.id) {
        parsed.timestampIst = formatUtcToIstServer(parsed.timestampUtc);
        entries.push(parsed);
      }
    } catch {
      // Skip malformed JSON
    }
  }

  const totalInputTokens = Number(agg.totalInputTokens ?? agg.totalinputtokens ?? 0);
  const totalOutputTokens = Number(agg.totalOutputTokens ?? agg.totaloutputtokens ?? 0);
  const filteredInputTokens = Number(
    filtAgg.filteredInputTokens ?? filtAgg.filteredinputtokens ?? 0
  );
  const filteredOutputTokens = Number(
    filtAgg.filteredOutputTokens ?? filtAgg.filteredoutputtokens ?? 0
  );

  return {
    totalEntries: Number(agg.totalEntries ?? agg.totalentries ?? 0),
    liveAiCount: Number(agg.liveAiCount ?? agg.liveaicount ?? 0),
    cacheHitCount: Number(agg.cacheHitCount ?? agg.cachehitcount ?? 0),
    localFallbackCount: Number(agg.localFallbackCount ?? agg.localfallbackcount ?? 0),
    productLookupCount: Number(agg.productLookupCount ?? agg.productlookupcount ?? 0),
    errorCount: Number(agg.errorCount ?? agg.errorcount ?? 0),
    totalInputTokens,
    totalOutputTokens,
    totalThinkingTokens: Number(agg.totalThinkingTokens ?? agg.totalthinkingtokens ?? 0),
    totalCacheReadInputTokens: Number(
      agg.totalCacheReadInputTokens ?? agg.totalcachereadinputtokens ?? 0
    ),
    totalCacheCreationInputTokens: Number(
      agg.totalCacheCreationInputTokens ?? agg.totalcachecreationinputtokens ?? 0
    ),
    totalCombinedTokens: totalInputTokens + totalOutputTokens,
    filteredInputTokens,
    filteredOutputTokens,
    filteredCombinedTokens: filteredInputTokens + filteredOutputTokens,
    byWebsite,
    tokensByWebsite,
    entries,
  };
}
