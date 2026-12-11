#!/usr/bin/env bash
set -euo pipefail

# Verifies PostgreSQL backup restore integrity using a temporary database and
# reports top slow queries when pg_stat_statements is enabled.

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

read_repo_env_value() {
  local target_key="$1"
  node -e '
    const fs = require("fs");
    const path = require("path");
    const root = process.argv[1];
    const keyName = process.argv[2];
    if (process.env[keyName]) {
      process.stdout.write(process.env[keyName]);
      process.exit(0);
    }
    const files = [
      ".env.production.local",
      ".env.production",
      ".env.local",
      ".env",
      "apps/web/.env.production.local",
      "apps/web/.env.production",
      "apps/web/.env.local",
      "apps/web/.env",
    ];
    for (const f of files) {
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
        if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("\x27") && v.endsWith("\x27"))) {
          v = v.slice(1, -1);
        }
        if (v) {
          process.stdout.write(v);
          process.exit(0);
        }
      }
    }
  ' "$APP_DIR" "$target_key"
}

DATABASE_URL="$(read_repo_env_value "DATABASE_URL" || true)"

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is not set in environment or any .env* file."
  exit 1
fi

case "${DATABASE_URL,,}" in
  postgres://*|postgresql://*) ;;
  *)
    echo "ERROR: DATABASE_URL must start with postgres:// or postgresql://."
    exit 1
    ;;
esac

if ! command -v pg_dump >/dev/null 2>&1 || ! command -v pg_restore >/dev/null 2>&1 || ! command -v psql >/dev/null 2>&1; then
  echo "ERROR: pg_dump, pg_restore, and psql must be installed on this server."
  exit 1
fi

TEST_DB="ccwhatsapp_restore_check_$(date +%s)"

{
  IFS= read -r LIVE_DB_URL
  IFS= read -r BASE_ADMIN_URL
  IFS= read -r TEST_DB_URL
  IFS= read -r PG_USER
  IFS= read -r PG_DB_NAME
} < <(
  node -e '
    const rawUrl = process.argv[1];
    const testDb = process.argv[2];

    function parsePgUrl(input) {
      const m = input.match(/^(postgres(?:ql)?:\/\/)(.*)$/i);
      if (!m) throw new Error("Unsupported PostgreSQL URL scheme");
      const scheme = m[1].toLowerCase();
      const rest = m[2];
      const atIdx = rest.lastIndexOf("@");
      let normalized = input;
      if (atIdx !== -1) {
        const userInfo = rest.slice(0, atIdx);
        const hostAndPath = rest.slice(atIdx + 1);
        const colonIdx = userInfo.indexOf(":");
        if (colonIdx !== -1) {
          const rawUser = userInfo.slice(0, colonIdx);
          const rawPass = userInfo.slice(colonIdx + 1);
          const safeUser = encodeURIComponent(decodeSafe(rawUser));
          const safePass = encodeURIComponent(decodeSafe(rawPass));
          const hostFixed = hostAndPath.startsWith("/") ? "127.0.0.1" + hostAndPath : hostAndPath;
          normalized = scheme + safeUser + ":" + safePass + "@" + hostFixed;
        } else {
          const safeUser = encodeURIComponent(decodeSafe(userInfo));
          const hostFixed = hostAndPath.startsWith("/") ? "127.0.0.1" + hostAndPath : hostAndPath;
          normalized = scheme + safeUser + "@" + hostFixed;
        }
      }
      const u = new URL(normalized);
      if (u.password) {
        if (!u.hostname) u.hostname = "127.0.0.1";
        const sockHost = u.searchParams.get("host");
        if (sockHost && sockHost.startsWith("/")) {
          u.searchParams.delete("host");
        }
      }
      return u;
    }

    function decodeSafe(val) {
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }

    const u = parsePgUrl(rawUrl);
    const pgUser = decodeSafe(u.username || "postgres");
    const dbName = decodeSafe((u.pathname || "/postgres").replace(/^\/+/, "")) || "postgres";

    const liveUrl = new URL(u.toString());
    const adminUrl = new URL(u.toString());
    adminUrl.pathname = "/postgres";
    const testUrl = new URL(u.toString());
    testUrl.pathname = "/" + testDb;

    process.stdout.write(liveUrl.toString() + "\n");
    process.stdout.write(adminUrl.toString() + "\n");
    process.stdout.write(testUrl.toString() + "\n");
    process.stdout.write(pgUser + "\n");
    process.stdout.write(dbName + "\n");
  ' "$DATABASE_URL" "$TEST_DB"
)

