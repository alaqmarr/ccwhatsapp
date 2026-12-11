#!/usr/bin/env bash
set -euo pipefail

# Safely archives and removes legacy SQLite (.db / .db-wal / .db-shm) files once
# PostgreSQL 16 is confirmed live.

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

DATABASE_ENGINE="$(read_repo_env_value "DATABASE_ENGINE" || true)"
DATABASE_URL="$(read_repo_env_value "DATABASE_URL" || true)"
DATABASE_DATA_DIR="$(read_repo_env_value "DATABASE_DATA_DIR" || true)"

if [ "${DATABASE_ENGINE:-}" != "postgres" ] && [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_ENGINE=postgres or DATABASE_URL is not configured in any .env* file."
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
