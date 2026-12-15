import { Pool, types, type PoolClient } from "pg";
import type {
  Client,
  InArgs,
  InStatement,
  Replicated,
  ResultSet,
  Row,
  Transaction,
  TransactionMode,
} from "@libsql/client";
import type { DatabaseDomain } from "./clients/env-config";

// Match SQLite numeric types cleanly so COUNT(*), SUM(...), and NUMERIC return JS numbers
let pgParsersConfigured = false;
function configurePgTypeParsers(): void {
  if (pgParsersConfigured) return;
  pgParsersConfigured = true;
  types.setTypeParser(20, (val: string) => Number(val));
  types.setTypeParser(1700, (val: string) => Number(val));
}

export const POSTGRES_SCHEMA_DOMAINS: readonly DatabaseDomain[] = [
  "core_auth",
  "conversations",
  "contacts",
  "crm_orders",
  "marketing",
  "billing_ops",
  "queue_jobs",
];

function normalizeSqlParam(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "bigint") {
    return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  }
  if (typeof v === "number" || typeof v === "string") {
    return v;
  }
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) {
    return Buffer.from(v);
  }
  return String(v);
}

/**
 * Splits a multi-statement SQL string into individual non-empty statements while
 * respecting single-quoted strings, double-quoted identifiers, and comments.
 */
export function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "-" && next === "-") {
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i++;
        continue;
      }
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && next === "'") {
        i++;
      } else {
        inSingle = !inSingle;
      }
      continue;
    }
    if (ch === '"' && !inSingle) {
      if (inDouble && next === '"') {
        i++;
      } else {
        inDouble = !inDouble;
      }
      continue;
    }
    if (!inSingle && !inDouble && ch === ";") {
      const piece = sql.slice(start, i).trim();
      if (piece) out.push(piece);
      start = i + 1;
    }
  }

  const tail = sql.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function readBalancedParenArgs(
  sql: string,
  openParenIdx: number
): { args: string[]; endIdx: number } | null {
  if (sql[openParenIdx] !== "(") return null;
  const args: string[] = [];
  let depth = 1;
  let argStart = openParenIdx + 1;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openParenIdx + 1; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "-" && next === "-") {
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i++;
        continue;
      }
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && next === "'") {
        i++;
      } else {
        inSingle = !inSingle;
      }
      continue;
    }
    if (ch === '"' && !inSingle) {
      if (inDouble && next === '"') {
        i++;
      } else {
        inDouble = !inDouble;
      }
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        depth--;
        if (depth === 0) {
          args.push(sql.slice(argStart, i).trim());
          return { args, endIdx: i };
        }
      } else if (ch === "," && depth === 1) {
        args.push(sql.slice(argStart, i).trim());
        argStart = i + 1;
      }
    }
  }
  return null;
}

function isIdentChar(ch: string | undefined): boolean {
  return Boolean(ch && /[a-zA-Z0-9_$]/.test(ch));
}

function mapSqliteStrftimeFormatToPg(fmtLiteral: string): string {
  const unquoted = fmtLiteral.trim().replace(/^'(.*)'$/, "$1");
  return unquoted
    .replace(/%Y/g, "YYYY")
    .replace(/%m/g, "MM")
    .replace(/%d/g, "DD")
    .replace(/%H/g, "HH24")
    .replace(/%M/g, "MI")
    .replace(/%S/g, "SS");
}

function findKeywordOutsideStrings(sql: string, keyword: string): number {
  const target = keyword.toUpperCase();
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "-" && next === "-") {
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i++;
        continue;
      }
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && next === "'") i++;
      else inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      if (inDouble && next === '"') i++;
      else inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && !isIdentChar(sql[i - 1])) {
      if (
        sql.slice(i, i + target.length).toUpperCase() === target &&
        !isIdentChar(sql[i + target.length])
      ) {
        return i;
      }
    }
  }
  return -1;
}

