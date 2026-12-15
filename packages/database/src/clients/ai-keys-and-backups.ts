import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ensureDatabasesBootstrapped } from "@cc/database/bootstrap";
import {
  DATABASE_DESCRIPTIONS,
  DATABASE_FILES,
  type DatabaseDomain,
  getDatabaseFilePath,
  isPostgresDatabaseActive,
  resolveClassicEdgeDbPath,
  resolveMainWebsiteDbPath,
  resolveMonorepoRoot,
  resolvePostgresDatabaseUrl,
} from "./env-config";
import {
  getClassicEdgeClient,
  getMainCatalogClient,
  getRawLibSqlClient,
} from "./handles";

/**
 * Resolves the role-isolated Anthropic API key (`client` vs `admin`), locked to `claude-haiku-5-5`:
 * 1. Environment variables (`ANTHROPIC_CLIENT_API_KEY` / `ANTHROPIC_ADMIN_API_KEY` from `.env` / `.env.production`)
 * 2. `core_auth.db` (`setup_state` key `ai_config`)
 * 3. `classicconcepts/dev.db` (`SiteSetting`)
 * 4. `.env` / `.env.local` in `classicconcepts`
 */
export async function resolveSharedAnthropicApiKey(
  agentRole: "client" | "admin" = "client"
): Promise<{
  apiKey: string;
  source: "env" | "whatsapp_settings" | "classicconcepts_db" | "classicconcepts_env" | "none";
}> {
  resolveMonorepoRoot();

  const roleEnvKey = (
    agentRole === "admin"
      ? process.env.ANTHROPIC_ADMIN_API_KEY || ""
      : process.env.ANTHROPIC_CLIENT_API_KEY || process.env.ANTHROPIC_API_KEY || ""
  ).trim();
  if (roleEnvKey.startsWith("sk-ant-")) {
    return { apiKey: roleEnvKey, source: "env" };
  }

  try {
    const auth = getRawLibSqlClient("core_auth");
    const row = await auth.execute(
      `SELECT value_json FROM setup_state WHERE key = 'ai_config' LIMIT 1`
    );
    if (row.rows[0]?.value_json) {
      const parsed = JSON.parse(String(row.rows[0].value_json));
      const key = String(
        agentRole === "admin"
          ? parsed?.adminApiKey || ""
          : parsed?.clientApiKey || parsed?.anthropicApiKey || ""
      ).trim();
      if (key.startsWith("sk-ant-")) {
        return { apiKey: key, source: "whatsapp_settings" };
      }
    }
  } catch {
    // Table may not be initialized yet
  }

  try {
    const ccClient = getMainCatalogClient();
    if (ccClient) {
      const sRes = await ccClient.execute(
        `SELECT anthropicApiKey, anthropicAdminApiKey, anthropicClientApiKey FROM SiteSetting LIMIT 1`
      );
      const r = sRes.rows[0];
      if (r) {
        const dbKey = String(
          agentRole === "admin"
            ? r.anthropicAdminApiKey || ""
            : r.anthropicClientApiKey || r.anthropicApiKey || ""
        ).trim();
        if (dbKey.startsWith("sk-ant-")) {
          return { apiKey: dbKey, source: "classicconcepts_db" };
        }
      }
    }
  } catch {
    // Non-blocking
  }

  try {
    const root = resolveMonorepoRoot();
    const ccEnvPaths = [
      path.resolve(/*turbopackIgnore: true*/ root, "..", "classicconcepts", ".env.production"),
      path.resolve(/*turbopackIgnore: true*/ root, "..", "classicconcepts", ".env"),
      path.resolve(/*turbopackIgnore: true*/ root, "..", "classicconcepts", ".env.local"),
      "C:/Users/DELL/Desktop/classicconcepts/.env",
      "C:/Users/DELL/Desktop/classicconcepts/.env.local",
    ];
    const targetVar =
      agentRole === "admin"
        ? /ANTHROPIC_ADMIN_API_KEY\s*=\s*["']?(sk-ant-[A-Za-z0-9_-]+)["']?/
        : /ANTHROPIC_CLIENT_API_KEY\s*=\s*["']?(sk-ant-[A-Za-z0-9_-]+)["']?/;
    const fallbackVar =
      agentRole === "admin"
        ? null
        : /ANTHROPIC_API_KEY\s*=\s*["']?(sk-ant-[A-Za-z0-9_-]+)["']?/;
    for (const p of ccEnvPaths) {
      if (fs.existsSync(/*turbopackIgnore: true*/ p)) {
        const content = fs.readFileSync(/*turbopackIgnore: true*/ p, "utf8");
        const match = content.match(targetVar) || (fallbackVar ? content.match(fallbackVar) : null);
        if (match?.[1]) {
          return { apiKey: match[1], source: "classicconcepts_env" };
        }
      }
    }
  } catch {
    // Non-blocking
  }

  return { apiKey: "", source: "none" };
}

export async function getAcrioKeysStatus(): Promise<{
  clientConnected: boolean;
  clientSource: string;
  clientMasked: string;
  adminConnected: boolean;
  adminSource: string;
  adminMasked: string;
}> {
  const [clientInfo, adminInfo] = await Promise.all([
    resolveSharedAnthropicApiKey("client"),
    resolveSharedAnthropicApiKey("admin"),
  ]);
  const mask = (k: string) =>
    k ? `${k.slice(0, 11)}...${k.slice(-4)}` : "";
  return {
    clientConnected: Boolean(clientInfo.apiKey),
    clientSource: clientInfo.source,
    clientMasked: mask(clientInfo.apiKey),
    adminConnected: Boolean(adminInfo.apiKey),
    adminSource: adminInfo.source,
    adminMasked: mask(adminInfo.apiKey),
  };
}

export async function saveSharedAnthropicApiKey(
  apiKey: string,
  adminApiKey?: string
): Promise<void> {
  const auth = getRawLibSqlClient("core_auth");
  const cleanClient = apiKey.trim();
  let cleanAdmin = typeof adminApiKey === "string" ? adminApiKey.trim() : "";
  if (typeof adminApiKey !== "string") {
    const prevRes = await auth
      .execute({
        sql: `SELECT value_json FROM setup_state WHERE key = 'ai_config' LIMIT 1`,
        args: [],
      })
      .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
    if (prevRes.rows[0]?.value_json) {
      try {
        const prev = JSON.parse(String(prevRes.rows[0].value_json)) as Record<string, unknown>;
        cleanAdmin = String(prev.adminApiKey || "").trim();
      } catch {
        cleanAdmin = "";
      }
    }
  }
  const now = new Date().toISOString();
  await auth.execute({
    sql: `INSERT INTO setup_state (key, value_json, updated_at)
          VALUES ('ai_config', ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [
      JSON.stringify({
        anthropicApiKey: cleanClient,
        clientApiKey: cleanClient,
        adminApiKey: cleanAdmin,
        model: "claude-haiku-5-5",
      }),
      now,
    ],
  });
}

export const VOICE_STT_CONFIG_KEY = "voice_stt_config";

export type VoiceSttProviderMode = "LOWEST_COST_FIRST";

export interface VoiceSttConfigStatus {
  providerMode: VoiceSttProviderMode;
  openaiConnected: boolean;
  openaiSource: "settings" | "env" | "none";
  openaiMasked: string;
  groqConnected: boolean;
  groqSource: "settings" | "env" | "none";
  groqMasked: string;
  openaiModel: string;
  groqModel: string;
  updatedAt: string | null;
  updatedByName: string | null;
}

export interface ResolvedVoiceSttConfig {
  providerMode: VoiceSttProviderMode;
  openaiApiKey: string;
  openaiSource: "settings" | "env" | "none";
  groqApiKey: string;
  groqSource: "settings" | "env" | "none";
  updatedAt: string | null;
  updatedByName: string | null;
}

interface StoredVoiceSttRow {
  openaiApiKey?: string;
  groqApiKey?: string;
  updatedAt?: string | null;
  updatedByName?: string | null;
}

function maskProviderKey(raw: string): string {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  if (clean.length <= 12) return `${clean.slice(0, 4)}...`;
  return `${clean.slice(0, 8)}...${clean.slice(-4)}`;
}

async function readStoredVoiceSttRow(): Promise<StoredVoiceSttRow> {
  try {
    await ensureDatabasesBootstrapped();
    const auth = getRawLibSqlClient("core_auth");
    const res = await auth.execute({
      sql: `SELECT value_json, updated_at FROM setup_state WHERE key = ? LIMIT 1`,
      args: [VOICE_STT_CONFIG_KEY],
    });
    const row = res.rows[0];
    if (!row?.value_json) return {};
    const parsed = JSON.parse(String(row.value_json)) as StoredVoiceSttRow;
    if (!parsed.updatedAt && row.updated_at) {
      parsed.updatedAt = String(row.updated_at);
    }
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export async function resolveVoiceSttConfig(): Promise<ResolvedVoiceSttConfig> {
  const stored = await readStoredVoiceSttRow();
  const dbOpenAi = String(stored.openaiApiKey || "").trim();
  const envOpenAi = String(process.env.OPENAI_API_KEY || "").trim();
  const openaiApiKey = dbOpenAi || envOpenAi;
  const openaiSource: "settings" | "env" | "none" = dbOpenAi
    ? "settings"
    : envOpenAi
    ? "env"
    : "none";

  const dbGroq = String(stored.groqApiKey || "").trim();
  const envGroq = String(process.env.GROQ_API_KEY || "").trim();
  const groqApiKey = dbGroq || envGroq;
  const groqSource: "settings" | "env" | "none" = dbGroq
    ? "settings"
    : envGroq
    ? "env"
    : "none";

  return {
    providerMode: "LOWEST_COST_FIRST",
    openaiApiKey,
    openaiSource,
    groqApiKey,
    groqSource,
    updatedAt: stored.updatedAt ? String(stored.updatedAt) : null,
    updatedByName: stored.updatedByName ? String(stored.updatedByName) : null,
  };
}

export async function getVoiceSttKeysStatus(): Promise<VoiceSttConfigStatus> {
  const cfg = await resolveVoiceSttConfig();
  return {
    providerMode: cfg.providerMode,
    openaiConnected: Boolean(cfg.openaiApiKey),
    openaiSource: cfg.openaiSource,
    openaiMasked: maskProviderKey(cfg.openaiApiKey),
    groqConnected: Boolean(cfg.groqApiKey),
    groqSource: cfg.groqSource,
    groqMasked: maskProviderKey(cfg.groqApiKey),
    openaiModel: "gpt-4o-mini-transcribe",
    groqModel: "whisper-large-v3-turbo",
    updatedAt: cfg.updatedAt,
    updatedByName: cfg.updatedByName,
  };
}

export async function saveVoiceSttConfig(input: {
  openaiApiKey?: string;
  groqApiKey?: string;
  clearOpenAiKey?: boolean;
  clearGroqKey?: boolean;
  updatedByName?: string;
}): Promise<
  | { ok: true; status: VoiceSttConfigStatus }
  | { ok: false; error: string; statusCode: number }
> {
  await ensureDatabasesBootstrapped();
  const prev = await readStoredVoiceSttRow();

  let nextOpenAi = String(prev.openaiApiKey || "").trim();
  if (input.clearOpenAiKey) {
    nextOpenAi = "";
  } else if (typeof input.openaiApiKey === "string" && input.openaiApiKey.trim()) {
    const clean = input.openaiApiKey.trim();
    if (/[\s\r\n\0]/.test(clean) || !clean.startsWith("sk-") || clean.length < 20) {
      return {
        ok: false,
        statusCode: 400,
        error: "OpenAI key must start with sk- and contain no spaces.",
      };
    }
    nextOpenAi = clean;
  }

  let nextGroq = String(prev.groqApiKey || "").trim();
  if (input.clearGroqKey) {
    nextGroq = "";
  } else if (typeof input.groqApiKey === "string" && input.groqApiKey.trim()) {
    const clean = input.groqApiKey.trim();
    if (/[\s\r\n\0]/.test(clean) || !clean.startsWith("gsk_") || clean.length < 20) {
      return {
        ok: false,
        statusCode: 400,
        error: "Groq key must start with gsk_ and contain no spaces.",
      };
    }
    nextGroq = clean;
  }

  const nowIso = new Date().toISOString();

  const auth = getRawLibSqlClient("core_auth");
  await auth.execute({
    sql: `INSERT INTO setup_state (key, value_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [
      VOICE_STT_CONFIG_KEY,
      JSON.stringify({
        providerMode: "LOWEST_COST_FIRST",
        openaiApiKey: nextOpenAi,
        groqApiKey: nextGroq,
        updatedAt: nowIso,
        updatedByName: String(input.updatedByName || "").trim() || null,
      }),
      nowIso,
    ],
  });

  const status = await getVoiceSttKeysStatus();
  return { ok: true, status };
}

/**
 * Hot atomic SQLite snapshot export for daily backups (including sister databases when present).
 */
export async function snapshotAllDatabasesToFolder(
  targetFolder: string,
  includeMainWebsiteDb = true
): Promise<{ files: { domain: string; filePath: string; sizeBytes: number }[]; totalBytes: number }> {
  if (!fs.existsSync(/*turbopackIgnore: true*/ targetFolder)) {
    fs.mkdirSync(targetFolder, { recursive: true });
  }

  const files: { domain: string; filePath: string; sizeBytes: number }[] = [];
  let totalBytes = 0;
  const pgUrl = resolvePostgresDatabaseUrl();

  if (pgUrl && !pgUrl.toLowerCase().startsWith("pglite://")) {
    const outFile = path.join(/*turbopackIgnore: true*/ targetFolder, "ccwhatsapp_postgres.dump");
    if (fs.existsSync(/*turbopackIgnore: true*/ outFile)) fs.unlinkSync(/*turbopackIgnore: true*/ outFile);
    const execFileAsync = promisify(execFile);
    const parsedPg = new URL(pgUrl);
    const pgHost = parsedPg.hostname || "127.0.0.1";
    const pgPort = parsedPg.port || "5432";
    const pgUser = decodeURIComponent(parsedPg.username || "postgres");
    const pgPass = decodeURIComponent(parsedPg.password || "");
    const pgDb = decodeURIComponent((parsedPg.pathname || "/postgres").replace(/^\/+/, "") || "postgres");
    const pgSsl = parsedPg.searchParams.get("sslmode") || "";
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...(pgPass ? { PGPASSWORD: pgPass } : {}),
      ...(pgSsl ? { PGSSLMODE: pgSsl } : {}),
    };
    await execFileAsync(
      "pg_dump",
      ["-Fc", "-h", pgHost, "-p", pgPort, "-U", pgUser, "-d", pgDb, "-f", outFile],
      { timeout: 120_000, env: childEnv }
    );
    const stat = fs.statSync(/*turbopackIgnore: true*/ outFile);
    files.push({
      domain: "postgres_all_schemas",
      filePath: outFile,
      sizeBytes: stat.size,
    });
    totalBytes += stat.size;
  } else if (pgUrl && pgUrl.toLowerCase().startsWith("pglite://")) {
    const rawDataDir = pgUrl.slice("pglite://".length).trim();
    if (!rawDataDir || rawDataDir.toLowerCase() === "memory") {
      throw new Error("In-memory pglite://memory databases cannot be snapshotted to disk.");
    }
    const resolvedDir = path.resolve(/*turbopackIgnore: true*/ rawDataDir);
    if (!fs.existsSync(/*turbopackIgnore: true*/ resolvedDir)) {
      throw new Error(`PGlite data directory not found: ${resolvedDir}`);
    }
    const outDir = path.join(/*turbopackIgnore: true*/ targetFolder, "ccwhatsapp_pglite_data");
    if (fs.existsSync(/*turbopackIgnore: true*/ outDir)) {
      fs.rmSync(/*turbopackIgnore: true*/ outDir, { recursive: true, force: true });
    }
    fs.cpSync(/*turbopackIgnore: true*/ resolvedDir, outDir, { recursive: true, force: true });
    let dirSize = 0;
    const walkSize = (dir: string) => {
      for (const entry of fs.readdirSync(/*turbopackIgnore: true*/ dir, { withFileTypes: true })) {
        const p = path.join(/*turbopackIgnore: true*/ dir, entry.name);
        if (entry.isDirectory()) walkSize(p);
        else dirSize += fs.statSync(/*turbopackIgnore: true*/ p).size;
      }
    };
    walkSize(outDir);
    files.push({
      domain: "pglite_data_dir",
      filePath: outDir,
      sizeBytes: dirSize,
    });
    totalBytes += dirSize;
  } else {
    for (const domain of Object.keys(DATABASE_FILES) as DatabaseDomain[]) {
      const client = getRawLibSqlClient(domain);
      const outFile = path.join(/*turbopackIgnore: true*/ targetFolder, DATABASE_FILES[domain]);
      if (fs.existsSync(/*turbopackIgnore: true*/ outFile)) fs.unlinkSync(/*turbopackIgnore: true*/ outFile);
      const escapedPath = outFile.replace(/\\/g, "/").replace(/'/g, "''");
      await client.execute(`VACUUM INTO '${escapedPath}'`);
      const stat = fs.statSync(/*turbopackIgnore: true*/ outFile);
      files.push({ domain, filePath: outFile, sizeBytes: stat.size });
      totalBytes += stat.size;
    }
  }

  if (includeMainWebsiteDb) {
    const mainDbPath = resolveMainWebsiteDbPath();
    if (mainDbPath && fs.existsSync(/*turbopackIgnore: true*/ mainDbPath)) {
      const mainClient = getMainCatalogClient();
      const outMain = path.join(/*turbopackIgnore: true*/ targetFolder, "classicconcepts_website.db");
      if (fs.existsSync(/*turbopackIgnore: true*/ outMain)) fs.unlinkSync(/*turbopackIgnore: true*/ outMain);
      if (mainClient) {
        const escapedMain = outMain.replace(/\\/g, "/").replace(/'/g, "''");
        await mainClient.execute(`VACUUM INTO '${escapedMain}'`);
      } else {
        fs.copyFileSync(/*turbopackIgnore: true*/ mainDbPath, /*turbopackIgnore: true*/ outMain);
      }
      const stat = fs.statSync(/*turbopackIgnore: true*/ outMain);
      files.push({
        domain: "classicconcepts_website",
        filePath: outMain,
        sizeBytes: stat.size,
      });
      totalBytes += stat.size;
    }

    const edgeDbPath = resolveClassicEdgeDbPath();
    if (edgeDbPath && fs.existsSync(/*turbopackIgnore: true*/ edgeDbPath)) {
      const edgeClient = getClassicEdgeClient();
      const outEdge = path.join(/*turbopackIgnore: true*/ targetFolder, "classicedge53_machines.db");
      if (fs.existsSync(/*turbopackIgnore: true*/ outEdge)) fs.unlinkSync(/*turbopackIgnore: true*/ outEdge);
      if (edgeClient) {
        const escapedEdge = outEdge.replace(/\\/g, "/").replace(/'/g, "''");
        await edgeClient.execute(`VACUUM INTO '${escapedEdge}'`);
      } else {
        fs.copyFileSync(/*turbopackIgnore: true*/ edgeDbPath, /*turbopackIgnore: true*/ outEdge);
      }
      const stat = fs.statSync(/*turbopackIgnore: true*/ outEdge);
      files.push({
        domain: "classicedge53_machines",
        filePath: outEdge,
        sizeBytes: stat.size,
      });
      totalBytes += stat.size;
    }
  }

  return { files, totalBytes };
}

export async function getMultiDatabaseDiagnostics(): Promise<
  {
    domain: DatabaseDomain;
    fileName: string;
    description: string;
    sizeBytes: number;
    tablesCount: number;
    totalRows: number;
  }[]
> {
  const results = [];
  const pgActive = isPostgresDatabaseActive();

  for (const domain of Object.keys(DATABASE_FILES) as DatabaseDomain[]) {
    const client = getRawLibSqlClient(domain);

    if (pgActive) {
      const tblRes = await client.execute({
        sql: `SELECT table_name AS name
              FROM information_schema.tables
              WHERE table_schema = ? AND table_type = 'BASE TABLE'
              ORDER BY table_name`,
        args: [domain],
      });
      let totalRows = 0;
      for (const row of tblRes.rows) {
        const tblName = String(row.name);
        const cntRes = await client.execute(`SELECT COUNT(*) AS cnt FROM "${tblName}"`);
        totalRows += Number(cntRes.rows[0]?.cnt ?? 0);
      }
      let sizeBytes = 0;
      try {
        const sizeRes = await client.execute({
          sql: `SELECT COALESCE(SUM(pg_total_relation_size(quote_ident(table_schema) || '.' || quote_ident(table_name))), 0) AS sz
                FROM information_schema.tables
                WHERE table_schema = ? AND table_type = 'BASE TABLE'`,
          args: [domain],
        });
        sizeBytes = Number(sizeRes.rows[0]?.sz ?? 0);
      } catch {
        sizeBytes = 0;
      }
      results.push({
        domain,
        fileName: `postgres://${domain}`,
        description: DATABASE_DESCRIPTIONS[domain],
        sizeBytes,
        tablesCount: tblRes.rows.length,
        totalRows,
      });
      continue;
    }

    const filePath = getDatabaseFilePath(domain);
    const sizeBytes = fs.existsSync(/*turbopackIgnore: true*/ filePath) ? fs.statSync(/*turbopackIgnore: true*/ filePath).size : 0;

    const tblRes = await client.execute(
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`
    );
    let totalRows = 0;
    for (const row of tblRes.rows) {
      const tblName = String(row.name);
      const cntRes = await client.execute(`SELECT COUNT(*) as cnt FROM "${tblName}"`);
      totalRows += Number(cntRes.rows[0]?.cnt ?? 0);
    }

    results.push({
      domain,
      fileName: DATABASE_FILES[domain],
      description: DATABASE_DESCRIPTIONS[domain],
      sizeBytes,
      tablesCount: tblRes.rows.length,
      totalRows,
    });
  }
  return results;
}