echo "[1/3] Checking pg_stat_statements slow-query extension..."
HAS_STAT_EXT="$(psql "$LIVE_DB_URL" -Atqc "SELECT COUNT(*) FROM pg_available_extensions WHERE name = 'pg_stat_statements';" 2>/dev/null || echo "0")"
if [ "$HAS_STAT_EXT" = "1" ]; then
  PRELOAD_LIBS="$(psql "$LIVE_DB_URL" -Atqc "SHOW shared_preload_libraries;" 2>/dev/null || echo "")"
  if printf '%s' "$PRELOAD_LIBS" | grep -q "pg_stat_statements"; then
    if ! psql "$LIVE_DB_URL" -Atqc "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;" >/dev/null 2>&1; then
      sudo -n -u postgres psql -d "$PG_DB_NAME" -Atqc "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;" >/dev/null 2>&1 || \
        sudo -u postgres psql -d "$PG_DB_NAME" -Atqc "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;" >/dev/null 2>&1 || true
    fi
    echo "Top 10 queries by total execution time (ms):"
    psql "$LIVE_DB_URL" -c "
      SELECT ROUND(total_exec_time::numeric, 1) AS total_ms,
             calls,
             ROUND(mean_exec_time::numeric, 2) AS mean_ms,
             LEFT(REGEXP_REPLACE(query, '\s+', ' ', 'g'), 110) AS query_sample
      FROM pg_stat_statements
      ORDER BY total_exec_time DESC
      LIMIT 10;
    " || true
  else
    echo "Note: pg_stat_statements needs shared_preload_libraries = 'pg_stat_statements' in postgresql.conf + PostgreSQL restart."
    echo "      To enable it once: sudo -u postgres psql -c \"ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements';\" && sudo systemctl restart postgresql"
  fi
else
  echo "Note: pg_stat_statements extension package not present; skipping slow-query stats."
fi

TMP_DUMP="$(mktemp /tmp/ccwhatsapp_verify_XXXXXX.dump)"
USED_SUDO_ADMIN=0

cleanup() {
  rm -f "$TMP_DUMP"
  if [ "$USED_SUDO_ADMIN" -eq 1 ]; then
    sudo -n -u postgres psql -Atqc "DROP DATABASE IF EXISTS \"${TEST_DB}\";" >/dev/null 2>&1 || \
      sudo -u postgres psql -Atqc "DROP DATABASE IF EXISTS \"${TEST_DB}\";" >/dev/null 2>&1 || true
  else
    psql "$BASE_ADMIN_URL" -Atqc "DROP DATABASE IF EXISTS \"${TEST_DB}\";" >/dev/null 2>&1 || \
      sudo -n -u postgres psql -Atqc "DROP DATABASE IF EXISTS \"${TEST_DB}\";" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

echo "[2/3] Creating live pg_dump backup and restoring into temporary check DB (${TEST_DB})..."
pg_dump -Fc --no-owner --no-acl -f "$TMP_DUMP" "$LIVE_DB_URL"

if ! psql "$BASE_ADMIN_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"${TEST_DB}\";" >/dev/null 2>&1; then
  USED_SUDO_ADMIN=1
  sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"${TEST_DB}\" OWNER \"${PG_USER}\";" >/dev/null
fi

if [ "$USED_SUDO_ADMIN" -eq 1 ]; then
  sudo -u postgres psql -d "$TEST_DB" -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS pg_trgm;" -c "CREATE EXTENSION IF NOT EXISTS pgcrypto;" >/dev/null 2>&1 || true
fi

if ! pg_restore --no-owner --no-acl -d "$TEST_DB_URL" "$TMP_DUMP" >/dev/null 2>&1; then
  sudo -u postgres pg_restore --no-owner --no-acl --role="$PG_USER" -d "$TEST_DB" "$TMP_DUMP" >/dev/null 2>&1 || true
fi

echo "[3/3] Comparing key table row counts (live vs restored):"
TABLES=("core_auth.users" "conversations.conversations" "conversations.messages" "contacts.contacts")
ALL_MATCH=1
for tbl in "${TABLES[@]}"; do
  LIVE_CNT="$(psql "$LIVE_DB_URL" -Atqc "SELECT COUNT(*) FROM ${tbl};" 2>/dev/null || echo "-1")"
  REST_CNT="$(psql "$TEST_DB_URL" -Atqc "SELECT COUNT(*) FROM ${tbl};" 2>/dev/null || echo "-1")"
  STATUS="PASS"
  if [ "$LIVE_CNT" != "$REST_CNT" ] || [ "$LIVE_CNT" = "-1" ]; then
    STATUS="MISMATCH"
    ALL_MATCH=0
  fi
  printf "  %-32s live=%-8s restored=%-8s [%s]\n" "$tbl" "$LIVE_CNT" "$REST_CNT" "$STATUS"
done

if [ "$ALL_MATCH" -eq 1 ]; then
  echo "SUCCESS: PostgreSQL backup & restore verification passed with 100% row parity."
else
  echo "ERROR: Row count mismatch detected during restore verification!"
  exit 1
fi