function transformSqlTextPass(
  rawSql: string,
  state: {
    insertIgnore: boolean;
    insertReplaceCols: string[] | null;
    paramCounter: number;
    namedArgs: Record<string, unknown> | null;
    positionalArgs: unknown[];
    orderedParams: unknown[];
    hasTypeDependentNullCast: boolean;
  }
): string {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < rawSql.length; i++) {
    const ch = rawSql[i];
    const next = rawSql[i + 1];

    if (inLineComment) {
      out += ch;
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      out += ch;
      if (ch === "*" && next === "/") {
        out += "/";
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "-" && next === "-") {
        inLineComment = true;
        out += "--";
        i++;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        out += "/*";
        i++;
        continue;
      }
    }
    if (ch === "'" && !inDouble) {
      out += ch;
      if (inSingle && next === "'") {
        out += next;
        i++;
      } else {
        inSingle = !inSingle;
      }
      continue;
    }
    if (ch === '"' && !inSingle) {
      out += ch;
      if (inDouble && next === '"') {
        out += next;
        i++;
      } else {
        inDouble = !inDouble;
      }
      continue;
    }

    if (inSingle || inDouble) {
      out += ch;
      continue;
    }

    // Outside quotes & comments
    if (ch === "?") {
      const idx = state.paramCounter++;
      const val =
        idx < state.positionalArgs.length ? state.positionalArgs[idx] : null;
      const norm = normalizeSqlParam(val);
      state.orderedParams.push(norm);
      const paramRef = `$${state.orderedParams.length}`;

      // Help PostgreSQL infer parameter type when used in `? IS NULL` / `? IS NOT NULL`
      const afterWs = rawSql.slice(i + 1).trimStart();
      if (/^IS\s+(?:NOT\s+)?NULL\b/i.test(afterWs)) {
        state.hasTypeDependentNullCast = true;
        const castType = typeof norm === "number" ? "double precision" : "text";
        out += `CAST(${paramRef} AS ${castType})`;
      } else {
        out += paramRef;
      }
      continue;
    }

    if (
      state.namedArgs &&
      (ch === ":" || ch === "@" || ch === "$") &&
      /[a-zA-Z_]/.test(next || "") &&
      rawSql[i - 1] !== ":"
    ) {
      let j = i + 1;
      while (j < rawSql.length && /[a-zA-Z0-9_]/.test(rawSql[j])) j++;
      const key = rawSql.slice(i + 1, j);
      const val =
        key in state.namedArgs
          ? state.namedArgs[key]
          : `${ch}${key}` in state.namedArgs
          ? state.namedArgs[`${ch}${key}`]
          : undefined;
      if (val !== undefined || key in state.namedArgs) {
        state.orderedParams.push(normalizeSqlParam(val));
        out += `$${state.orderedParams.length}`;
        i = j - 1;
        continue;
      }
    }

    // Identifier / SQL keyword boundary checks
    if (/[a-zA-Z]/.test(ch) && !isIdentChar(rawSql[i - 1])) {
      let j = i;
      while (j < rawSql.length && /[a-zA-Z0-9_]/.test(rawSql[j])) j++;
      const word = rawSql.slice(i, j);
      const upper = word.toUpperCase();

      // Skip whitespace lookahead
      let wsEnd = j;
      while (wsEnd < rawSql.length && /\s/.test(rawSql[wsEnd])) wsEnd++;

      // 1. INSERT OR IGNORE INTO / INSERT OR REPLACE INTO
      if (upper === "INSERT") {
        const ignoreMatch = /^INSERT\s+OR\s+IGNORE\s+INTO\b/i.exec(rawSql.slice(i));
        if (ignoreMatch) {
          state.insertIgnore = true;
          out += "INSERT INTO";
          i = i + ignoreMatch[0].length - 1;
          continue;
        }
        const replaceMatch = /^INSERT\s+OR\s+REPLACE\s+INTO\s+(?:"([^"]+)"|([a-zA-Z0-9_]+))\s*\(/i.exec(
          rawSql.slice(i)
        );
        if (replaceMatch) {
          const tableName = replaceMatch[1] || replaceMatch[2];
          const openIdx = i + replaceMatch[0].length - 1;
          const colListParsed = readBalancedParenArgs(rawSql, openIdx);
          if (colListParsed && colListParsed.args.length > 0) {
            state.insertReplaceCols = colListParsed.args.map((c) =>
              c.trim().replace(/^"(.*)"$/, "$1")
            );
            out += `INSERT INTO ${tableName} (${colListParsed.args.join(", ")})`;
            i = colListParsed.endIdx;
            continue;
          }
        }
      }

      // 2. COLLATE NOCASE -> remove
      if (upper === "COLLATE") {
        const nocaseMatch = /^COLLATE\s+NOCASE\b/i.exec(rawSql.slice(i));
        if (nocaseMatch) {
          i = i + nocaseMatch[0].length - 1;
          continue;
        }
      }

      // 3. ALTER TABLE ... ADD COLUMN -> ADD COLUMN IF NOT EXISTS
      if (upper === "ADD") {
        const addColMatch = /^ADD\s+COLUMN\b(?!\s+IF\s+NOT\s+EXISTS\b)/i.exec(
          rawSql.slice(i)
        );
        if (addColMatch) {
          out += "ADD COLUMN IF NOT EXISTS";
          i = i + addColMatch[0].length - 1;
          continue;
        }
      }

      // 4. LIKE -> ILIKE (preserve SQLite case-insensitive LIKE behavior)
      if (upper === "LIKE" && wsEnd > j) {
        out += "ILIKE";
        i = j - 1;
        continue;
      }

      // 4b. SQLite REAL (64-bit IEEE float) -> PostgreSQL DOUBLE PRECISION (avoids float4 truncation)
      if (upper === "REAL") {
        out += "DOUBLE PRECISION";
        i = j - 1;
        continue;
      }

      // 5. strftime('%Y-%m-%d', expr[, '+330 minutes'])
      if (upper === "STRFTIME" && rawSql[wsEnd] === "(") {
        const parsed = readBalancedParenArgs(rawSql, wsEnd);
        if (parsed && parsed.args.length >= 2) {
          const pgFmt = mapSqliteStrftimeFormatToPg(parsed.args[0]);
          const innerExpr = transformSqlTextPass(parsed.args[1], state);
          const modifier = parsed.args[2]?.trim().toLowerCase() || "";
          const tzExpr =
            modifier.includes("+330 minute") || modifier.includes("localtime")
              ? `(NULLIF(TRIM((${innerExpr})::text), '')::timestamptz AT TIME ZONE 'Asia/Kolkata')`
              : `(NULLIF(TRIM((${innerExpr})::text), '')::timestamptz AT TIME ZONE 'UTC')`;
          out += `to_char(${tzExpr}, '${pgFmt}')`;
          i = parsed.endIdx;
          continue;
        }
      }

      // 6. datetime(expr)
      if (upper === "DATETIME" && rawSql[wsEnd] === "(") {
        const parsed = readBalancedParenArgs(rawSql, wsEnd);
        if (parsed && parsed.args.length >= 1) {
          const rawArg = parsed.args[0].trim();
          if (rawArg.toLowerCase() === "'now'") {
            out += "NOW()";
          } else {
            const innerExpr = transformSqlTextPass(rawArg, state);
            out += `NULLIF(TRIM((${innerExpr})::text), '')::timestamptz`;
          }
          i = parsed.endIdx;
          continue;
        }
      }

      // 7. INSTR(a, b) -> STRPOS((a)::text, (b)::text)
      if (upper === "INSTR" && rawSql[wsEnd] === "(") {
        const parsed = readBalancedParenArgs(rawSql, wsEnd);
        if (parsed && parsed.args.length === 2) {
          const argA = transformSqlTextPass(parsed.args[0], state);
          const argB = transformSqlTextPass(parsed.args[1], state);
          out += `STRPOS((${argA})::text, (${argB})::text)`;
          i = parsed.endIdx;
          continue;
        }
      }

      // 8. json_set(col, '$.k1', v1, '$.k2', v2, ...) -> (jsonb || jsonb_build_object(...))::text
      if (upper === "JSON_SET" && rawSql[wsEnd] === "(") {
        const parsed = readBalancedParenArgs(rawSql, wsEnd);
        if (parsed && parsed.args.length >= 3 && parsed.args.length % 2 === 1) {
          const targetExpr = transformSqlTextPass(parsed.args[0], state);
          const kvPairs: string[] = [];
          for (let p = 1; p < parsed.args.length; p += 2) {
            const rawPath = parsed.args[p].trim().replace(/^'(.*)'$/, "$1");
            const cleanKey = rawPath.replace(/^\$\./, "").replace(/'/g, "''");
            const valExpr = transformSqlTextPass(parsed.args[p + 1], state);
            const valArg = /^'[^']*'$/.test(valExpr.trim())
              ? `(${valExpr})::text`
              : valExpr;
            kvPairs.push(`'${cleanKey}', ${valArg}`);
          }
          out += `(COALESCE(NULLIF(TRIM((${targetExpr})::text), ''), '{}')::jsonb || jsonb_build_object(${kvPairs.join(
            ", "
          )}))::text`;
          i = parsed.endIdx;
          continue;
        }
      }

      out += word;
      i = j - 1;
      continue;
    }

    out += ch;
  }

  return out;
}

