#!/usr/bin/env bash
set -euo pipefail

# Verifies PostgreSQL backup restore integrity using a temporary database and
# reports top slow queries when pg_stat_statements is enabled.

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is not set in environment or .env."
  exit 1
fi

if ! command -v pg_dump >/dev/null 2>&1 || ! command -v pg_restore >/dev/null 2>&1 || ! command -v psql >/dev/null 2>&1; then
  echo "ERROR: pg_dump, pg_restore, and psql must be installed on this server."
  exit 1
fi

echo "[1/3] Checking pg_stat_statements slow-query extension..."
HAS_STAT_EXT="$(psql "$DATABASE_URL" -Atqc "SELECT COUNT(*) FROM pg_available_extensions WHERE name = 'pg_stat_statements';" 2>/dev/null || echo "0")"
if [ "$HAS_STAT_EXT" = "1" ]; then
  if psql "$DATABASE_URL" -Atqc "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;" >/dev/null 2>&1; then
    echo "Top 10 queries by total execution time (ms):"
    psql "$DATABASE_URL" -c "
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
  fi
else
  echo "Note: pg_stat_statements extension package not present; skipping slow-query stats."
fi

TMP_DUMP="$(mktemp /tmp/ccwhatsapp_verify_XXXXXX.dump)"
BASE_ADMIN_URL="$(printf '%s' "$DATABASE_URL" | sed -E 's|(postgresql?://[^/]+)/[^?]*|\1/postgres|')"
TEST_DB="ccwhatsapp_restore_check_$(date +%s)"
TEST_DB_URL="$(printf '%s' "$DATABASE_URL" | sed -E "s|(postgresql?://[^/]+)/[^?]*|\\1/${TEST_DB}|")"

cleanup() {
  rm -f "$TMP_DUMP"
  psql "$BASE_ADMIN_URL" -Atqc "DROP DATABASE IF EXISTS ${TEST_DB};" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[2/3] Creating live pg_dump backup and restoring into temporary check DB (${TEST_DB})..."
pg_dump -Fc --no-owner --no-acl -f "$TMP_DUMP" "$DATABASE_URL"
psql "$BASE_ADMIN_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${TEST_DB};" >/dev/null
pg_restore --no-owner --no-acl -d "$TEST_DB_URL" "$TMP_DUMP" >/dev/null 2>&1 || true

echo "[3/3] Comparing key table row counts (live vs restored):"
TABLES=("core_auth.users" "conversations.conversations" "conversations.messages" "contacts.contacts")
ALL_MATCH=1
for tbl in "${TABLES[@]}"; do
  LIVE_CNT="$(psql "$DATABASE_URL" -Atqc "SELECT COUNT(*) FROM ${tbl};" 2>/dev/null || echo "-1")"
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
