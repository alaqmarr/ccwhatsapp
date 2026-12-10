import fs from "node:fs";
import path from "node:path";
import { migrateSqliteDataDirToPostgres } from "@cc/database";

function loadRootEnvFiles(): void {
  const rootDir = path.resolve(__dirname, "..");
  const files =
    process.env.NODE_ENV === "production"
      ? [".env.production.local", ".env.production", ".env.local", ".env"]
      : [".env.local", ".env", ".env.production"];

  for (const name of files) {
    const fullPath = path.join(rootDir, name);
    if (!fs.existsSync(fullPath)) continue;
    try {
      const content = fs.readFileSync(fullPath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eqIdx = line.indexOf("=");
        if (eqIdx <= 0) continue;
        const key = line
          .slice(0, eqIdx)
          .replace(/^export\s+/, "")
          .trim();
        if (!key || process.env[key] !== undefined) continue;
        let val = line.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        process.env[key] = val;
      }
    } catch {
      // Ignore unreadable env file
    }
  }
}

async function main(): Promise<void> {
  loadRootEnvFiles();
  const force = process.argv.includes("--force");

  const result = await migrateSqliteDataDirToPostgres({ force });
  if (result.status === "SKIPPED_NO_PG") {
    console.log("[PG-MIGRATE] DATABASE_URL is not configured for PostgreSQL; skipping.");
    return;
  }
  if (result.status === "ALREADY_COMPLETED") {
    console.log(
      `[PG-MIGRATE] One-time migration already completed (${result.sentinelPath || "sentinel"}). Skipping.`
    );
    return;
  }

  console.log(
    `[PG-MIGRATE] Successfully migrated ${result.totalRowsCopied} rows across ${result.totalTables} tables with 100% count parity.`
  );
  for (const item of result.tables) {
    if (item.sqliteCount > 0) {
      console.log(
        `  - ${item.domain}.${item.table}: sqlite=${item.sqliteCount} -> postgres=${item.pgCount}`
      );
    }
  }
}

main().catch((err) => {
  console.error("[PG-MIGRATE] Migration failed:", err);
  process.exit(1);
});