export function translateSqliteSqlToPostgres(
  rawSql: string,
  args?: InArgs
): { sql: string; params: unknown[]; isNoop: boolean } {
  const trimmed = rawSql.trim();
  if (!trimmed) {
    return { sql: "", params: [], isNoop: true };
  }

  const tableInfoMatch = /^PRAGMA\s+table_info\s*\(\s*['"]?([a-zA-Z0-9_]+)['"]?\s*\)\s*;?$/i.exec(
    trimmed
  );
  if (tableInfoMatch) {
    const tbl = tableInfoMatch[1];
    return {
      sql: `SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${tbl}' ORDER BY ordinal_position`,
      params: [],
      isNoop: false,
    };
  }

  if (/^PRAGMA\b/i.test(trimmed)) {
    return { sql: "", params: [], isNoop: true };
  }

  const positionalArgs = Array.isArray(args) ? args : [];
  const namedArgs =
    args && !Array.isArray(args) && typeof args === "object"
      ? (args as Record<string, unknown>)
      : null;

  const holder = getPgHolder();
  if (!namedArgs) {
    const cached = holder.translatedSqlCache.get(trimmed);
    if (cached) {
      return {
        sql: cached.sql,
        params: positionalArgs.slice(0, cached.paramCount).map(normalizeSqlParam),
        isNoop: cached.isNoop,
      };
    }
  }

  const state = {
    insertIgnore: false,
    insertReplaceCols: null as string[] | null,
    paramCounter: 0,
    namedArgs,
    positionalArgs,
    orderedParams: [] as unknown[],
    hasTypeDependentNullCast: false,
  };

  let translated = transformSqlTextPass(trimmed, state).trim();

  if (state.insertIgnore) {
    const hasConflict = findKeywordOutsideStrings(translated, "CONFLICT") >= 0;
    if (!hasConflict) {
      const returningIdx = findKeywordOutsideStrings(translated, "RETURNING");
      if (returningIdx >= 0) {
        translated =
          `${translated.slice(0, returningIdx).trimEnd()} ON CONFLICT DO NOTHING ` +
          translated.slice(returningIdx);
      } else {
        translated = `${translated.replace(/;+$/, "").trimEnd()} ON CONFLICT DO NOTHING`;
      }
    }
  } else if (state.insertReplaceCols && state.insertReplaceCols.length > 0) {
    const hasConflict = findKeywordOutsideStrings(translated, "CONFLICT") >= 0;
    if (!hasConflict) {
      const pkCol = state.insertReplaceCols[0];
      const updateCols = state.insertReplaceCols.slice(1);
      const conflictClause =
        updateCols.length > 0
          ? `ON CONFLICT ("${pkCol}") DO UPDATE SET ${updateCols
              .map((c) => `"${c}" = excluded."${c}"`)
              .join(", ")}`
          : `ON CONFLICT ("${pkCol}") DO NOTHING`;
      const returningIdx = findKeywordOutsideStrings(translated, "RETURNING");
      if (returningIdx >= 0) {
        translated =
          `${translated.slice(0, returningIdx).trimEnd()} ${conflictClause} ` +
          translated.slice(returningIdx);
      } else {
        translated = `${translated.replace(/;+$/, "").trimEnd()} ${conflictClause}`;
      }
    }
  }

  if (!namedArgs && !state.hasTypeDependentNullCast && trimmed.length <= 8192) {
    if (holder.translatedSqlCache.size >= 2000) {
      const oldestKey = holder.translatedSqlCache.keys().next().value;
      if (oldestKey) holder.translatedSqlCache.delete(oldestKey);
    }
    holder.translatedSqlCache.set(trimmed, {
      sql: translated,
      paramCount: state.paramCounter,
      isNoop: !translated,
    });
  }

  return {
    sql: translated,
    params: state.orderedParams,
    isNoop: !translated,
  };
}

interface PgCompatHolder {
  pools: Map<string, Pool>;
  schemaBootstrapPromises: Map<string, Promise<void>>;
  pgliteInstances: Map<string, Promise<PgliteHandle>>;
  pgliteChains: Map<string, Promise<unknown>>;
  domainClients: Map<string, Client>;
  translatedSqlCache: Map<string, { sql: string; paramCount: number; isNoop: boolean }>;
}

interface PgliteQueryResult {
  rows: Record<string, unknown>[];
  fields?: Array<{ name: string }>;
  affectedRows?: number;
}

interface PgliteHandle {
  query(sql: string, params?: unknown[]): Promise<PgliteQueryResult>;
  exec(sql: string): Promise<PgliteQueryResult[]>;
  close?(): Promise<void>;
}

const globalPgHolder = globalThis as unknown as {
  __ccPostgresCompatHolder?: PgCompatHolder;
};

function getPgHolder(): PgCompatHolder {
  if (!globalPgHolder.__ccPostgresCompatHolder) {
    globalPgHolder.__ccPostgresCompatHolder = {
      pools: new Map(),
      schemaBootstrapPromises: new Map(),
      pgliteInstances: new Map(),
      pgliteChains: new Map(),
      domainClients: new Map(),
      translatedSqlCache: new Map(),
    };
  }
  return globalPgHolder.__ccPostgresCompatHolder;
}

function getPoolMaxForDomain(domain: DatabaseDomain): number {
  const multRaw = Number(process.env.PG_POOL_MAX_MULTIPLIER || "1");
  const mult = Number.isFinite(multRaw) && multRaw >= 1 && multRaw <= 4 ? multRaw : 1;
  if (domain === "conversations") return Math.round(6 * mult);
  if (domain === "crm_orders") return Math.round(4 * mult);
  if (domain === "billing_ops") return Math.round(2 * mult);
  return Math.round(3 * mult);
}

function isPgliteUrl(databaseUrl: string): boolean {
  return databaseUrl.trim().toLowerCase().startsWith("pglite://");
}

async function loadPgliteInstance(databaseUrl: string): Promise<PgliteHandle> {
  const holder = getPgHolder();
  const existing = holder.pgliteInstances.get(databaseUrl);
  if (existing) return existing;

  const initPromise = (async () => {
    const pgliteModName = ["@electric-sql", "pglite"].join("/");
    const mod = (await import(/*turbopackIgnore: true*/ pgliteModName)) as {
      PGlite: new (dataDir?: string) => PgliteHandle;
    };
    const rawTarget = databaseUrl.replace(/^pglite:\/\//i, "").trim();
    const targetDir =
      !rawTarget || rawTarget === "memory" ? undefined : rawTarget;
    const db = new mod.PGlite(targetDir);
    for (const domain of POSTGRES_SCHEMA_DOMAINS) {
      await db.exec(`CREATE SCHEMA IF NOT EXISTS "${domain}"`);
    }
    return db;
  })();

  holder.pgliteInstances.set(databaseUrl, initPromise);
  return initPromise;
}

function runSerializedPglite<T>(
  databaseUrl: string,
  fn: (db: PgliteHandle) => Promise<T>
): Promise<T> {
  const holder = getPgHolder();
  const prev = holder.pgliteChains.get(databaseUrl) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const db = await loadPgliteInstance(databaseUrl);
      return fn(db);
    });
  holder.pgliteChains.set(databaseUrl, next);
  return next;
}

