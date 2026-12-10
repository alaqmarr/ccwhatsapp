const fs = require("fs");
const path = require("path");

/**
 * Reads all environment variables from root .env files in priority order
 * so pasting .env.production in the repository root configures PM2 & Next.js cleanly.
 */
function loadDotEnvMap() {
  const merged = {};
  const files = [
    ".env",
    ".env.production",
    ".env.local",
    ".env.production.local",
  ];

  for (const file of files) {
    const fullPath = path.join(__dirname, file);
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
        if (!key) continue;
        let val = line.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        merged[key] = val;
      }
    } catch {
      // Ignore unreadable env files
    }
  }
  return merged;
}

const dotEnv = loadDotEnvMap();
const port =
  Number(dotEnv.PORT) || Number(process.env.PORT) || Number(process.env.APP_PORT) || 3007;
const redisUrl =
  dotEnv.REDIS_URL || process.env.REDIS_URL || "redis://127.0.0.1:6379/1";
const redisMaxBytes =
  dotEnv.REDIS_MAXMEMORY_BYTES || process.env.REDIS_MAXMEMORY_BYTES || "104857600";
const webInstances = Math.max(
  1,
  Number(dotEnv.WEB_INSTANCES || process.env.WEB_INSTANCES) || 1
);
const goApiPort =
  Number(dotEnv.GO_API_PORT) || Number(process.env.GO_API_PORT) || 3070;
const goApiHost =
  dotEnv.GO_API_HOST || process.env.GO_API_HOST || "127.0.0.1";
const databaseUrl = String(dotEnv.DATABASE_URL || process.env.DATABASE_URL || "").trim();
const isPostgresUrl = /^(postgres|postgresql):\/\//i.test(databaseUrl);
const goApiBinary = path.join(
  __dirname,
  "bin",
  process.platform === "win32" ? "ccwhatsapp-go-api.exe" : "ccwhatsapp-go-api"
);
const goApiEnabled =
  String(dotEnv.DISABLE_GO_API || process.env.DISABLE_GO_API || "0") !== "1" &&
  isPostgresUrl &&
  fs.existsSync(goApiBinary);

const sharedAppUrl =
  !dotEnv.APP_URL || dotEnv.APP_URL === "https://whatsapp.ccapl.cc"
    ? "https://chat.ccapl.cc"
    : dotEnv.APP_URL;
const sharedPublicAppUrl =
  !dotEnv.NEXT_PUBLIC_APP_URL || dotEnv.NEXT_PUBLIC_APP_URL === "https://whatsapp.ccapl.cc"
    ? "https://chat.ccapl.cc"
    : dotEnv.NEXT_PUBLIC_APP_URL;

module.exports = {
  apps: [
    {
      name: "ccwhatsapp",
      cwd: path.join(__dirname, "apps", "web"),
      script: path.join(__dirname, "node_modules", "next", "dist", "bin", "next"),
      args: `start -p ${port}`,
      instances: webInstances,
      exec_mode: webInstances > 1 ? "cluster" : "fork",
      // Proactive V8 heap ceiling & graceful auto-restart to prevent Linux OOM 502s
      node_args: "--max-old-space-size=768",
      max_memory_restart: "900M",
      exp_backoff_restart_delay: 100,
      kill_timeout: 5000,
      autorestart: true,
      out_file: path.join(__dirname, "logs", "ccwhatsapp-out.log"),
      error_file: path.join(__dirname, "logs", "ccwhatsapp-error.log"),
      merge_logs: true,
      time: true,
      env: {
        ...dotEnv,
        NODE_ENV: "production",
        PORT: String(port),
        CCWHATSAPP_ROOT: __dirname,
        APP_URL: sharedAppUrl,
        NEXT_PUBLIC_APP_URL: sharedPublicAppUrl,
        TRACKING_PUBLIC_ORIGIN: dotEnv.TRACKING_PUBLIC_ORIGIN || "https://track.ccapl.cc",
        SEED_DEMO_DATA: dotEnv.SEED_DEMO_DATA || "0",
        REDIS_URL: redisUrl,
        REDIS_MAXMEMORY_BYTES: String(redisMaxBytes),
        // Split architecture: web handles HTTP/SSE while ccwhatsapp-worker handles background loops
        WORKER_ROLE: dotEnv.WORKER_ROLE || "web",
        DISABLE_IN_PROCESS_WORKERS: dotEnv.DISABLE_IN_PROCESS_WORKERS || "1",
        WEBHOOK_ASYNC_RECEIPTS: dotEnv.WEBHOOK_ASYNC_RECEIPTS || "1",
      },
    },
    {
      name: "ccwhatsapp-worker",
      cwd: __dirname,
      script: path.join(__dirname, "node_modules", "tsx", "dist", "cli.mjs"),
      args: path.join(__dirname, "scripts", "worker-runner.ts"),
      instances: 1,
      exec_mode: "fork",
      node_args: "--max-old-space-size=512",
      max_memory_restart: "640M",
      exp_backoff_restart_delay: 200,
      kill_timeout: 5000,
      autorestart: true,
      out_file: path.join(__dirname, "logs", "ccwhatsapp-worker-out.log"),
      error_file: path.join(__dirname, "logs", "ccwhatsapp-worker-error.log"),
      merge_logs: true,
      time: true,
      env: {
        ...dotEnv,
        NODE_ENV: "production",
        CCWHATSAPP_ROOT: __dirname,
        APP_URL: sharedAppUrl,
        NEXT_PUBLIC_APP_URL: sharedPublicAppUrl,
        TRACKING_PUBLIC_ORIGIN: dotEnv.TRACKING_PUBLIC_ORIGIN || "https://track.ccapl.cc",
        SEED_DEMO_DATA: dotEnv.SEED_DEMO_DATA || "0",
        REDIS_URL: redisUrl,
        REDIS_MAXMEMORY_BYTES: String(redisMaxBytes),
        WORKER_ROLE: "runner",
        DISABLE_IN_PROCESS_WORKERS: "0",
      },
    },
    ...(goApiEnabled
      ? [
          {
            name: "ccwhatsapp-go-api",
            cwd: __dirname,
            script: goApiBinary,
            instances: 1,
            exec_mode: "fork",
            max_memory_restart: "256M",
            exp_backoff_restart_delay: 200,
            kill_timeout: 5000,
            autorestart: true,
            out_file: path.join(__dirname, "logs", "ccwhatsapp-go-api-out.log"),
            error_file: path.join(__dirname, "logs", "ccwhatsapp-go-api-error.log"),
            merge_logs: true,
            time: true,
            env: {
              ...dotEnv,
              CCWHATSAPP_ROOT: __dirname,
              GO_API_HOST: goApiHost,
              GO_API_PORT: String(goApiPort),
              NEXT_UPSTREAM_URL: `http://127.0.0.1:${port}`,
              REDIS_URL: redisUrl,
              WEBHOOK_ASYNC_RECEIPTS: dotEnv.WEBHOOK_ASYNC_RECEIPTS || "1",
            },
          },
        ]
      : []),
  ],
};
