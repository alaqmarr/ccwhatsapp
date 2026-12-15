#!/usr/bin/env bash
{
set -e

APP_NAME="ccwhatsapp"
WORKER_APP_NAME="ccwhatsapp-worker"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

read_repo_env_value() {
  local target_key="$1"
  node -e '
    const fs = require("fs");
    const path = require("path");
    const root = process.argv[1];
    const keyName = process.argv[2];
    for (const f of [".env.production.local", ".env.production", ".env.local", ".env"]) {
      const p = path.join(root, f);
      if (!fs.existsSync(p)) continue;
      for (const raw of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const k = line.slice(0, eq).replace(/^export\s+/, "").trim();
        if (k !== keyName) continue;
        let v = line.slice(eq + 1).trim();
        if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("'\''") && v.endsWith("'\''"))) v = v.slice(1, -1);
        if (v) { process.stdout.write(v); process.exit(0); }
      }
    }
  ' "$SCRIPT_DIR" "$target_key"
}

parse_pg_uri_json() {
  node -e '
    const raw = process.argv[1] || "";
    const safeDecode = (s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    };
    const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/:/g, "\\:");
    let host = "";
    let port = "5432";
    let db = "postgres";
    let user = "postgres";
    let pass = "";
    let ssl = "";
    let sockHost = "";
    let parsed = false;

    try {
      const u = new URL(raw);
      host = u.hostname || "";
      port = u.port || "5432";
      db = safeDecode((u.pathname || "/postgres").replace(/^\/+/, "") || "postgres");
      user = safeDecode(u.username || "postgres");
      pass = safeDecode(u.password || "");
      ssl = u.searchParams.get("sslmode") || "";
      sockHost = u.searchParams.get("host") || "";
      parsed = Boolean(host || sockHost);
    } catch {
      const m = raw.match(/^postgres(?:ql)?:\/\/([^:\/?#]+)(?::(.*))?@([^\/@?#]*)\/([^?#]+)(?:\?(.*))?$/i);
      if (m) {
        user = safeDecode(m[1] || "postgres");
        pass = safeDecode(m[2] || "");
        const hp = m[3] || "";
        const lastColon = hp.lastIndexOf(":");
        if (lastColon > 0 && /^\d+$/.test(hp.slice(lastColon + 1))) {
          host = hp.slice(0, lastColon);
          port = hp.slice(lastColon + 1);
        } else {
          host = hp;
        }
        db = safeDecode(m[4] || "postgres");
        const qs = m[5] || "";
        for (const pair of qs.split("&")) {
          const eq = pair.indexOf("=");
          if (eq <= 0) continue;
          const k = safeDecode(pair.slice(0, eq));
          const v = safeDecode(pair.slice(eq + 1));
          if (k === "sslmode") ssl = v;
          if (k === "host") sockHost = v;
        }
        parsed = Boolean(host || sockHost);
      }
    }

    if (!parsed) process.exit(2);
    const effectiveHost = sockHost || host || "127.0.0.1";
    const lines = [
      `${esc(effectiveHost)}:${port}:${esc(db)}:${esc(user)}:${esc(pass)}`,
      `*:${port}:${esc(db)}:${esc(user)}:${esc(pass)}`,
    ];
    console.log(JSON.stringify({
      host: effectiveHost,
      port,
      db,
      user,
      ssl,
      pgpass: lines.join("\n"),
    }));
  ' "$1" 2>/dev/null || true
}

run_pg_tool_safe() {
  local tool="$1"
  local pg_url="$2"
  shift 2
  local meta
  meta="$(parse_pg_uri_json "$pg_url")"
  if [ -n "$meta" ]; then
    local pg_host pg_port pg_db pg_user pg_ssl tmp_pgpass rc
    pg_host="$(node -e 'console.log(JSON.parse(process.argv[1]).host)' "$meta")"
    pg_port="$(node -e 'console.log(JSON.parse(process.argv[1]).port)' "$meta")"
    pg_db="$(node -e 'console.log(JSON.parse(process.argv[1]).db)' "$meta")"
    pg_user="$(node -e 'console.log(JSON.parse(process.argv[1]).user)' "$meta")"
    pg_ssl="$(node -e 'console.log(JSON.parse(process.argv[1]).ssl)' "$meta")"
    tmp_pgpass="$(mktemp)"
    chmod 600 "$tmp_pgpass"
    node -e 'process.stdout.write(JSON.parse(process.argv[1]).pgpass + "\n")' "$meta" > "$tmp_pgpass"
    rc=0
    if [ -n "$pg_ssl" ]; then
      PGPASSFILE="$tmp_pgpass" PGSSLMODE="$pg_ssl" "$tool" -h "$pg_host" -p "$pg_port" -U "$pg_user" -d "$pg_db" "$@" || rc=$?
    else
      PGPASSFILE="$tmp_pgpass" "$tool" -h "$pg_host" -p "$pg_port" -U "$pg_user" -d "$pg_db" "$@" || rc=$?
    fi
    rm -f "$tmp_pgpass"
    if [ "$rc" -eq 0 ]; then
      return 0
    fi
  fi
  PGDATABASE="$pg_url" "$tool" "$@"
}

echo "=========================================================="
echo "Classic Concepts WhatsApp Desk - Reset ALL 7 Databases"
echo "Target Folder: ${SCRIPT_DIR}/data"
echo "=========================================================="

mkdir -p data backups logs

# 1. Stop PM2 web & worker processes cleanly before resetting data
if command -v pm2 >/dev/null 2>&1; then
  if pm2 describe "${APP_NAME}" >/dev/null 2>&1; then
    echo "[1/6] Stopping PM2 process '${APP_NAME}'..."
    pm2 stop "${APP_NAME}" || true
  fi
  if pm2 describe "${WORKER_APP_NAME}" >/dev/null 2>&1; then
    echo "[1/6] Stopping PM2 process '${WORKER_APP_NAME}'..."
    pm2 stop "${WORKER_APP_NAME}" || true
  fi
else
  echo "[1/6] PM2 is not running; continuing..."
fi

DB_URL_VAL="$(read_repo_env_value "DATABASE_URL" || true)"
IS_POSTGRES=0
case "${DB_URL_VAL,,}" in
  postgres://*|postgresql://*) IS_POSTGRES=1 ;;
esac

# 2. Archive previous database before reset
if [ "$IS_POSTGRES" -eq 1 ] && command -v pg_dump >/dev/null 2>&1; then
  PG_RESET_DUMP="backups/pre-reset-pg-$(date +%Y%m%d_%H%M%S).dump"
  run_pg_tool_safe pg_dump "$DB_URL_VAL" -Fc -f "$PG_RESET_DUMP"
  echo "[2/6] Archived PostgreSQL database to ${PG_RESET_DUMP}"
elif compgen -G "data/*.db" >/dev/null 2>&1; then
  ARCHIVE_DIR="backups/pre-reset-$(date +%Y%m%d_%H%M%S)"
  mkdir -p "$ARCHIVE_DIR"
  cp -f data/*.db "$ARCHIVE_DIR/" 2>/dev/null || true
  echo "[2/6] Archived old database files to ${ARCHIVE_DIR}"
else
  echo "[2/6] No previous data/*.db files found to archive."
fi

# 3. Reset PostgreSQL schemas (when PostgreSQL is active) and clean SQLite files
if [ "$IS_POSTGRES" -eq 1 ] && command -v psql >/dev/null 2>&1; then
  echo "[3/6] Resetting all 7 PostgreSQL schemas (core_auth, conversations, contacts, crm_orders, marketing, billing_ops, queue_jobs)..."
  run_pg_tool_safe psql "$DB_URL_VAL" -v ON_ERROR_STOP=1 -c "
    DROP SCHEMA IF EXISTS core_auth, conversations, contacts, crm_orders, marketing, billing_ops, queue_jobs CASCADE;
    CREATE SCHEMA core_auth;
    CREATE SCHEMA conversations;
    CREATE SCHEMA contacts;
    CREATE SCHEMA crm_orders;
    CREATE SCHEMA marketing;
    CREATE SCHEMA billing_ops;
    CREATE SCHEMA queue_jobs;
  "
else
  echo "[3/6] Deleting all SQLite databases in ./data (core_auth, conversations, contacts, crm_orders, marketing, billing_ops, queue_jobs)..."
fi
rm -f data/*.db data/*.db-wal data/*.db-shm data/*.db-journal

# 4. Flush configured Redis cache DB (from REDIS_URL or default DB /1)
REDIS_URL_VAL="$(read_repo_env_value "REDIS_URL" || true)"
if [ -z "$REDIS_URL_VAL" ]; then
  REDIS_URL_VAL="redis://127.0.0.1:6379/1"
fi
if command -v redis-cli >/dev/null 2>&1; then
  REDIS_META="$(node -e '
    const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
    const u = new URL(process.argv[1]);
    const host = u.hostname || "127.0.0.1";
    const port = u.port || "6379";
    const dbMatch = (u.pathname || "/1").match(/(\d+)/);
    const db = dbMatch ? dbMatch[1] : "1";
    const pass = safeDecode(u.password || "");
    console.log(JSON.stringify({ host, port, db, pass }));
  ' "$REDIS_URL_VAL" 2>/dev/null || true)"
  if [ -n "$REDIS_META" ]; then
    R_HOST="$(node -e 'console.log(JSON.parse(process.argv[1]).host)' "$REDIS_META")"
    R_PORT="$(node -e 'console.log(JSON.parse(process.argv[1]).port)' "$REDIS_META")"
    R_DB="$(node -e 'console.log(JSON.parse(process.argv[1]).db)' "$REDIS_META")"
    R_PASS="$(node -e 'console.log(JSON.parse(process.argv[1]).pass)' "$REDIS_META")"
    if REDISCLI_AUTH="$R_PASS" redis-cli -h "$R_HOST" -p "$R_PORT" --no-auth-warning ping >/dev/null 2>&1; then
      echo "[4/6] Flushing Redis cache DB /${R_DB}..."
      REDISCLI_AUTH="$R_PASS" redis-cli -h "$R_HOST" -p "$R_PORT" -n "$R_DB" --no-auth-warning FLUSHDB >/dev/null 2>&1 || true
    else
      echo "[4/6] Redis not reachable at ${R_HOST}:${R_PORT}; skipping flush."
    fi
  fi
else
  echo "[4/6] Redis CLI not active; skipping Redis flush."
fi

# 5. Re-initialize fresh production schemas with ZERO dummy data (SEED_DEMO_DATA=0)
load_dotenv_file_safe() {
  local env_file="$1"
  [ -f "$env_file" ] || return 0
  local kv k v
  while IFS= read -r kv; do
    [ -n "$kv" ] || continue
    k="${kv%%=*}"
    v="${kv#*=}"
    export "${k}=${v}"
  done < <(node -e '
    const fs = require("fs");
    for (const raw of fs.readFileSync(process.argv[1], "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const k = line.slice(0, eq).replace(/^export\s+/, "").trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
      let v = line.slice(eq + 1).trim();
      if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("\x27") && v.endsWith("\x27"))) v = v.slice(1, -1);
      process.stdout.write(`${k}=${v.replace(/\r?\n/g, " ")}\n`);
    }
  ' "$env_file" 2>/dev/null || true)
}

if [ -f "node_modules/.bin/tsx" ]; then
  echo "[5/6] Bootstrapping fresh empty schemas across all 7 databases (SEED_DEMO_DATA=0)..."
  load_dotenv_file_safe ".env"
  load_dotenv_file_safe ".env.production"
  load_dotenv_file_safe ".env.production.local"
  SEED_DEMO_DATA=0 ./node_modules/.bin/tsx -e '
    import { ensureDatabasesBootstrapped, getRawLibSqlClient } from "./packages/database/src/index.ts";
    (async () => {
      await ensureDatabasesBootstrapped();
      const checks = [
        ["core_auth.db -> users", getRawLibSqlClient("core_auth"), "SELECT COUNT(*) AS c FROM users"],
        ["conversations.db -> conversations", getRawLibSqlClient("conversations"), "SELECT COUNT(*) AS c FROM conversations"],
        ["conversations.db -> messages", getRawLibSqlClient("conversations"), "SELECT COUNT(*) AS c FROM messages"],
        ["contacts.db -> contacts", getRawLibSqlClient("contacts"), "SELECT COUNT(*) AS c FROM contacts"],
        ["crm_orders.db -> customers", getRawLibSqlClient("crm_orders"), "SELECT COUNT(*) AS c FROM customers"],
        ["crm_orders.db -> customer_orders", getRawLibSqlClient("crm_orders"), "SELECT COUNT(*) AS c FROM customer_orders"],
        ["crm_orders.db -> order_trackings", getRawLibSqlClient("crm_orders"), "SELECT COUNT(*) AS c FROM order_trackings"],
        ["marketing.db -> broadcasts", getRawLibSqlClient("marketing"), "SELECT COUNT(*) AS c FROM broadcasts"],
        ["billing_ops.db -> message_billing_ledger", getRawLibSqlClient("billing_ops"), "SELECT COUNT(*) AS c FROM message_billing_ledger"],
        ["queue_jobs.db -> jobs", getRawLibSqlClient("queue_jobs"), "SELECT COUNT(*) AS c FROM jobs"],
      ] as const;
      for (const [label, client, sql] of checks) {
        const res = await client.execute(sql);
        console.log(`      -> ${label}: ${Number(res.rows[0]?.c || 0)} rows`);
      }
    })().catch((err) => { console.error(err); process.exit(1); });
  '
else
  echo "[5/6] Clean schemas will initialize automatically when '${APP_NAME}' starts."
fi

# 6. Rebuild / Restart PM2 if Next.js build exists
if command -v pm2 >/dev/null 2>&1 && [ -f "apps/web/.next/BUILD_ID" ]; then
  echo "[6/6] Restarting PM2 process '${APP_NAME}' with clean databases..."
  if pm2 describe "${APP_NAME}" >/dev/null 2>&1; then
    pm2 delete "${APP_NAME}" || true
  fi
  SEED_DEMO_DATA=0 pm2 start ecosystem.config.cjs --update-env
  pm2 save
else
  echo "[6/6] Databases reset complete. Run 'bash update.sh' to build and start PM2."
fi

echo "=========================================================="
echo "ALL 7 DATABASES RESET COMPLETE (0 DUMMY RECORDS)"
echo "Next step: Open https://chat.ccapl.cc/setup to create"
echo "your real DEV owner account."
echo "=========================================================="
exit 0
}