async function acquirePgliteTxLock(
  databaseUrl: string
): Promise<{ db: PgliteHandle; release: () => void }> {
  const holder = getPgHolder();
  const prev = holder.pgliteChains.get(databaseUrl) || Promise.resolve();
  let releaseFn!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseFn = resolve;
  });
  holder.pgliteChains.set(databaseUrl, gate);
  try {
    await prev.catch(() => {});
    const db = await loadPgliteInstance(databaseUrl);
    return { db, release: releaseFn };
  } catch (err) {
    releaseFn();
    throw err;
  }
}

export async function ensureAllPostgresSchemas(
  databaseUrl: string
): Promise<void> {
  if (isPgliteUrl(databaseUrl)) {
    await loadPgliteInstance(databaseUrl);
    return;
  }

  const holder = getPgHolder();
  const existing = holder.schemaBootstrapPromises.get(databaseUrl);
  if (existing) return existing;

  configurePgTypeParsers();
  const bootstrapPromise = (async () => {
    const adminPool = new Pool({
      connectionString: databaseUrl,
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 5_000,
    });
    try {
      for (const domain of POSTGRES_SCHEMA_DOMAINS) {
        await adminPool.query(`CREATE SCHEMA IF NOT EXISTS "${domain}"`);
      }
    } finally {
      await adminPool.end().catch(() => {});
    }
  })().catch((err) => {
    holder.schemaBootstrapPromises.delete(databaseUrl);
    throw err;
  });

  holder.schemaBootstrapPromises.set(databaseUrl, bootstrapPromise);
  return bootstrapPromise;
}

