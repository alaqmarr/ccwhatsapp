import fs from "node:fs";
import path from "node:path";
import type { InValue } from "@libsql/client";
import BetterSqlite3 from "better-sqlite3";
import { ensureDatabasesBootstrapped, resetBootstrapCache } from "./bootstrap";
import {
  DATABASE_FILES,
  type DatabaseDomain,
  resolveDataDirectory,
  resolvePostgresDatabaseUrl,
} from "./clients/env-config";
import {
  ensureCompanyDocumentsTable,
} from "./clients/company-docs";
import {
  ensureCustomerSharedMediaTable,
} from "./clients/customer-media-vault";
import {
  ensureEcosystemEnquiriesTable,
} from "./clients/enquiries-sync";
import {
  getRawLibSqlClient,
  resetAllDatabaseHandles,
} from "./clients/handles";
import {
  ensureJustdialLeadsTable,
} from "./clients/justdial-leads";
import {
  ensureOrderTrackingTableExists,
} from "./clients/orders-tracking";
import {
  ensureStaffTasksTable,
} from "./clients/staff-tasks";
import {
  POSTGRES_SCHEMA_DOMAINS,
  ensureAllPostgresSchemas,
  translateSqliteSqlToPostgres,
} from "./postgres-compat";

export const PG_MIGRATION_SENTINEL_FILENAME = ".pg-migration-completed.json";

export interface TableMigrationReport {
  domain: DatabaseDomain;
  table: string;
  sqliteCount: number;
  pgCount: number;
}

export interface PostgresMigrationResult {
  status: "MIGRATED" | "ALREADY_COMPLETED" | "SKIPPED_NO_PG";
  sentinelPath?: string;
  totalTables: number;
  totalRowsCopied: number;
  tables: TableMigrationReport[];
}

const PARENT_TABLE_PRIORITY: Record<string, number> = {
  users: 10,
  teams: 12,
  contacts: 15,
  customers: 16,
  conversations: 20,
  templates: 22,
  broadcasts: 25,
  contact_groups: 26,
  customer_orders: 30,
};

const MAX_PARAMS_PER_INSERT = 8000;

function sortTablesParentFirst(tables: string[]): string[] {
  return [...tables].sort((a, b) => {
    const pa = PARENT_TABLE_PRIORITY[a] ?? 100;
    const pb = PARENT_TABLE_PRIORITY[b] ?? 100;
    if (pa !== pb) return pa - pb;
    return a.localeCompare(b);
  });
}

function coerceValueForPgColumn(
  val: unknown,
  pgDataType: string | undefined
): InValue {
  if (val === undefined || val === null) return null;
  if (typeof val === "boolean") return val ? 1 : 0;
  if (val instanceof Date) return val.toISOString();
  if (
    typeof val === "string" &&
    val.trim() === "" &&
    pgDataType &&
    /(int|numeric|double|real|decimal)/i.test(pgDataType)
  ) {
    return null;
  }
  if (
    typeof val === "string" ||
    typeof val === "number" ||
    typeof val === "bigint" ||
    val instanceof Uint8Array
  ) {
    return val;
  }
  return String(val);
}

