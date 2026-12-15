import fs from "node:fs";
import path from "node:path";
import { ensureDatabasesBootstrapped } from "@cc/database";
import {
  ensureBackgroundWorkersRunning,
  gracefulShutdownBackgroundWorkers,
} from "@cc/workers";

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

  // Dedicated runner mode: always enable background workers in this process
  process.env.WORKER_ROLE = "runner";
  process.env.DISABLE_IN_PROCESS_WORKERS = "0";

  await ensureDatabasesBootstrapped();
  ensureBackgroundWorkersRunning();

  console.log(`[ccwhatsapp-worker] Online (PID ${process.pid})`);

  // Keep event loop alive cleanly because worker intervals call .unref()
  const keepAlive = setInterval(() => {
    // Heartbeat guard interval
  }, 60_000);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[ccwhatsapp-worker] Received ${signal}, draining active work...`);
    clearInterval(keepAlive);
    try {
      await gracefulShutdownBackgroundWorkers(4000);
    } catch {
      // Ignore shutdown drain error
    }
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("[ccwhatsapp-worker] Fatal startup error:", err);
  process.exit(1);
});