function getPoolForDomain(domain: DatabaseDomain, databaseUrl: string): Pool {
  configurePgTypeParsers();
  const holder = getPgHolder();
  const key = `${databaseUrl}::${domain}`;
  const existing = holder.pools.get(key);
  if (existing) return existing;

  const pool = new Pool({
    connectionString: databaseUrl,
    max: getPoolMaxForDomain(domain),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 30_000,
    options: `-c search_path=${domain},public`,
  });
  pool.on("error", (err) => {
    console.error(`[postgres-compat] Pool error on domain ${domain}:`, err?.message || err);
  });
  holder.pools.set(key, pool);
  return pool;
}

function buildResultSet(
  columns: string[],
  rows: Record<string, unknown>[],
  rowsAffected: number
): ResultSet {
  const normalizedRows = rows.map((r) => ({ ...r }) as Row);
  return {
    columns,
    columnTypes: columns.map(() => ""),
    rows: normalizedRows,
    rowsAffected,
    lastInsertRowid: undefined,
    toJSON() {
      return {
        columns,
        columnTypes: columns.map(() => ""),
        rows: normalizedRows,
        rowsAffected,
        lastInsertRowid: null,
      };
    },
  };
}

function makeEmptyResultSet(): ResultSet {
  return buildResultSet([], [], 0);
}

