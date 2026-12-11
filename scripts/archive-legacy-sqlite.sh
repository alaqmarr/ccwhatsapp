#!/usr/bin/env bash
set -euo pipefail

# Safely archives and removes legacy SQLite (.db / .db-wal / .db-shm) files once
# PostgreSQL 16 is confirmed live.

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

if [ "${DATABASE_ENGINE:-}" != "postgres" ] && [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_ENGINE=postgres or DATABASE_URL is not configured in .env."
  exit 1
fi

if [ -n "${DATABASE_URL:-}" ] && command -v psql >/dev/null 2>&1; then
  if ! psql "$DATABASE_URL" -Atqc "SELECT 1;" >/dev/null 2>&1; then
    echo "ERROR: PostgreSQL connection check failed. Aborting SQLite cleanup."
    exit 1
  fi
fi

DATA_DIR="${DATABASE_DATA_DIR:-$APP_DIR/data}"
if [ ! -d "$DATA_DIR" ]; then
  echo "No data directory found at $DATA_DIR. Nothing to clean."
  exit 0
fi

mapfile -t DB_FILES < <(find "$DATA_DIR" -maxdepth 2 -type f \( -name "*.db" -o -name "*.db-wal" -o -name "*.db-shm" \) | sort)
if [ "${#DB_FILES[@]}" -eq 0 ]; then
  echo "Clean: zero legacy .db files found inside $DATA_DIR."
  exit 0
fi

mkdir -p "$APP_DIR/backups"
TS="$(date +%Y%m%d_%H%M%S)"
ARCHIVE_PATH="$APP_DIR/backups/legacy-sqlite-archive-${TS}.tar.gz"

echo "Archiving ${#DB_FILES[@]} legacy SQLite file(s) to $ARCHIVE_PATH..."
tar -czf "$ARCHIVE_PATH" "${DB_FILES[@]}"
tar -tzf "$ARCHIVE_PATH" >/dev/null

rm -f "${DB_FILES[@]}"
echo "SUCCESS: Verified archive at $ARCHIVE_PATH and removed ${#DB_FILES[@]} legacy SQLite file(s)."