export async function migrateSqliteDataDirToPostgres(options?: {
  sqliteDataDir?: string;
  databaseUrl?: string;
  force?: boolean;
}): Promise<PostgresMigrationResult> {
  const sqliteDataDir = path.resolve(
    options?.sqliteDataDir || resolveDataDirectory()
  );
  const databaseUrl = (
    options?.databaseUrl ||
    resolvePostgresDatabaseUrl() ||
    ""
  ).trim();

  if (!databaseUrl) {
    return {
      status: "SKIPPED_NO_PG",
      totalTables: 0,
      totalRowsCopied: 0,
      tables: [],
    };
  }

  const sentinelPath = path.join(sqliteDataDir, PG_MIGRATION_SENTINEL_FILENAME);
  if (!options?.force && fs.existsSync(sentinelPath)) {
    return {
      status: "ALREADY_COMPLETED",
      sentinelPath,
      totalTables: 0,
      totalRowsCopied: 0,
      tables: [],
    };
  }

  const prevUrl = process.env.DATABASE_URL;
  const prevEngine = process.env.DATABASE_ENGINE;
  const prevDataDir = process.env.DATABASE_DATA_DIR;
  const prevSeed = process.env.SEED_DEMO_DATA;

  await resetAllDatabaseHandles();
  resetBootstrapCache();

  try {
    process.env.DATABASE_URL = databaseUrl;
    delete process.env.DATABASE_ENGINE;
    process.env.DATABASE_DATA_DIR = sqliteDataDir;
    process.env.SEED_DEMO_DATA = "0";

    await ensureAllPostgresSchemas(databaseUrl);
    const authClient = getRawLibSqlClient("core_auth");
    await authClient.execute(`
      CREATE TABLE IF NOT EXISTS _pg_migration_state (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        source_dir TEXT,
        summary_json TEXT NOT NULL,
        completed_at TEXT NOT NULL
      )
    `);

    if (!options?.force) {
      const doneRow = await authClient
        .execute({
          sql: `SELECT status, summary_json FROM _pg_migration_state WHERE id = 'sqlite_to_pg_v1' LIMIT 1`,
          args: [],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] }));

      if (doneRow.rows[0]?.status === "COMPLETED") {
        // Ensure local sentinel file mirrors DB state for fast update.sh checks
        fs.mkdirSync(sqliteDataDir, { recursive: true });
        fs.writeFileSync(
          sentinelPath,
          String(doneRow.rows[0].summary_json || JSON.stringify({ status: "COMPLETED" })),
          "utf8"
        );
        return {
          status: "ALREADY_COMPLETED",
          sentinelPath,
          totalTables: 0,
          totalRowsCopied: 0,
          tables: [],
        };
      }
    }

    // Bootstrap all target schemas, tables, lazy tables, and indexes cleanly in PostgreSQL
    await ensureDatabasesBootstrapped();
    await Promise.all([
      ensureStaffTasksTable().catch(() => {}),
      ensureEcosystemEnquiriesTable().catch(() => {}),
      ensureJustdialLeadsTable().catch(() => {}),
      ensureOrderTrackingTableExists().catch(() => {}),
      ensureCompanyDocumentsTable().catch(() => {}),
      ensureCustomerSharedMediaTable().catch(() => {}),
    ]);

    const reports: TableMigrationReport[] = [];
    let totalRowsCopied = 0;

    for (const domain of POSTGRES_SCHEMA_DOMAINS) {
      const sqlitePath = path.join(sqliteDataDir, DATABASE_FILES[domain]);
      if (!fs.existsSync(sqlitePath)) {
        continue;
      }

      const pgClient = getRawLibSqlClient(domain);
      const sqliteDb = new BetterSqlite3(sqlitePath, { fileMustExist: true });
      try {
        sqliteDb.pragma("busy_timeout = 5000");
        try {
          sqliteDb.pragma("wal_checkpoint(PASSIVE)");
        } catch {
          // Non-fatal if read-only or not in WAL mode
        }

        const rawTableDefs = sqliteDb
          .prepare(
            `SELECT name, sql FROM sqlite_master
             WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
             ORDER BY name`
          )
          .all() as Array<{ name: string; sql: string | null }>;

        const tableSqlMap = new Map<string, string>();
        for (const t of rawTableDefs) {
          if (t.name && t.sql) {
            tableSqlMap.set(t.name, t.sql);
          }
        }

        const orderedTables = sortTablesParentFirst([...tableSqlMap.keys()]);

        // Ensure every SQLite table & column exists in Postgres target schema
        for (const tableName of orderedTables) {
          const existsRes = await pgClient.execute({
            sql: `SELECT column_name, data_type
                  FROM information_schema.columns
                  WHERE table_schema = ? AND table_name = ?`,
            args: [domain, tableName],
          });

          if (existsRes.rows.length === 0) {
            const rawDdl = tableSqlMap.get(tableName) || "";
            const ddl = translateSqliteSqlToPostgres(
              rawDdl.replace(/^CREATE\s+TABLE\s+/i, "CREATE TABLE IF NOT EXISTS ")
            );
            if (!ddl.isNoop) {
              await pgClient.execute(ddl.sql);
            }
          }

          const pragmaCols = sqliteDb
            .prepare(`PRAGMA table_info("${tableName}")`)
            .all() as Array<{ name: string; type: string }>;

          const pgColRes = await pgClient.execute({
            sql: `SELECT column_name, data_type
                  FROM information_schema.columns
                  WHERE table_schema = ? AND table_name = ?`,
            args: [domain, tableName],
          });
          const pgColSet = new Set(
            pgColRes.rows.map((r) => String(r.column_name))
          );

          for (const col of pragmaCols) {
            if (!pgColSet.has(col.name)) {
              const colType = /int/i.test(col.type || "") ? "INTEGER" : "TEXT";
              await pgClient.execute(
                `ALTER TABLE "${tableName}" ADD COLUMN IF NOT EXISTS "${col.name}" ${colType}`
              );
            }
          }
        }

        // Clear any pre-seeded bootstrap defaults in tables present in SQLite (reverse order)
        for (const tableName of [...orderedTables].reverse()) {
          const cntRow = sqliteDb
            .prepare(`SELECT COUNT(*) AS cnt FROM "${tableName}"`)
            .get() as { cnt: number };
          if (Number(cntRow?.cnt ?? 0) > 0) {
            await pgClient.execute(`DELETE FROM "${tableName}"`);
          }
        }

        // Copy all rows in parent-first order inside chunked writes
        for (const tableName of orderedTables) {
          const cntRow = sqliteDb
            .prepare(`SELECT COUNT(*) AS cnt FROM "${tableName}"`)
            .get() as { cnt: number };
          const sqliteCount = Number(cntRow?.cnt ?? 0);

          if (sqliteCount > 0) {
            const pgColRes = await pgClient.execute({
              sql: `SELECT column_name, data_type
                    FROM information_schema.columns
                    WHERE table_schema = ? AND table_name = ?`,
              args: [domain, tableName],
            });
            const pgTypeMap = new Map<string, string>();
            for (const r of pgColRes.rows) {
              pgTypeMap.set(String(r.column_name), String(r.data_type || ""));
            }

            const pragmaCols = sqliteDb
              .prepare(`PRAGMA table_info("${tableName}")`)
              .all() as Array<{ name: string }>;
            const colNames = pragmaCols
              .map((c) => c.name)
              .filter((c) => pgTypeMap.has(c));

            const quotedCols = colNames.map((c) => `"${c}"`).join(", ");
            const maxRowsPerChunk = Math.max(
              1,
              Math.min(200, Math.floor(MAX_PARAMS_PER_INSERT / Math.max(1, colNames.length)))
            );

            const stmt = sqliteDb.prepare(
              `SELECT ${quotedCols} FROM "${tableName}"`
            );
            const allRows = stmt.all() as Record<string, unknown>[];

            for (let i = 0; i < allRows.length; i += maxRowsPerChunk) {
              const chunk = allRows.slice(i, i + maxRowsPerChunk);
              const placeholders: string[] = [];
              const params: InValue[] = [];

              for (const row of chunk) {
                const rowPlaceholders: string[] = [];
                for (const col of colNames) {
                  params.push(
                    coerceValueForPgColumn(row[col], pgTypeMap.get(col))
                  );
                  rowPlaceholders.push("?");
                }
                placeholders.push(`(${rowPlaceholders.join(", ")})`);
              }

              await pgClient.execute({
                sql: `INSERT INTO "${tableName}" (${quotedCols}) VALUES ${placeholders.join(
                  ", "
                )} ON CONFLICT DO NOTHING`,
                args: params,
              });
              totalRowsCopied += chunk.length;
            }
          }

          const pgCntRes = await pgClient.execute(
            `SELECT COUNT(*) AS cnt FROM "${tableName}"`
          );
          const pgCount = Number(pgCntRes.rows[0]?.cnt ?? 0);

          reports.push({
            domain,
            table: tableName,
            sqliteCount,
            pgCount,
          });
        }
      } finally {
        sqliteDb.close();
      }
    }

    // Strict Zero-Data-Loss Parity Check before marking completion
    const mismatches = reports.filter((r) => r.pgCount < r.sqliteCount);
    if (mismatches.length > 0) {
      const details = mismatches
        .map(
          (m) =>
            `${m.domain}.${m.table}: sqlite=${m.sqliteCount}, postgres=${m.pgCount}`
        )
        .join("; ");
      throw new Error(
        `SQLite to PostgreSQL row-count verification failed: ${details}`
      );
    }

    const completedAt = new Date().toISOString();
    const summaryPayload = {
      status: "COMPLETED",
      completedAt,
      sourceDir: sqliteDataDir,
      totalTables: reports.length,
      totalRowsCopied,
      tables: reports,
    };
    const summaryJson = JSON.stringify(summaryPayload, null, 2);

    await authClient.execute({
      sql: `INSERT INTO _pg_migration_state (id, status, source_dir, summary_json, completed_at)
            VALUES ('sqlite_to_pg_v1', 'COMPLETED', ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET
              status = excluded.status,
              source_dir = excluded.source_dir,
              summary_json = excluded.summary_json,
              completed_at = excluded.completed_at`,
      args: [sqliteDataDir, summaryJson, completedAt],
    });

    fs.mkdirSync(sqliteDataDir, { recursive: true });
    const tmpSentinel = `${sentinelPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpSentinel, summaryJson, "utf8");
    fs.renameSync(tmpSentinel, sentinelPath);

    return {
      status: "MIGRATED",
      sentinelPath,
      totalTables: reports.length,
      totalRowsCopied,
      tables: reports,
    };
  } finally {
    await resetAllDatabaseHandles();
    resetBootstrapCache();

    if (prevUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevUrl;

    if (prevEngine === undefined) delete process.env.DATABASE_ENGINE;
    else process.env.DATABASE_ENGINE = prevEngine;

    if (prevDataDir === undefined) delete process.env.DATABASE_DATA_DIR;
    else process.env.DATABASE_DATA_DIR = prevDataDir;

    if (prevSeed === undefined) delete process.env.SEED_DEMO_DATA;
    else process.env.SEED_DEMO_DATA = prevSeed;
  }
}