function normalizeStatement(
  stmtOrSql: InStatement | string | [string, InArgs?],
  explicitArgs?: InArgs
): { sql: string; args?: InArgs } {
  if (typeof stmtOrSql === "string") {
    return { sql: stmtOrSql, args: explicitArgs };
  }
  if (Array.isArray(stmtOrSql)) {
    return { sql: stmtOrSql[0], args: stmtOrSql[1] };
  }
  return { sql: stmtOrSql.sql, args: stmtOrSql.args };
}

export function createPostgresCompatClient(
  domain: DatabaseDomain,
  databaseUrl: string
): Client {
  const holder = getPgHolder();
  const cacheKey = `${databaseUrl}::${domain}`;
  const existingClient = holder.domainClients.get(cacheKey);
  if (existingClient && !existingClient.closed) {
    return existingClient;
  }

  let isClosed = false;
  const pgliteMode = isPgliteUrl(databaseUrl);

  const runOnPoolClient = async (
    runner: {
      query: (sql: string, params?: unknown[]) => Promise<{
        rows: Record<string, unknown>[];
        fields?: Array<{ name: string }>;
        rowCount: number | null;
      }>;
    },
    stmtOrSql: InStatement | string | [string, InArgs?],
    explicitArgs?: InArgs
  ): Promise<ResultSet> => {
    const { sql, args } = normalizeStatement(stmtOrSql, explicitArgs);
    const hasArgs =
      Array.isArray(args)
        ? args.length > 0
        : Boolean(args && typeof args === "object" && Object.keys(args).length > 0);

    if (!hasArgs) {
      const statements = splitSqlStatements(sql);
      if (statements.length > 1) {
        let lastRes = makeEmptyResultSet();
        for (const piece of statements) {
          const t = translateSqliteSqlToPostgres(piece);
          if (t.isNoop) continue;
          const res = await runner.query(t.sql, t.params);
          const cols = (res.fields || []).map((f) => f.name);
          lastRes = buildResultSet(cols, res.rows || [], Number(res.rowCount ?? 0));
        }
        return lastRes;
      }
    }

    const translated = translateSqliteSqlToPostgres(sql, args);
    if (translated.isNoop) {
      return makeEmptyResultSet();
    }
    const res = await runner.query(translated.sql, translated.params);
    const cols = (res.fields || []).map((f) => f.name);
    return buildResultSet(cols, res.rows || [], Number(res.rowCount ?? 0));
  };

  const runOnPglite = async (
    db: PgliteHandle,
    stmtOrSql: InStatement | string | [string, InArgs?],
    explicitArgs?: InArgs
  ): Promise<ResultSet> => {
    const { sql, args } = normalizeStatement(stmtOrSql, explicitArgs);
    const hasArgs =
      Array.isArray(args)
        ? args.length > 0
        : Boolean(args && typeof args === "object" && Object.keys(args).length > 0);

    if (!hasArgs) {
      const statements = splitSqlStatements(sql);
      if (statements.length > 1) {
        let lastRes = makeEmptyResultSet();
        for (const piece of statements) {
          const t = translateSqliteSqlToPostgres(piece);
          if (t.isNoop) continue;
          const res = await db.query(t.sql, t.params);
          const cols = (res.fields || []).map((f) => f.name);
          lastRes = buildResultSet(
            cols,
            res.rows || [],
            Number(res.affectedRows ?? 0)
          );
        }
        return lastRes;
      }
    }

    const translated = translateSqliteSqlToPostgres(sql, args);
    if (translated.isNoop) {
      return makeEmptyResultSet();
    }
    const res = await db.query(translated.sql, translated.params);
    const cols = (res.fields || []).map((f) => f.name);
    return buildResultSet(cols, res.rows || [], Number(res.affectedRows ?? 0));
  };

  const client: Client = {
    async execute(stmtOrSql: InStatement | string, args?: InArgs): Promise<ResultSet> {
      await ensureAllPostgresSchemas(databaseUrl);
      if (pgliteMode) {
        return runSerializedPglite(databaseUrl, async (db) => {
          await db.exec(`SET search_path TO "${domain}", public`);
          return runOnPglite(db, stmtOrSql, args);
        });
      }
      const pool = getPoolForDomain(domain, databaseUrl);
      return runOnPoolClient(pool, stmtOrSql, args);
    },

    async batch(
      stmts: Array<InStatement | [string, InArgs?]>,
      _mode?: TransactionMode
    ): Promise<Array<ResultSet>> {
      await ensureAllPostgresSchemas(databaseUrl);
      if (pgliteMode) {
        return runSerializedPglite(databaseUrl, async (db) => {
          await db.exec(`SET search_path TO "${domain}", public`);
          await db.exec("BEGIN");
          try {
            const results: ResultSet[] = [];
            for (const stmt of stmts) {
              results.push(await runOnPglite(db, stmt));
            }
            await db.exec("COMMIT");
            return results;
          } catch (err) {
            await db.exec("ROLLBACK").catch(() => {});
            throw err;
          }
        });
      }

      const pool = getPoolForDomain(domain, databaseUrl);
      const conn = await pool.connect();
      try {
        await conn.query("BEGIN");
        const results: ResultSet[] = [];
        for (const stmt of stmts) {
          results.push(await runOnPoolClient(conn, stmt));
        }
        await conn.query("COMMIT");
        return results;
      } catch (err) {
        await conn.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        conn.release();
      }
    },

    async migrate(stmts: Array<InStatement>): Promise<Array<ResultSet>> {
      return client.batch(stmts, "write");
    },

    async transaction(_mode?: TransactionMode): Promise<Transaction> {
      await ensureAllPostgresSchemas(databaseUrl);
      if (pgliteMode) {
        let txClosed = false;
        const { db, release } = await acquirePgliteTxLock(databaseUrl);
        try {
          await db.exec(`SET search_path TO "${domain}", public`);
          await db.exec("BEGIN");
        } catch (err) {
          txClosed = true;
          release();
          throw err;
        }
        return {
          async execute(stmt: InStatement): Promise<ResultSet> {
            if (txClosed) throw new Error("Transaction is closed");
            await db.exec(`SET search_path TO "${domain}", public`);
            return runOnPglite(db, stmt);
          },
          async batch(stmts: Array<InStatement>): Promise<Array<ResultSet>> {
            if (txClosed) throw new Error("Transaction is closed");
            await db.exec(`SET search_path TO "${domain}", public`);
            const out: ResultSet[] = [];
            for (const s of stmts) out.push(await runOnPglite(db, s));
            return out;
          },
          async executeMultiple(sql: string): Promise<void> {
            if (txClosed) throw new Error("Transaction is closed");
            await db.exec(`SET search_path TO "${domain}", public`);
            for (const piece of splitSqlStatements(sql)) {
              const t = translateSqliteSqlToPostgres(piece);
              if (!t.isNoop) await db.query(t.sql, t.params);
            }
          },
          async rollback(): Promise<void> {
            if (!txClosed) {
              txClosed = true;
              try {
                await db.exec("ROLLBACK");
              } finally {
                release();
              }
            }
          },
          async commit(): Promise<void> {
            if (!txClosed) {
              txClosed = true;
              try {
                await db.exec("COMMIT");
              } finally {
                release();
              }
            }
          },
          close(): void {
            if (!txClosed) {
              txClosed = true;
              void db
                .exec("ROLLBACK")
                .catch(() => {})
                .finally(() => {
                  release();
                });
            }
          },
          get closed(): boolean {
            return txClosed;
          },
        };
      }

      const pool = getPoolForDomain(domain, databaseUrl);
      const conn: PoolClient = await pool.connect();
      let txClosed = false;
      let txChain: Promise<void> = Promise.resolve();
      const enqueueTxOp = <T>(fn: () => Promise<T>): Promise<T> => {
        const nextOp = txChain.then(fn, fn);
        txChain = nextOp.then(
          () => undefined,
          () => undefined
        );
        return nextOp;
      };
      try {
        await conn.query("BEGIN");
      } catch (beginErr) {
        conn.release();
        throw beginErr;
      }

      return {
        async execute(stmt: InStatement): Promise<ResultSet> {
          return enqueueTxOp(async () => {
            if (txClosed) throw new Error("Transaction is closed");
            return runOnPoolClient(conn, stmt);
          });
        },
        async batch(stmts: Array<InStatement>): Promise<Array<ResultSet>> {
          return enqueueTxOp(async () => {
            if (txClosed) throw new Error("Transaction is closed");
            const out: ResultSet[] = [];
            for (const s of stmts) out.push(await runOnPoolClient(conn, s));
            return out;
          });
        },
        async executeMultiple(sql: string): Promise<void> {
          return enqueueTxOp(async () => {
            if (txClosed) throw new Error("Transaction is closed");
            for (const piece of splitSqlStatements(sql)) {
              const t = translateSqliteSqlToPostgres(piece);
              if (!t.isNoop) await conn.query(t.sql, t.params);
            }
          });
        },
        async rollback(): Promise<void> {
          return enqueueTxOp(async () => {
            if (!txClosed) {
              txClosed = true;
              try {
                await conn.query("ROLLBACK");
              } finally {
                conn.release();
              }
            }
          });
        },
        async commit(): Promise<void> {
          return enqueueTxOp(async () => {
            if (!txClosed) {
              txClosed = true;
              try {
                await conn.query("COMMIT");
              } finally {
                conn.release();
              }
            }
          });
        },
        close(): void {
          void enqueueTxOp(async () => {
            if (!txClosed) {
              txClosed = true;
              try {
                await conn.query("ROLLBACK");
              } catch {
                // Ignore rollback error during connection teardown
              } finally {
                conn.release();
              }
            }
          });
        },
        get closed(): boolean {
          return txClosed;
        },
      };
    },

    async executeMultiple(sql: string): Promise<void> {
      await client.execute(sql);
    },

    async sync(): Promise<Replicated> {
      return { frame_no: 0, frames_synced: 0 };
    },

    close(): void {
      isClosed = true;
    },

    reconnect(): void {
      isClosed = false;
    },

    get closed(): boolean {
      return isClosed;
    },

    protocol: "postgres",
  };

  holder.domainClients.set(cacheKey, client);
  return client;
}

export async function closeAllPostgresPools(): Promise<void> {
  const holder = getPgHolder();
  for (const client of holder.domainClients.values()) {
    try {
      client.close();
    } catch {
      // Ignore client close error
    }
  }
  holder.domainClients.clear();

  const poolEnds: Promise<void>[] = [];
  for (const pool of holder.pools.values()) {
    poolEnds.push(pool.end().catch(() => {}));
  }
  await Promise.all(poolEnds);
  holder.pools.clear();
  holder.schemaBootstrapPromises.clear();

  const pendingChains = Array.from(holder.pgliteChains.values()).map((p) =>
    Promise.resolve(p).catch(() => {})
  );
  if (pendingChains.length > 0) {
    await Promise.all(pendingChains);
  }

  for (const instPromise of holder.pgliteInstances.values()) {
    try {
      const db = await instPromise;
      await db.close?.();
    } catch {
      // Ignore PGlite close error
    }
  }
  holder.pgliteInstances.clear();
  holder.pgliteChains.clear();
}
