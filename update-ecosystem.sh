#!/usr/bin/env bash
{
set -Eeuo pipefail

# ==============================================================================
# Classic Concepts Ecosystem Low-Downtime Update Script
# Single self-contained updater executed from ccwhatsapp.
# Updates the ecosystem in strict order:
#   1. classicedge     (Classic Edge 53)
#   2. classicconcepts (Classic Concepts)
#   3. ccwhatsapp      (Classic Concepts WhatsApp Hub)
#
# Each service stays ONLINE during git fetch, staging extraction, dependency
# installation/cloning, SQLite backup, Prisma generation, and Next.js build.
# Downtime per service is limited to the brief atomic swap and PM2 restart.
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ECOSYSTEM_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ONLY_APPS=""
SKIP_CE53=0
SKIP_CC=0
SKIP_CCWA=0
SKIP_UNCHANGED=0
CONTINUE_ON_ERROR=0

print_usage() {
  cat <<'EOF'
Usage: bash update-ecosystem.sh [options]

Updates the full Classic Concepts ecosystem in strict low-downtime order:
  1) classicedge      (default port 3002)
  2) classicconcepts  (default port 3003)
  3) ccwhatsapp       (default port 3007)

Options:
  --root <dir>             Parent directory holding all three repos (default: parent of ccwhatsapp)
  --only <csv>             Comma-separated apps to update (classicedge, classicconcepts, ccwhatsapp)
  --skip-classicedge       Skip classicedge (alias: --skip-ce53)
  --skip-ce53              Skip classicedge
  --skip-classicconcepts   Skip classicconcepts (alias: --skip-cc)
  --skip-cc                Skip classicconcepts
  --skip-ccwhatsapp        Skip ccwhatsapp (alias: --skip-ccwa)
  --skip-ccwa              Skip ccwhatsapp
  --skip-unchanged         Skip an app if HEAD already matches origin and build exists
  --continue-on-error      Continue updating remaining apps if one fails and rolls back
  -h, --help               Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --root)
      if [ "$#" -lt 2 ]; then
        printf 'ERROR: --root requires a directory argument.\n' >&2
        exit 1
      fi
      ECOSYSTEM_ROOT="$2"
      shift 2
      ;;
    --only)
      if [ "$#" -lt 2 ]; then
        printf 'ERROR: --only requires a comma-separated value.\n' >&2
        exit 1
      fi
      ONLY_APPS="$2"
      shift 2
      ;;
    --skip-classicedge|--skip-ce53)
      SKIP_CE53=1
      shift
      ;;
    --skip-classicconcepts|--skip-cc)
      SKIP_CC=1
      shift
      ;;
    --skip-ccwhatsapp|--skip-ccwa)
      SKIP_CCWA=1
      shift
      ;;
    --skip-unchanged)
      SKIP_UNCHANGED=1
      shift
      ;;
    --continue-on-error)
      CONTINUE_ON_ERROR=1
      shift
      ;;
    -h|--help)
      print_usage
      exit 0
      ;;
    *)
      printf 'ERROR: Unknown option: %s\n' "$1" >&2
      print_usage >&2
      exit 1
      ;;
  esac
done

RUN_CE53=1
RUN_CC=1
RUN_CCWA=1

if [ -n "$ONLY_APPS" ]; then
  RUN_CE53=0
  RUN_CC=0
  RUN_CCWA=0
  IFS=',' read -r -a requested_apps <<< "$ONLY_APPS"
  for item in "${requested_apps[@]}"; do
    normalized="$(printf '%s' "$item" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    case "$normalized" in
      classicedge|classicedge53|ce53)
        RUN_CE53=1
        ;;
      classicconcepts|cc)
        RUN_CC=1
        ;;
      ccwhatsapp|ccwa|whatsapp)
        RUN_CCWA=1
        ;;
      "")
        ;;
      *)
        printf 'ERROR: Unknown app name in --only: %s\n' "$item" >&2
        exit 1
        ;;
    esac
  done
fi

if [ "$SKIP_CE53" -eq 1 ]; then RUN_CE53=0; fi
if [ "$SKIP_CC" -eq 1 ]; then RUN_CC=0; fi
if [ "$SKIP_CCWA" -eq 1 ]; then RUN_CCWA=0; fi

if [ "$RUN_CE53" -eq 0 ] && [ "$RUN_CC" -eq 0 ] && [ "$RUN_CCWA" -eq 0 ]; then
  printf 'Nothing selected to update. Exiting.\n'
  exit 0
fi

ECOSYSTEM_ROOT="$(cd "$ECOSYSTEM_ROOT" && pwd)"
CE53_DIR="${ECOSYSTEM_ROOT}/classicedge"
CC_DIR="${ECOSYSTEM_ROOT}/classicconcepts"
CCWA_DIR="${SCRIPT_DIR}"

LOCK_DIR="${SCRIPT_DIR}/.ecosystem-update.lock"
LOCK_ACQUIRED=0
ACTIVE_STAGING_DIR=""
DEPS_CHANGED=0
ECOSYSTEM_START_EPOCH="$(date +%s)"

declare -a SUMMARY_APPS=()
declare -a SUMMARY_STATUS=()
declare -a SUMMARY_PORTS=()
declare -a SUMMARY_REVS=()
declare -a SUMMARY_DOWNTIME=()

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

record_summary() {
  SUMMARY_APPS+=("$1")
  SUMMARY_STATUS+=("$2")
  SUMMARY_PORTS+=("$3")
  SUMMARY_REVS+=("$4")
  SUMMARY_DOWNTIME+=("$5")
}

acquire_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    echo "$$" > "${LOCK_DIR}/pid"
    LOCK_ACQUIRED=1
    return 0
  fi

  local old_pid=""
  if [ -f "${LOCK_DIR}/pid" ]; then
    old_pid="$(cat "${LOCK_DIR}/pid" 2>/dev/null || true)"
  fi
  if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
    log "ERROR: Another ecosystem update process (PID ${old_pid}) is already running."
    exit 1
  fi

  log "NOTE: Removing stale ecosystem update lock..."
  rm -rf "$LOCK_DIR"
  mkdir "$LOCK_DIR"
  echo "$$" > "${LOCK_DIR}/pid"
  LOCK_ACQUIRED=1
}

cleanup_on_exit() {
  if [ -n "$ACTIVE_STAGING_DIR" ] && [ -d "$ACTIVE_STAGING_DIR" ]; then
    rm -rf "$ACTIVE_STAGING_DIR" 2>/dev/null || true
  fi
  if [ "$LOCK_ACQUIRED" -eq 1 ]; then
    rm -rf "$LOCK_DIR" 2>/dev/null || true
  fi
}

trap cleanup_on_exit EXIT

for cmd in git node npm pm2 curl tar; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    log "ERROR: Required command '${cmd}' not found in PATH."
    exit 1
  fi
done

if [ "$RUN_CE53" -eq 1 ] && [ ! -d "${CE53_DIR}/.git" ]; then
  log "ERROR: classicedge repo not found at ${CE53_DIR} (use --root or --skip-classicedge)."
  exit 1
fi
if [ "$RUN_CC" -eq 1 ] && [ ! -d "${CC_DIR}/.git" ]; then
  log "ERROR: classicconcepts repo not found at ${CC_DIR} (use --root or --skip-classicconcepts)."
  exit 1
fi
if [ "$RUN_CCWA" -eq 1 ] && [ ! -d "${CCWA_DIR}/.git" ]; then
  log "ERROR: ccwhatsapp repo not found at ${CCWA_DIR}."
  exit 1
fi

acquire_lock

# ==============================================================================
# Shared Utilities
# ==============================================================================

resolve_branch_and_fetch() {
  local repo_dir="$1"
  local branch=""
  branch="$(git -C "$repo_dir" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "master")"
  if [ -z "$branch" ] || [ "$branch" = "HEAD" ]; then
    branch="master"
  fi

  git -C "$repo_dir" fetch --prune origin "$branch"
  if git -C "$repo_dir" rev-parse --verify "origin/${branch}" >/dev/null 2>&1; then
    printf '%s\n' "origin/${branch}"
  elif git -C "$repo_dir" rev-parse --verify "origin/master" >/dev/null 2>&1; then
    printf '%s\n' "origin/master"
  elif git -C "$repo_dir" rev-parse --verify "origin/main" >/dev/null 2>&1; then
    printf '%s\n' "origin/main"
  else
    return 1
  fi
}

prepare_staging_dir() {
  local repo_dir="$1"
  local target_ref="$2"
  local staging_dir="$3"

  ACTIVE_STAGING_DIR="$staging_dir"
  rm -rf "$staging_dir"
  mkdir -p "$staging_dir"
  git -C "$repo_dir" archive "$target_ref" | tar -x -C "$staging_dir"

  local env_file
  for env_file in .env .env.production .env.local .env.production.local; do
    if [ -f "${repo_dir}/${env_file}" ]; then
      cp "${repo_dir}/${env_file}" "${staging_dir}/${env_file}"
    fi
  done
}

install_single_deps_in() {
  local target_dir="$1"
  (
    cd "$target_dir"
    if [ -d "node_modules" ]; then
      find node_modules -maxdepth 2 -name ".*-*" -exec rm -rf {} + 2>/dev/null || true
      if [ "$(uname -s)" = "Linux" ] && { ls node_modules/@next/swc-win32-* >/dev/null 2>&1 || { [ -d "node_modules/next" ] && [ ! -f "node_modules/next/package.json" ]; }; }; then
        log "      -> Detected incomplete or cross-platform node_modules; cleaning before install..."
        rm -rf node_modules
      fi
    fi

    if ! NODE_ENV=development npm install --include=dev --no-audit --no-fund --legacy-peer-deps; then
      log "      -> npm install hit a stale directory state. Cleaning node_modules and retrying..."
      rm -rf node_modules
      npm cache verify >/dev/null 2>&1 || true
      if ! NODE_ENV=development npm install --include=dev --no-audit --no-fund --legacy-peer-deps; then
        log "      -> Retrying with fresh package-lock resolution..."
        rm -rf node_modules package-lock.json
        NODE_ENV=development npm install --include=dev --no-audit --no-fund --legacy-peer-deps
      fi
    fi
  )
}

has_missing_declared_deps() {
  local repo_dir="$1"
  local staging_dir="$2"
  node -e '
    const fs = require("fs");
    const path = require("path");
    const repoDir = process.argv[1];
    const stagingDir = process.argv[2];
    let lockPackages = {};
    const lockPath = path.join(stagingDir, "package-lock.json");
    if (fs.existsSync(lockPath)) {
      try {
        lockPackages = JSON.parse(fs.readFileSync(lockPath, "utf8")).packages || {};
      } catch {}
    }
    const manifests = [{ stg: path.join(stagingDir, "package.json"), rel: "" }];
    for (const parent of ["apps", "packages"]) {
      const parentDir = path.join(stagingDir, parent);
      if (!fs.existsSync(parentDir)) continue;
      for (const entry of fs.readdirSync(parentDir)) {
        const pkgJson = path.join(parentDir, entry, "package.json");
        if (fs.existsSync(pkgJson)) {
          manifests.push({ stg: pkgJson, rel: path.join(parent, entry) });
        }
      }
    }
    for (const m of manifests) {
      if (!fs.existsSync(m.stg)) continue;
      let pkg;
      try { pkg = JSON.parse(fs.readFileSync(m.stg, "utf8")); } catch { continue; }
      for (const sec of ["dependencies", "devDependencies"]) {
        const deps = pkg && pkg[sec];
        if (!deps || typeof deps !== "object") continue;
        for (const depName of Object.keys(deps)) {
          if (depName.startsWith("@cc/")) continue;
          const rootPkg = path.join(repoDir, "node_modules", ...depName.split("/"), "package.json");
          const localPkg = m.rel
            ? path.join(repoDir, m.rel, "node_modules", ...depName.split("/"), "package.json")
            : "";
          const installedPkgPath = localPkg && fs.existsSync(localPkg)
            ? localPkg
            : fs.existsSync(rootPkg)
            ? rootPkg
            : "";
          if (!installedPkgPath) {
            process.exit(0);
          }
          const relLockKey = m.rel
            ? m.rel.replace(/\\/g, "/") + "/node_modules/" + depName
            : "node_modules/" + depName;
          const expectedVer =
            (lockPackages[relLockKey] && lockPackages[relLockKey].version) ||
            (lockPackages["node_modules/" + depName] && lockPackages["node_modules/" + depName].version) ||
            "";
          if (expectedVer) {
            try {
              const installedVer = JSON.parse(fs.readFileSync(installedPkgPath, "utf8")).version || "";
              if (installedVer !== expectedVer) {
                process.exit(0);
              }
            } catch {
              process.exit(0);
            }
          }
        }
      }
    }
    process.exit(1);
  ' "$repo_dir" "$staging_dir"
}

stage_single_app_deps() {
  local repo_dir="$1"
  local staging_dir="$2"
  local prev_sha="$3"
  local target_ref="$4"

  DEPS_CHANGED=0
  if [ ! -d "${repo_dir}/node_modules/next" ] || [ ! -f "${repo_dir}/node_modules/next/package.json" ]; then
    DEPS_CHANGED=1
  elif [ "$(uname -s)" = "Linux" ] && ls "${repo_dir}"/node_modules/@next/swc-win32-* >/dev/null 2>&1; then
    DEPS_CHANGED=1
  elif git -C "$repo_dir" diff --name-only "$prev_sha" "$target_ref" | grep -qE '^(package\.json|package-lock\.json)$'; then
    DEPS_CHANGED=1
  elif has_missing_declared_deps "$repo_dir" "$staging_dir"; then
    DEPS_CHANGED=1
  fi

  if [ "$DEPS_CHANGED" -eq 0 ]; then
    log "      -> Dependencies unchanged; cloning node_modules into staging via hardlinks..."
    if ! cp -al "${repo_dir}/node_modules" "${staging_dir}/node_modules" 2>/dev/null; then
      rm -rf "${staging_dir}/node_modules"
      cp -a "${repo_dir}/node_modules" "${staging_dir}/node_modules"
    fi
  else
    log "      -> Dependencies changed or incomplete; running clean npm install inside staging..."
    install_single_deps_in "$staging_dir"
  fi
}

relink_workspace_packages() {
  local base_dir="$1"
  mkdir -p "${base_dir}/node_modules/@cc"
  rm -rf "${base_dir}/node_modules/@cc"/*
  local pkg_dir
  for pkg_dir in "${base_dir}/packages"/*; do
    [ -d "$pkg_dir" ] || continue
    local pkg_name
    pkg_name="$(basename "$pkg_dir")"
    ln -s "../../packages/${pkg_name}" "${base_dir}/node_modules/@cc/${pkg_name}"
  done
}

install_workspace_deps_in() {
  local target_dir="$1"
  (
    cd "$target_dir"
    if [ -d "node_modules" ]; then
      find node_modules apps packages -maxdepth 3 -name ".*-*" -exec rm -rf {} + 2>/dev/null || true
      if [ "$(uname -s)" = "Linux" ] && { ls node_modules/@next/swc-win32-* >/dev/null 2>&1 || { [ -d "node_modules/next" ] && [ ! -f "node_modules/next/package.json" ]; }; }; then
        log "      -> Detected incomplete or cross-platform node_modules; cleaning before install..."
        rm -rf node_modules apps/*/node_modules packages/*/node_modules
      fi
    fi

    if ! NODE_ENV=development npm install --include=dev --no-audit --no-fund --legacy-peer-deps; then
      log "      -> npm install hit a stale directory state. Cleaning node_modules and retrying..."
      rm -rf node_modules apps/*/node_modules packages/*/node_modules
      npm cache verify >/dev/null 2>&1 || true
      if ! NODE_ENV=development npm install --include=dev --no-audit --no-fund --legacy-peer-deps; then
        log "      -> Retrying with fresh package-lock resolution..."
        rm -rf node_modules apps/*/node_modules packages/*/node_modules package-lock.json
        NODE_ENV=development npm install --include=dev --no-audit --no-fund --legacy-peer-deps
      fi
    fi
  )
}

stage_monorepo_deps() {
  local repo_dir="$1"
  local staging_dir="$2"
  local prev_sha="$3"
  local target_ref="$4"

  DEPS_CHANGED=0
  if [ ! -d "${repo_dir}/node_modules/next" ] || [ ! -f "${repo_dir}/node_modules/next/package.json" ]; then
    DEPS_CHANGED=1
  elif [ "$(uname -s)" = "Linux" ] && ls "${repo_dir}"/node_modules/@next/swc-win32-* >/dev/null 2>&1; then
    DEPS_CHANGED=1
  elif git -C "$repo_dir" diff --name-only "$prev_sha" "$target_ref" | grep -qE '(^|/)(package\.json|package-lock\.json)$'; then
    DEPS_CHANGED=1
  elif has_missing_declared_deps "$repo_dir" "$staging_dir"; then
    DEPS_CHANGED=1
  fi

  if [ "$DEPS_CHANGED" -eq 0 ]; then
    log "      -> Dependencies unchanged; cloning workspace node_modules via hardlinks..."
    if cp -al "${repo_dir}/node_modules" "${staging_dir}/node_modules" 2>/dev/null; then
      local parent pkg_dir pkg_name
      for parent in apps packages; do
        [ -d "${repo_dir}/${parent}" ] || continue
        for pkg_dir in "${repo_dir}/${parent}"/*; do
          [ -d "${pkg_dir}/node_modules" ] || continue
          pkg_name="$(basename "$pkg_dir")"
          cp -al "${pkg_dir}/node_modules" "${staging_dir}/${parent}/${pkg_name}/node_modules" 2>/dev/null || cp -a "${pkg_dir}/node_modules" "${staging_dir}/${parent}/${pkg_name}/node_modules"
        done
      done
    else
      rm -rf "${staging_dir}/node_modules"
      cp -a "${repo_dir}/node_modules" "${staging_dir}/node_modules"
      local parent pkg_dir pkg_name
      for parent in apps packages; do
        [ -d "${repo_dir}/${parent}" ] || continue
        for pkg_dir in "${repo_dir}/${parent}"/*; do
          [ -d "${pkg_dir}/node_modules" ] || continue
          pkg_name="$(basename "$pkg_dir")"
          rm -rf "${staging_dir}/${parent}/${pkg_name}/node_modules"
          cp -a "${pkg_dir}/node_modules" "${staging_dir}/${parent}/${pkg_name}/node_modules"
        done
      done
    fi
    relink_workspace_packages "$staging_dir"
  else
    log "      -> Dependencies changed or incomplete; running clean workspace npm install inside staging..."
    install_workspace_deps_in "$staging_dir"
  fi
}

resolve_sqlite_db_path() {
  local repo_dir="$1"
  node -e '
    const fs = require("fs");
    const path = require("path");
    const root = process.argv[1];
    const envFiles = [".env.production.local", ".env.local", ".env.production", ".env"];
    let dbUrl = "";
    for (const f of envFiles) {
      const fp = path.join(root, f);
      if (!fs.existsSync(fp)) continue;
      const lines = fs.readFileSync(fp, "utf8").split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const m = line.match(/^(?:export\s+)?DATABASE_URL\s*=\s*(.+)$/);
        if (m) {
          let val = m[1].trim();
          if ((val.startsWith("\"") && val.endsWith("\"")) || (val.startsWith("'\''") && val.endsWith("'\''"))) {
            val = val.slice(1, -1);
          }
          dbUrl = val.trim();
          break;
        }
      }
      if (dbUrl) break;
    }

    if (dbUrl && /^(libsql|https?|postgres(ql)?|mysql):\/\//i.test(dbUrl)) {
      console.log("REMOTE");
      process.exit(0);
    }

    const candidates = [];
    if (dbUrl && dbUrl.startsWith("file:")) {
      const rel = dbUrl.slice(5).split("?")[0];
      if (path.isAbsolute(rel)) {
        candidates.push(rel);
      } else {
        candidates.push(path.resolve(root, rel));
        candidates.push(path.resolve(root, "prisma", rel));
      }
    }
    candidates.push(path.resolve(root, "dev.db"));
    candidates.push(path.resolve(root, "prisma", "dev.db"));

    for (const c of candidates) {
      if (fs.existsSync(c)) {
        console.log(c);
        process.exit(0);
      }
    }
    if (candidates.length > 0) {
      console.log(candidates[0]);
    }
  ' "$repo_dir"
}

backup_sqlite_file() {
  local repo_dir="$1"
  local module_search_dir="$2"
  local db_file="$3"
  local dest_file="$4"
  local mode="$5"

  [ -f "$db_file" ] || return 0
  mkdir -p "$(dirname "$dest_file")"

  if [ "$mode" = "better-sqlite3" ]; then
    NODE_PATH="${module_search_dir}" node -e '
      const fs = require("fs");
      const src = process.argv[1];
      const dest = process.argv[2];
      (async () => {
        try {
          const Database = require("better-sqlite3");
          const db = new Database(src);
          try { db.pragma("busy_timeout = 5000"); } catch {}
          try { db.pragma("wal_checkpoint(TRUNCATE)"); } catch {}
          await db.backup(dest);
          db.close();
          if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
            process.exit(0);
          }
        } catch {}
        fs.copyFileSync(src, dest);
      })();
    ' "$db_file" "$dest_file"
  else
    NODE_PATH="${module_search_dir}" node -e '
      const fs = require("fs");
      const { createClient } = require("@libsql/client");
      const src = process.argv[1];
      const dest = process.argv[2];
      (async () => {
        let ok = false;
        try {
          const c = createClient({ url: "file:" + src });
          try {
            await c.execute("PRAGMA busy_timeout = 5000;");
            await c.execute({ sql: "VACUUM INTO ?;", args: [dest] });
            if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
              ok = true;
            }
          } finally {
            try { c.close(); } catch {}
          }
        } catch {}
        if (!ok) {
          fs.copyFileSync(src, dest);
        }
      })();
    ' "$db_file" "$dest_file"
  fi
}

prune_old_files() {
  local glob_pattern="$1"
  local keep_count="$2"
  ls -1dt $glob_pattern 2>/dev/null | tail -n +"$((keep_count + 1))" | xargs -r rm -rf || true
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

run_pg_dump_safe() {
  local pg_url="$1"
  local dump_file="$2"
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
      PGPASSFILE="$tmp_pgpass" PGSSLMODE="$pg_ssl" pg_dump -Fc -h "$pg_host" -p "$pg_port" -U "$pg_user" -d "$pg_db" -f "$dump_file" || rc=$?
    else
      PGPASSFILE="$tmp_pgpass" pg_dump -Fc -h "$pg_host" -p "$pg_port" -U "$pg_user" -d "$pg_db" -f "$dump_file" || rc=$?
    fi
    rm -f "$tmp_pgpass"
    if [ "$rc" -eq 0 ] && [ -s "$dump_file" ]; then
      return 0
    fi
  fi
  PGDATABASE="$pg_url" pg_dump -Fc -f "$dump_file"
}

flush_redis_from_env() {
  local base_dir="$1"
  local redis_url=""
  redis_url="$(node -e '
    const fs = require("fs");
    const path = require("path");
    const root = process.argv[1];
    for (const f of [".env.production.local", ".env.production", ".env.local", ".env"]) {
      const p = path.join(root, f);
      if (!fs.existsSync(p)) continue;
      for (const raw of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const k = line.slice(0, eq).replace(/^export\s+/, "").trim();
        if (k !== "REDIS_URL") continue;
        let v = line.slice(eq + 1).trim();
        if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("'\''") && v.endsWith("'\''"))) v = v.slice(1, -1);
        if (v) { process.stdout.write(v); process.exit(0); }
      }
    }
  ' "$base_dir" || true)"
  if [ -z "$redis_url" ]; then
    redis_url="redis://127.0.0.1:6379/1"
  fi
  if ! command -v redis-cli >/dev/null 2>&1; then
    return 0
  fi
  local meta
  meta="$(node -e '
    const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
    const u = new URL(process.argv[1]);
    const host = u.hostname || "127.0.0.1";
    const port = u.port || "6379";
    const dbMatch = (u.pathname || "/1").match(/(\d+)/);
    const db = dbMatch ? dbMatch[1] : "1";
    const pass = safeDecode(u.password || "");
    console.log(JSON.stringify({ host, port, db, pass }));
  ' "$redis_url" 2>/dev/null || true)"
  if [ -z "$meta" ]; then
    return 0
  fi
  local r_host r_port r_db r_pass
  r_host="$(node -e 'console.log(JSON.parse(process.argv[1]).host)' "$meta")"
  r_port="$(node -e 'console.log(JSON.parse(process.argv[1]).port)' "$meta")"
  r_db="$(node -e 'console.log(JSON.parse(process.argv[1]).db)' "$meta")"
  r_pass="$(node -e 'console.log(JSON.parse(process.argv[1]).pass)' "$meta")"
  if REDISCLI_AUTH="$r_pass" redis-cli -h "$r_host" -p "$r_port" --no-auth-warning ping >/dev/null 2>&1; then
    REDISCLI_AUTH="$r_pass" redis-cli -h "$r_host" -p "$r_port" -n "$r_db" --no-auth-warning FLUSHDB ASYNC >/dev/null 2>&1 || true
  fi
}

update_env_production_domain_safe() {
  local env_path="$1"
  [ -f "$env_path" ] || return 0
  node -e '
    const fs = require("fs");
    const target = fs.realpathSync(process.argv[1]);
    const raw = fs.readFileSync(target, "utf8");
    const next = raw.replace(/https:\/\/whatsapp\.ccapl\.cc/g, "https://chat.ccapl.cc");
    if (next !== raw) {
      fs.writeFileSync(target, next, "utf8");
    }
  ' "$env_path" 2>/dev/null || true
}

read_pm2_port() {
  local config_file="$1"
  local default_port="$2"
  node -e '
    const defaultPort = process.argv[2];
    try {
      const cfg = require(process.argv[1]);
      const p = cfg && cfg.apps && cfg.apps[0] && cfg.apps[0].env && cfg.apps[0].env.PORT;
      console.log(p || defaultPort);
    } catch {
      console.log(defaultPort);
    }
  ' "$config_file" "$default_port"
}

wait_for_http_health() {
  local port="$1"
  local path="$2"
  local max_attempts="${3:-35}"
  local attempt=0

  while [ "$attempt" -lt "$max_attempts" ]; do
    local code
    code="$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 "http://127.0.0.1:${port}${path}" || echo "000")"
    case "$code" in
      200|301|302|307|308)
        return 0
        ;;
    esac
    attempt=$((attempt + 1))
    sleep 1
  done
  return 1
}

# ==============================================================================
# STAGE 1: Classic Edge 53 (classicedge)
# ==============================================================================

update_classicedge() {
  local repo_dir="$CE53_DIR"
  local app_name="classicedge"
  local worker_app_name=""
  local default_port="3002"
  local pm2_cfg="ecosystem.config.js"
  local staging_dir="${repo_dir}/.deploy-staging"
  local rollback_next="${repo_dir}/.next.rollback"
  local rollback_prisma="${repo_dir}/prisma/.generated.rollback"
  local rollback_modules="${repo_dir}/.node_modules.rollback"
  local ts
  ts="$(date +%Y%m%d_%H%M%S)"

  log ""
  log "=================================================="
  log "[STAGE 1] Updating '${app_name}' (${repo_dir})"
  log "Live '${app_name}' stays ONLINE during staging build."
  log "=================================================="

  mkdir -p "${repo_dir}/backups"

  local prev_sha target_ref target_sha prev_short target_short
  prev_sha="$(git -C "$repo_dir" rev-parse HEAD)"
  prev_short="$(git -C "$repo_dir" rev-parse --short HEAD)"
  if ! target_ref="$(resolve_branch_and_fetch "$repo_dir")"; then
    log "ERROR [${app_name}]: Could not resolve remote branch."
    record_summary "$app_name" "FAILED (FETCH)" "$default_port" "$prev_short" "-"
    return 1
  fi
  target_sha="$(git -C "$repo_dir" rev-parse "$target_ref")"
  target_short="$(git -C "$repo_dir" rev-parse --short "$target_ref")"

  if [ "$SKIP_UNCHANGED" -eq 1 ] && [ "$prev_sha" = "$target_sha" ] && [ -f "${repo_dir}/.next/BUILD_ID" ]; then
    local existing_port
    existing_port="$(read_pm2_port "${repo_dir}/${pm2_cfg}" "$default_port")"
    log "[${app_name}] Already at ${target_short} with valid .next build; skipping."
    record_summary "$app_name" "SKIPPED (UP TO DATE)" "$existing_port" "$target_short" "0s"
    return 0
  fi

  # Phase A: Staging build while live process remains online
  log "[${app_name} 1/6] Preparing staging workspace from ${target_ref}..."
  if ! prepare_staging_dir "$repo_dir" "$target_ref" "$staging_dir"; then
    log "ERROR [${app_name}]: Failed to extract archive into staging. Live site untouched."
    record_summary "$app_name" "FAILED (STAGING)" "$default_port" "$prev_short -> $target_short" "0s"
    return 1
  fi

  log "[${app_name} 2/6] Preparing dependencies in staging..."
  if ! stage_single_app_deps "$repo_dir" "$staging_dir" "$prev_sha" "$target_ref"; then
    log "ERROR [${app_name}]: Dependency preparation failed. Live site untouched."
    rm -rf "$staging_dir"
    record_summary "$app_name" "FAILED (DEPS)" "$default_port" "$prev_short -> $target_short" "0s"
    return 1
  fi

  local db_file staging_db="" rel_db=""
  db_file="$(resolve_sqlite_db_path "$repo_dir")"
  if [ -n "$db_file" ] && [ "$db_file" != "REMOTE" ] && [ -f "$db_file" ]; then
    log "[${app_name} 3/6] Taking online SQLite backup & preparing isolated staging DB..."
    local prebuild_backup="${repo_dir}/backups/pre-build-${ts}.db"
    if backup_sqlite_file "$repo_dir" "${staging_dir}/node_modules" "$db_file" "$prebuild_backup" "libsql"; then
      prune_old_files "${repo_dir}/backups/pre-build-*.db" 8
      rel_db="$(node -e 'const p=require("path"); console.log(p.relative(process.argv[1], process.argv[2]))' "$repo_dir" "$db_file")"
      if [[ "$rel_db" != ..* ]]; then
        staging_db="${staging_dir}/${rel_db}"
      else
        staging_db="${staging_dir}/.staging-build.db"
      fi
      mkdir -p "$(dirname "$staging_db")"
      cp "$prebuild_backup" "$staging_db"
    fi
  else
    log "[${app_name} 3/6] Database is remote or not yet created locally; skipping local pre-build copy."
  fi

  log "[${app_name} 4/6] Running Prisma generate & Next.js build in staging (live stays online)..."
  local phase_a_ok=1
  if (
    cd "$staging_dir"
    if [ -n "$staging_db" ]; then
      DATABASE_URL="file:${staging_db}" npx prisma generate
      DATABASE_URL="file:${staging_db}" npx prisma db push
      DATABASE_URL="file:${staging_db}" NODE_OPTIONS="--max-old-space-size=${CE53_BUILD_HEAP_MB:-1024}" npm run build
    else
      npx prisma generate
      NODE_OPTIONS="--max-old-space-size=${CE53_BUILD_HEAP_MB:-1024}" npm run build
    fi
  ); then
    :
  else
    phase_a_ok=0
  fi

  if [ "$phase_a_ok" -ne 1 ] || [ ! -f "${staging_dir}/.next/BUILD_ID" ]; then
    log "ERROR [${app_name}]: Staging build failed. Live '${app_name}' was NOT stopped."
    rm -rf "$staging_dir"
    record_summary "$app_name" "FAILED (BUILD)" "$default_port" "$prev_short -> $target_short" "0s"
    return 1
  fi

  # Remove temporary staging DB files so they are never moved around
  if [ -n "$staging_db" ] && [ -f "$staging_db" ]; then
    rm -f "$staging_db" "${staging_db}-wal" "${staging_db}-shm"
  fi

  # Phase B: Brief atomic swap + schema sync + PM2 restart + auto-rollback
  local stash_created=0
  if [ -n "$(git -C "$repo_dir" status --porcelain --untracked-files=no)" ]; then
    if git -C "$repo_dir" stash push -m "pre-ecosystem-update-${ts}" >/dev/null 2>&1; then
      stash_created=1
    fi
  fi

  local down_start phase_b_ok=1 modules_swapped=0
  down_start="$(date +%s)"

  if [ -n "$worker_app_name" ]; then
    log "[${app_name} 5/6] Pausing '${app_name}' & '${worker_app_name}' briefly for atomic swap..."
    pm2 stop "$app_name" >/dev/null 2>&1 || true
    pm2 stop "$worker_app_name" >/dev/null 2>&1 || true
  else
    log "[${app_name} 5/6] Pausing '${app_name}' briefly for atomic swap..."
    pm2 stop "$app_name" >/dev/null 2>&1 || true
  fi

  if [ -n "$db_file" ] && [ "$db_file" != "REMOTE" ] && [ -f "$db_file" ]; then
    local preswap_backup="${repo_dir}/backups/pre-update-${ts}.db"
    backup_sqlite_file "$repo_dir" "${staging_dir}/node_modules" "$db_file" "$preswap_backup" "libsql" || phase_b_ok=0
    prune_old_files "${repo_dir}/backups/pre-update-*.db" 10
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    if ! git -C "$repo_dir" merge --ff-only "$target_ref" >/dev/null 2>&1; then
      git -C "$repo_dir" reset --hard "$target_ref" >/dev/null 2>&1 || phase_b_ok=0
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    rm -rf "$rollback_next" "$rollback_prisma"
    if [ -d "${repo_dir}/.next" ]; then
      mv "${repo_dir}/.next" "$rollback_next" || phase_b_ok=0
    fi
    if [ "$phase_b_ok" -eq 1 ]; then
      mv "${staging_dir}/.next" "${repo_dir}/.next" || phase_b_ok=0
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ] && [ -d "${staging_dir}/prisma/generated" ]; then
    if [ -d "${repo_dir}/prisma/generated" ]; then
      mv "${repo_dir}/prisma/generated" "$rollback_prisma" || phase_b_ok=0
    fi
    if [ "$phase_b_ok" -eq 1 ]; then
      mv "${staging_dir}/prisma/generated" "${repo_dir}/prisma/generated" || phase_b_ok=0
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ] && [ "$DEPS_CHANGED" -eq 1 ] && [ -d "${staging_dir}/node_modules" ]; then
    rm -rf "$rollback_modules"
    modules_swapped=1
    if [ -d "${repo_dir}/node_modules" ]; then
      mv "${repo_dir}/node_modules" "$rollback_modules" || phase_b_ok=0
    fi
    if [ "$phase_b_ok" -eq 1 ]; then
      mv "${staging_dir}/node_modules" "${repo_dir}/node_modules" || phase_b_ok=0
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    (
      cd "$repo_dir"
      npx prisma db push
    ) || phase_b_ok=0
  fi

  local app_port="$default_port"
  if [ "$phase_b_ok" -eq 1 ]; then
    (
      cd "$repo_dir"
      pm2 flush "$app_name" >/dev/null 2>&1 || true
      pm2 delete "$app_name" >/dev/null 2>&1 || true
      if [ -n "$worker_app_name" ]; then
        pm2 flush "$worker_app_name" >/dev/null 2>&1 || true
        pm2 delete "$worker_app_name" >/dev/null 2>&1 || true
      fi
      pm2 start "$pm2_cfg" --update-env
    ) || phase_b_ok=0
    app_port="$(read_pm2_port "${repo_dir}/${pm2_cfg}" "$default_port")"
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    log "[${app_name} 6/6] Verifying health on http://127.0.0.1:${app_port}/..."
    if ! wait_for_http_health "$app_port" "/" 35; then
      log "ERROR [${app_name}]: Health check failed on port ${app_port}."
      pm2 logs "$app_name" --lines 30 --nostream || true
      phase_b_ok=0
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    local down_end down_secs
    down_end="$(date +%s)"
    down_secs=$((down_end - down_start))
    rm -rf "$rollback_next" "$rollback_prisma" "$rollback_modules" "$staging_dir"
    ACTIVE_STAGING_DIR=""
    log "SUCCESS [${app_name}]: LIVE on port ${app_port} (${prev_short} -> ${target_short}, swap pause ~${down_secs}s)."
    record_summary "$app_name" "LIVE" "$app_port" "$prev_short -> $target_short" "${down_secs}s"
    return 0
  fi

  # Automatic Rollback
  log "WARNING [${app_name}]: Swap or health check failed. Rolling back automatically..."
  pm2 stop "$app_name" >/dev/null 2>&1 || true
  if [ -n "$worker_app_name" ]; then
    pm2 stop "$worker_app_name" >/dev/null 2>&1 || true
  fi
  git -C "$repo_dir" reset --hard "$prev_sha" >/dev/null 2>&1 || true
  if [ -d "$rollback_next" ] && [ -f "${rollback_next}/BUILD_ID" ]; then
    rm -rf "${repo_dir}/.next"
    mv "$rollback_next" "${repo_dir}/.next"
  fi
  if [ -d "$rollback_prisma" ]; then
    rm -rf "${repo_dir}/prisma/generated"
    mv "$rollback_prisma" "${repo_dir}/prisma/generated"
  fi
  if [ "$modules_swapped" -eq 1 ] && [ -d "$rollback_modules" ]; then
    rm -rf "${repo_dir}/node_modules"
    mv "$rollback_modules" "${repo_dir}/node_modules"
  fi
  if [ "$stash_created" -eq 1 ]; then
    git -C "$repo_dir" stash pop >/dev/null 2>&1 || true
  fi
  (
    cd "$repo_dir"
    pm2 delete "$app_name" >/dev/null 2>&1 || true
    if [ -n "$worker_app_name" ]; then
      pm2 delete "$worker_app_name" >/dev/null 2>&1 || true
    fi
    pm2 start "$pm2_cfg" --update-env >/dev/null 2>&1 || true
  )
  rm -rf "$staging_dir"
  ACTIVE_STAGING_DIR=""
  record_summary "$app_name" "FAILED (ROLLED BACK)" "$app_port" "$prev_short -> $target_short" "rolled back"
  return 1
}

# ==============================================================================
# STAGE 2: Classic Concepts (classicconcepts)
# ==============================================================================

update_classicconcepts() {
  local repo_dir="$CC_DIR"
  local app_name="classicconcepts"
  local worker_app_name=""
  local default_port="3003"
  local pm2_cfg="ecosystem.config.cjs"
  local staging_dir="${repo_dir}/.deploy-staging"
  local rollback_next="${repo_dir}/.next.rollback"
  local rollback_prisma="${repo_dir}/src/generated/.prisma.rollback"
  local rollback_modules="${repo_dir}/.node_modules.rollback"
  local ts
  ts="$(date +%Y%m%d_%H%M%S)"

  log ""
  log "=================================================="
  log "[STAGE 2] Updating '${app_name}' (${repo_dir})"
  log "Live '${app_name}' stays ONLINE during staging build."
  log "=================================================="

  mkdir -p "${repo_dir}/backups"

  local prev_sha target_ref target_sha prev_short target_short
  prev_sha="$(git -C "$repo_dir" rev-parse HEAD)"
  prev_short="$(git -C "$repo_dir" rev-parse --short HEAD)"
  if ! target_ref="$(resolve_branch_and_fetch "$repo_dir")"; then
    log "ERROR [${app_name}]: Could not resolve remote branch."
    record_summary "$app_name" "FAILED (FETCH)" "$default_port" "$prev_short" "-"
    return 1
  fi
  target_sha="$(git -C "$repo_dir" rev-parse "$target_ref")"
  target_short="$(git -C "$repo_dir" rev-parse --short "$target_ref")"

  if [ "$SKIP_UNCHANGED" -eq 1 ] && [ "$prev_sha" = "$target_sha" ] && [ -f "${repo_dir}/.next/BUILD_ID" ]; then
    local existing_port
    existing_port="$(read_pm2_port "${repo_dir}/${pm2_cfg}" "$default_port")"
    log "[${app_name}] Already at ${target_short} with valid .next build; skipping."
    record_summary "$app_name" "SKIPPED (UP TO DATE)" "$existing_port" "$target_short" "0s"
    return 0
  fi

  # Phase A: Staging build while live process remains online
  log "[${app_name} 1/6] Preparing staging workspace from ${target_ref}..."
  if ! prepare_staging_dir "$repo_dir" "$target_ref" "$staging_dir"; then
    log "ERROR [${app_name}]: Failed to extract archive into staging. Live site untouched."
    record_summary "$app_name" "FAILED (STAGING)" "$default_port" "$prev_short -> $target_short" "0s"
    return 1
  fi

  log "[${app_name} 2/6] Preparing dependencies in staging..."
  if ! stage_single_app_deps "$repo_dir" "$staging_dir" "$prev_sha" "$target_ref"; then
    log "ERROR [${app_name}]: Dependency preparation failed. Live site untouched."
    rm -rf "$staging_dir"
    record_summary "$app_name" "FAILED (DEPS)" "$default_port" "$prev_short -> $target_short" "0s"
    return 1
  fi

  local db_file staging_db="" rel_db=""
  db_file="$(resolve_sqlite_db_path "$repo_dir")"
  if [ -n "$db_file" ] && [ "$db_file" != "REMOTE" ] && [ -f "$db_file" ]; then
    log "[${app_name} 3/6] Taking online WAL-checkpointed backup & preparing isolated staging DB..."
    local prebuild_backup="${repo_dir}/backups/pre-build-${ts}.db"
    if backup_sqlite_file "$repo_dir" "${staging_dir}/node_modules" "$db_file" "$prebuild_backup" "better-sqlite3"; then
      prune_old_files "${repo_dir}/backups/pre-build-*.db" 8
      rel_db="$(node -e 'const p=require("path"); console.log(p.relative(process.argv[1], process.argv[2]))' "$repo_dir" "$db_file")"
      if [[ "$rel_db" != ..* ]]; then
        staging_db="${staging_dir}/${rel_db}"
      else
        staging_db="${staging_dir}/dev.db"
      fi
      mkdir -p "$(dirname "$staging_db")"
      cp "$prebuild_backup" "$staging_db"
    fi
  else
    log "[${app_name} 3/6] Database not present locally yet; continuing cleanly."
  fi

  log "[${app_name} 4/6] Running Prisma generate & Next.js build in staging (live stays online)..."
  local phase_a_ok=1
  if (
    cd "$staging_dir"
    if [ -n "$staging_db" ]; then
      DATABASE_URL="file:${staging_db}" npx prisma generate
      DATABASE_URL="file:${staging_db}" npx prisma db push
      DATABASE_URL="file:${staging_db}" NODE_OPTIONS="--max-old-space-size=${CC_BUILD_HEAP_MB:-1024}" npm run build
    else
      npx prisma generate
      NODE_OPTIONS="--max-old-space-size=${CC_BUILD_HEAP_MB:-1024}" npm run build
    fi
  ); then
    :
  else
    phase_a_ok=0
  fi

  if [ "$phase_a_ok" -ne 1 ] || [ ! -f "${staging_dir}/.next/BUILD_ID" ]; then
    log "ERROR [${app_name}]: Staging build failed. Live '${app_name}' was NOT stopped."
    rm -rf "$staging_dir"
    record_summary "$app_name" "FAILED (BUILD)" "$default_port" "$prev_short -> $target_short" "0s"
    return 1
  fi

  if [ -n "$staging_db" ] && [ -f "$staging_db" ]; then
    rm -f "$staging_db" "${staging_db}-wal" "${staging_db}-shm"
  fi

  # Phase B: Brief atomic swap + bootstrap + Redis DB 0 flush + PM2 restart + cache warm
  local stash_created=0
  if [ -n "$(git -C "$repo_dir" status --porcelain --untracked-files=no)" ]; then
    if git -C "$repo_dir" stash push -m "pre-ecosystem-update-${ts}" >/dev/null 2>&1; then
      stash_created=1
    fi
  fi

  local down_start phase_b_ok=1 modules_swapped=0
  down_start="$(date +%s)"

  log "[${app_name} 5/6] Pausing '${app_name}' briefly for atomic swap & schema sync..."
  pm2 stop "$app_name" >/dev/null 2>&1 || true

  if [ -n "$db_file" ] && [ "$db_file" != "REMOTE" ] && [ -f "$db_file" ]; then
    local preswap_backup="${repo_dir}/backups/pre-update-${ts}.db"
    backup_sqlite_file "$repo_dir" "${staging_dir}/node_modules" "$db_file" "$preswap_backup" "better-sqlite3" || phase_b_ok=0
    prune_old_files "${repo_dir}/backups/pre-update-*.db" 10
  fi

  if [ "$phase_b_ok" -eq 1 ] && [ -f "${repo_dir}/scripts/bootstrap-production-safe.mjs" ]; then
    (
      cd "$repo_dir"
      node scripts/bootstrap-production-safe.mjs --pre-push-backup
    ) || phase_b_ok=0
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    if ! git -C "$repo_dir" merge --ff-only "$target_ref" >/dev/null 2>&1; then
      git -C "$repo_dir" reset --hard "$target_ref" >/dev/null 2>&1 || phase_b_ok=0
    fi
    chmod +x "${repo_dir}/update.sh" "${repo_dir}/scripts/setup-redis-100mb.sh" 2>/dev/null || true
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    rm -rf "$rollback_next" "$rollback_prisma"
    if [ -d "${repo_dir}/.next" ]; then
      mv "${repo_dir}/.next" "$rollback_next" || phase_b_ok=0
    fi
    if [ "$phase_b_ok" -eq 1 ]; then
      mv "${staging_dir}/.next" "${repo_dir}/.next" || phase_b_ok=0
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ] && [ -d "${staging_dir}/src/generated/prisma" ]; then
    mkdir -p "${repo_dir}/src/generated"
    if [ -d "${repo_dir}/src/generated/prisma" ]; then
      mv "${repo_dir}/src/generated/prisma" "$rollback_prisma" || phase_b_ok=0
    fi
    if [ "$phase_b_ok" -eq 1 ]; then
      mv "${staging_dir}/src/generated/prisma" "${repo_dir}/src/generated/prisma" || phase_b_ok=0
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ] && [ "$DEPS_CHANGED" -eq 1 ] && [ -d "${staging_dir}/node_modules" ]; then
    rm -rf "$rollback_modules"
    modules_swapped=1
    if [ -d "${repo_dir}/node_modules" ]; then
      mv "${repo_dir}/node_modules" "$rollback_modules" || phase_b_ok=0
    fi
    if [ "$phase_b_ok" -eq 1 ]; then
      mv "${staging_dir}/node_modules" "${repo_dir}/node_modules" || phase_b_ok=0
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    (
      cd "$repo_dir"
      npx prisma db push
      if [ -f "scripts/bootstrap-production-safe.mjs" ]; then
        node scripts/bootstrap-production-safe.mjs
      fi
      if [ -f "scripts/setup-redis-100mb.sh" ]; then
        bash scripts/setup-redis-100mb.sh || true
      fi
    ) || phase_b_ok=0
  fi

  if [ "$phase_b_ok" -eq 1 ] && command -v redis-cli >/dev/null 2>&1 && redis-cli -h 127.0.0.1 -p 6379 ping >/dev/null 2>&1; then
    redis-cli -h 127.0.0.1 -p 6379 -n 0 FLUSHDB ASYNC >/dev/null 2>&1 || true
  fi

  local app_port="$default_port"
  if [ "$phase_b_ok" -eq 1 ]; then
    (
      cd "$repo_dir"
      pm2 flush "$app_name" >/dev/null 2>&1 || true
      pm2 delete "$app_name" >/dev/null 2>&1 || true
      if [ -n "$worker_app_name" ]; then
        pm2 flush "$worker_app_name" >/dev/null 2>&1 || true
        pm2 delete "$worker_app_name" >/dev/null 2>&1 || true
      fi
      pm2 start "$pm2_cfg" --update-env
    ) || phase_b_ok=0
    app_port="$(read_pm2_port "${repo_dir}/${pm2_cfg}" "$default_port")"
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    log "[${app_name} 6/6] Verifying health & warming cache on http://127.0.0.1:${app_port}/..."
    if wait_for_http_health "$app_port" "/" 35; then
      curl -sf -m 15 -X POST "http://127.0.0.1:${app_port}/api/cache/warm" >/dev/null 2>&1 || true
    else
      log "ERROR [${app_name}]: Health check failed on port ${app_port}."
      pm2 logs "$app_name" --lines 30 --nostream || true
      phase_b_ok=0
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    local down_end down_secs
    down_end="$(date +%s)"
    down_secs=$((down_end - down_start))
    rm -rf "$rollback_next" "$rollback_prisma" "$rollback_modules" "$staging_dir"
    ACTIVE_STAGING_DIR=""
    log "SUCCESS [${app_name}]: LIVE on port ${app_port} (${prev_short} -> ${target_short}, swap pause ~${down_secs}s)."
    record_summary "$app_name" "LIVE" "$app_port" "$prev_short -> $target_short" "${down_secs}s"
    return 0
  fi

  # Automatic Rollback
  log "WARNING [${app_name}]: Swap or health check failed. Rolling back automatically..."
  pm2 stop "$app_name" >/dev/null 2>&1 || true
  if [ -n "$worker_app_name" ]; then
    pm2 stop "$worker_app_name" >/dev/null 2>&1 || true
  fi
  git -C "$repo_dir" reset --hard "$prev_sha" >/dev/null 2>&1 || true
  if [ -d "$rollback_next" ] && [ -f "${rollback_next}/BUILD_ID" ]; then
    rm -rf "${repo_dir}/.next"
    mv "$rollback_next" "${repo_dir}/.next"
  fi
  if [ -d "$rollback_prisma" ]; then
    rm -rf "${repo_dir}/src/generated/prisma"
    mv "$rollback_prisma" "${repo_dir}/src/generated/prisma"
  fi
  if [ "$modules_swapped" -eq 1 ] && [ -d "$rollback_modules" ]; then
    rm -rf "${repo_dir}/node_modules"
    mv "$rollback_modules" "${repo_dir}/node_modules"
  fi
  if [ "$stash_created" -eq 1 ]; then
    git -C "$repo_dir" stash pop >/dev/null 2>&1 || true
  fi
  (
    cd "$repo_dir"
    pm2 delete "$app_name" >/dev/null 2>&1 || true
    if [ -n "$worker_app_name" ]; then
      pm2 delete "$worker_app_name" >/dev/null 2>&1 || true
    fi
    pm2 start "$pm2_cfg" --update-env >/dev/null 2>&1 || true
  )
  rm -rf "$staging_dir"
  ACTIVE_STAGING_DIR=""
  record_summary "$app_name" "FAILED (ROLLED BACK)" "$app_port" "$prev_short -> $target_short" "rolled back"
  return 1
}

# ==============================================================================
# STAGE 3: Classic Concepts WhatsApp Hub (ccwhatsapp)
# ==============================================================================

update_ccwhatsapp() {
  local repo_dir="$CCWA_DIR"
  local app_name="ccwhatsapp"
  local worker_app_name="ccwhatsapp-worker"
  local default_port="3007"
  local pm2_cfg="ecosystem.config.cjs"
  local staging_dir="${repo_dir}/.deploy-staging"
  local rollback_next="${repo_dir}/apps/web/.next.rollback"
  local rollback_modules="${repo_dir}/.node_modules.rollback"
  local rollback_submodules="${repo_dir}/.submodules.rollback"
  local ts
  ts="$(date +%Y%m%d_%H%M%S)"

  log ""
  log "=================================================="
  log "[STAGE 3] Updating '${app_name}' (${repo_dir})"
  log "Live '${app_name}' stays ONLINE during staging build."
  log "=================================================="

  mkdir -p "${repo_dir}/data" "${repo_dir}/backups" "${repo_dir}/logs"

  local prev_sha target_ref target_sha prev_short target_short
  prev_sha="$(git -C "$repo_dir" rev-parse HEAD)"
  prev_short="$(git -C "$repo_dir" rev-parse --short HEAD)"
  if ! target_ref="$(resolve_branch_and_fetch "$repo_dir")"; then
    log "ERROR [${app_name}]: Could not resolve remote branch."
    record_summary "$app_name" "FAILED (FETCH)" "$default_port" "$prev_short" "-"
    return 1
  fi
  target_sha="$(git -C "$repo_dir" rev-parse "$target_ref")"
  target_short="$(git -C "$repo_dir" rev-parse --short "$target_ref")"

  if [ "$SKIP_UNCHANGED" -eq 1 ] && [ "$prev_sha" = "$target_sha" ] && [ -f "${repo_dir}/apps/web/.next/BUILD_ID" ]; then
    local existing_port
    existing_port="$(read_pm2_port "${repo_dir}/${pm2_cfg}" "$default_port")"
    log "[${app_name}] Already at ${target_short} with valid .next build; skipping."
    record_summary "$app_name" "SKIPPED (UP TO DATE)" "$existing_port" "$target_short" "0s"
    return 0
  fi

  # Phase A: Staging extract, deps, hot SQLite backup, typecheck, lint & build
  log "[${app_name} 1/6] Preparing staging workspace from ${target_ref}..."
  if ! prepare_staging_dir "$repo_dir" "$target_ref" "$staging_dir"; then
    log "ERROR [${app_name}]: Failed to extract archive into staging. Live site untouched."
    record_summary "$app_name" "FAILED (STAGING)" "$default_port" "$prev_short -> $target_short" "0s"
    return 1
  fi
  update_env_production_domain_safe "${staging_dir}/.env.production"

  log "[${app_name} 2/6] Preparing workspace dependencies in staging..."
  if ! stage_monorepo_deps "$repo_dir" "$staging_dir" "$prev_sha" "$target_ref"; then
    log "ERROR [${app_name}]: Workspace dependency preparation failed. Live site untouched."
    rm -rf "$staging_dir"
    record_summary "$app_name" "FAILED (DEPS)" "$default_port" "$prev_short -> $target_short" "0s"
    return 1
  fi

  local pg_backup_url=""
  pg_backup_url="$(node -e '
    const fs = require("fs");
    const path = require("path");
    const root = process.argv[1];
    for (const f of [".env.production.local", ".env.production", ".env.local", ".env"]) {
      const p = path.join(root, f);
      if (!fs.existsSync(p)) continue;
      for (const raw of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const k = line.slice(0, eq).replace(/^export\s+/, "").trim();
        if (k !== "DATABASE_URL") continue;
        let v = line.slice(eq + 1).trim();
        if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("'\''") && v.endsWith("'\''"))) v = v.slice(1, -1);
        if (v) { process.stdout.write(v); process.exit(0); }
      }
    }
  ' "$repo_dir" || true)"

  local skip_sqlite_backup=0
  case "${pg_backup_url,,}" in
    postgres://*|postgresql://*)
      if [ -f "${repo_dir}/data/.pg-migration-completed.json" ]; then
        skip_sqlite_backup=1
      fi
      ;;
  esac

  if [ "$skip_sqlite_backup" -eq 0 ] && compgen -G "${repo_dir}/data/*.db" >/dev/null 2>&1; then
    local snap_dir="${repo_dir}/backups/pre-update-sqlite-${ts}"
    log "[${app_name} 3/6] Taking hot SQLite VACUUM INTO backup to ${snap_dir}..."
    mkdir -p "$snap_dir"
    if ! NODE_PATH="${staging_dir}/node_modules" node -e '
      const fs = require("fs");
      const path = require("path");
      const { createClient } = require("@libsql/client");
      (async () => {
        const dataDir = process.argv[1];
        const snapDir = process.argv[2];
        const files = fs.readdirSync(dataDir).filter((f) => f.endsWith(".db"));
        for (const f of files) {
          const src = path.resolve(dataDir, f);
          const dest = path.resolve(snapDir, f);
          let backedUp = false;
          const c = createClient({ url: "file:" + src });
          try {
            await c.execute("PRAGMA busy_timeout = 5000;");
            await c.execute({ sql: "VACUUM INTO ?;", args: [dest] });
            if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
              backedUp = true;
            }
          } catch {
            try { await c.execute("PRAGMA wal_checkpoint(PASSIVE);"); } catch {}
          } finally {
            try { c.close(); } catch {}
          }
          if (!backedUp) {
            fs.copyFileSync(src, dest);
          }
        }
      })().catch((err) => { console.error(err); process.exit(1); });
    ' "${repo_dir}/data" "$snap_dir"; then
      log "ERROR [${app_name}]: Hot SQLite backup failed. Live site untouched."
      rm -rf "$staging_dir"
      record_summary "$app_name" "FAILED (BACKUP)" "$default_port" "$prev_short -> $target_short" "0s"
      return 1
    fi
    prune_old_files "${repo_dir}/backups/pre-update-sqlite-*" 10
  elif [ "$skip_sqlite_backup" -eq 0 ]; then
    log "[${app_name} 3/6] No existing data/*.db files yet; skipping hot backup."
  fi

  case "${pg_backup_url,,}" in
    postgres://*|postgresql://*)
      if [ -f "${repo_dir}/data/.pg-migration-completed.json" ] && command -v pg_dump >/dev/null 2>&1; then
        local pg_dump_file="${repo_dir}/backups/pre-update-pg-${ts}.dump"
        if ! run_pg_dump_safe "$pg_backup_url" "$pg_dump_file"; then
          log "ERROR [${app_name}]: Pre-update PostgreSQL pg_dump failed. Live site untouched."
          rm -rf "$staging_dir"
          record_summary "$app_name" "FAILED (PG BACKUP)" "$default_port" "$prev_short -> $target_short" "0s"
          return 1
        fi
        log "[${app_name} 3/6] Online PostgreSQL backup saved to ${pg_dump_file}"
        prune_old_files "${repo_dir}/backups/pre-update-pg-*.dump" 10
      fi
      ;;
  esac

  log "[${app_name} 4/6] Preparing Go toolchain, testing internal Go packages, typechecking & building..."
  local phase_a_ok=1
  if [ -f "${staging_dir}/apps/web/go.mod" ]; then
    export PATH="/usr/local/go/bin:${HOME}/.local/go/bin:${PATH}"
    local go_req_ver="1.26.0"
    local parsed_go_ver
    parsed_go_ver="$(grep -E '^go[[:space:]]+[0-9]+\.[0-9]+' "${staging_dir}/apps/web/go.mod" | head -n 1 | awk '{print $2}' || true)"
    if [ -n "$parsed_go_ver" ]; then
      go_req_ver="$parsed_go_ver"
    fi
    local cur_go_ver=""
    if command -v go >/dev/null 2>&1; then
      cur_go_ver="$(go version 2>/dev/null | sed -n 's/.*go\([0-9][0-9.]*\).*/\1/p' | head -n 1)"
    fi
    if [ -z "$cur_go_ver" ] || [ "$(printf '%s\n%s\n' "$go_req_ver" "$cur_go_ver" | sort -V | head -n 1)" != "$go_req_ver" ]; then
      local go_arch=""
      case "$(uname -m)" in
        aarch64|arm64) go_arch="arm64" ;;
        x86_64|amd64) go_arch="amd64" ;;
      esac
      if [ -n "$go_arch" ]; then
        local go_tag
        go_tag="$(curl -fsSL --max-time 10 "https://go.dev/VERSION?m=text" 2>/dev/null | head -n 1 | tr -d '\r\n' || true)"
        if [ -z "$go_tag" ] || [[ ! "$go_tag" =~ ^go[0-9]+\.[0-9]+ ]]; then
          go_tag="go${go_req_ver}"
        fi
        local tmp_tgz="/tmp/${go_tag}.linux-${go_arch}.tar.gz"
        if curl -fsSL "https://go.dev/dl/${go_tag}.linux-${go_arch}.tar.gz" -o "$tmp_tgz"; then
          if [ -w "/usr/local" ]; then
            rm -rf /usr/local/go && tar -C /usr/local -xzf "$tmp_tgz"
            export PATH="/usr/local/go/bin:${PATH}"
          elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
            sudo rm -rf /usr/local/go && sudo tar -C /usr/local -xzf "$tmp_tgz"
            export PATH="/usr/local/go/bin:${PATH}"
          else
            mkdir -p "${HOME}/.local" && rm -rf "${HOME}/.local/go" && tar -C "${HOME}/.local" -xzf "$tmp_tgz"
            export PATH="${HOME}/.local/go/bin:${PATH}"
          fi
          rm -f "$tmp_tgz"
        else
          phase_a_ok=0
        fi
      else
        phase_a_ok=0
      fi
    fi
    if [ "$phase_a_ok" -eq 1 ]; then
      if (
        cd "${staging_dir}/apps/web"
        go mod download
        go test ./internal/...
      ); then
        :
      else
        phase_a_ok=0
      fi
    fi
  fi

  if [ "$phase_a_ok" -eq 1 ]; then
    if (
      cd "$staging_dir"
      npm run typecheck
      if node -e "const p=require('./package.json'); process.exit(p.scripts && p.scripts.lint ? 0 : 1)" 2>/dev/null; then
        npm run lint
      fi
      DATABASE_URL="" DATABASE_ENGINE="sqlite" DATABASE_DATA_DIR="${staging_dir}/.build-db" NODE_OPTIONS="--max-old-space-size=${CCWA_BUILD_HEAP_MB:-1536}" npm run build
      rm -rf "${staging_dir}/.build-db"
    ); then
      :
    else
      phase_a_ok=0
    fi
  fi

  if [ "$phase_a_ok" -ne 1 ] || [ ! -f "${staging_dir}/apps/web/.next/BUILD_ID" ]; then
    log "ERROR [${app_name}]: Staging checks or build failed. Live '${app_name}' was NOT stopped."
    rm -rf "$staging_dir"
    record_summary "$app_name" "FAILED (BUILD)" "$default_port" "$prev_short -> $target_short" "0s"
    return 1
  fi

  # Phase B: Brief atomic swap + Redis DB 1 flush + PM2 restart + health check
  update_env_production_domain_safe "${repo_dir}/.env.production"

  local stash_created=0
  if [ -n "$(git -C "$repo_dir" status --porcelain --untracked-files=no)" ]; then
    if git -C "$repo_dir" stash push -m "pre-ecosystem-update-${ts}" >/dev/null 2>&1; then
      stash_created=1
    fi
  fi

  local down_start phase_b_ok=1 modules_swapped=0
  down_start="$(date +%s)"

  if [ -n "$worker_app_name" ]; then
    log "[${app_name} 5/6] Pausing '${app_name}' & '${worker_app_name}' briefly for atomic swap..."
    pm2 stop "$app_name" >/dev/null 2>&1 || true
    pm2 stop "$worker_app_name" >/dev/null 2>&1 || true
  else
    log "[${app_name} 5/6] Pausing '${app_name}' briefly for atomic swap..."
    pm2 stop "$app_name" >/dev/null 2>&1 || true
  fi
  pm2 stop ccwhatsapp-go-api >/dev/null 2>&1 || true

  if ! git -C "$repo_dir" merge --ff-only "$target_ref" >/dev/null 2>&1; then
    git -C "$repo_dir" reset --hard "$target_ref" >/dev/null 2>&1 || phase_b_ok=0
  fi
  chmod +x "${repo_dir}/setup.sh" "${repo_dir}/update.sh" "${repo_dir}/update-ecosystem.sh" "${repo_dir}/reset-db.sh" "${repo_dir}/scripts/cleanup-nginx-go-sidecar.sh" 2>/dev/null || true

  if [ "$phase_b_ok" -eq 1 ]; then
    rm -rf "$rollback_next"
    if [ -d "${repo_dir}/apps/web/.next" ]; then
      mv "${repo_dir}/apps/web/.next" "$rollback_next" || phase_b_ok=0
    fi
    if [ "$phase_b_ok" -eq 1 ]; then
      mv "${staging_dir}/apps/web/.next" "${repo_dir}/apps/web/.next" || phase_b_ok=0
    fi
    rm -f "${repo_dir}/bin/ccwhatsapp-go-api" 2>/dev/null || true
  fi

  if [ "$phase_b_ok" -eq 1 ] && [ "$DEPS_CHANGED" -eq 1 ] && [ -d "${staging_dir}/node_modules" ]; then
    rm -rf "$rollback_modules" "$rollback_submodules"
    modules_swapped=1
    if [ -d "${repo_dir}/node_modules" ]; then
      mv "${repo_dir}/node_modules" "$rollback_modules" || phase_b_ok=0
    fi
    if [ "$phase_b_ok" -eq 1 ]; then
      mv "${staging_dir}/node_modules" "${repo_dir}/node_modules" || phase_b_ok=0
    fi
    if [ "$phase_b_ok" -eq 1 ]; then
      mkdir -p "${rollback_submodules}/apps" "${rollback_submodules}/packages"
      local parent pkg_dir pkg_name
      for parent in apps packages; do
        [ -d "${repo_dir}/${parent}" ] || continue
        for pkg_dir in "${repo_dir}/${parent}"/*; do
          [ -d "$pkg_dir" ] || continue
          pkg_name="$(basename "$pkg_dir")"
          if [ -d "${pkg_dir}/node_modules" ]; then
            mv "${pkg_dir}/node_modules" "${rollback_submodules}/${parent}/${pkg_name}" || phase_b_ok=0
          fi
          if [ "$phase_b_ok" -eq 1 ] && [ -d "${staging_dir}/${parent}/${pkg_name}/node_modules" ]; then
            mv "${staging_dir}/${parent}/${pkg_name}/node_modules" "${pkg_dir}/node_modules" || phase_b_ok=0
          fi
        done
      done
      relink_workspace_packages "$repo_dir"
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    case "${pg_backup_url,,}" in
      postgres://*|postgresql://*)
        if [ ! -f "${repo_dir}/data/.pg-migration-completed.json" ] && [ -f "${repo_dir}/scripts/migrate-sqlite-to-postgres.ts" ]; then
          log "[${app_name} 5/6] Running verified one-time SQLite -> PostgreSQL migration (live processes paused)..."
          if ! NODE_ENV=production node "${repo_dir}/node_modules/tsx/dist/cli.mjs" "${repo_dir}/scripts/migrate-sqlite-to-postgres.ts"; then
            log "ERROR [${app_name}]: SQLite -> PostgreSQL migration failed. Triggering automatic rollback..."
            phase_b_ok=0
          fi
        fi
        ;;
    esac
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    flush_redis_from_env "$repo_dir"
  fi

  local app_port="$default_port"
  if [ "$phase_b_ok" -eq 1 ]; then
    (
      cd "$repo_dir"
      pm2 flush "$app_name" >/dev/null 2>&1 || true
      pm2 flush "$worker_app_name" >/dev/null 2>&1 || true
      pm2 delete "$app_name" >/dev/null 2>&1 || true
      pm2 delete "$worker_app_name" >/dev/null 2>&1 || true
      pm2 delete ccwhatsapp-go-api >/dev/null 2>&1 || true
      pm2 start "$pm2_cfg" --update-env
    ) || phase_b_ok=0
    app_port="$(read_pm2_port "${repo_dir}/${pm2_cfg}" "$default_port")"
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    log "[${app_name} 6/6] Verifying /login, /api/version (Go) & webhook health on http://127.0.0.1:${app_port}..."
    if wait_for_http_health "$app_port" "/login" 35; then
      local webhook_code version_code
      webhook_code="$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 "http://127.0.0.1:${app_port}/api/webhooks/whatsapp" || echo "000")"
      version_code="$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 "http://127.0.0.1:${app_port}/api/version" || echo "000")"
      if [ "$version_code" != "200" ]; then
        log "ERROR [${app_name}]: Native Go route /api/version returned HTTP ${version_code}."
        pm2 logs "$app_name" --lines 30 --nostream || true
        phase_b_ok=0
      fi
      case "$webhook_code" in
        200|400|403) ;;
        *)
          log "ERROR [${app_name}]: Webhook endpoint returned HTTP ${webhook_code}."
          pm2 logs "$app_name" --lines 30 --nostream || true
          phase_b_ok=0
          ;;
      esac
    else
      log "ERROR [${app_name}]: /login health check failed on port ${app_port}."
      pm2 logs "$app_name" --lines 30 --nostream || true
      phase_b_ok=0
    fi
  fi

  if [ "$phase_b_ok" -eq 1 ]; then
    local down_end down_secs
    down_end="$(date +%s)"
    down_secs=$((down_end - down_start))
    rm -rf "$rollback_next" "$rollback_modules" "$rollback_submodules" "$staging_dir"
    ACTIVE_STAGING_DIR=""
    if [ -f "/etc/nginx/conf.d/ccwhatsapp-go-tier1-upstream.conf" ] || [ -f "/etc/nginx/snippets/ccwhatsapp-go-tier1-locations.conf" ]; then
      if [ -x "${repo_dir}/scripts/cleanup-nginx-go-sidecar.sh" ] && sudo -n true >/dev/null 2>&1; then
        log "[${app_name}] Removing legacy port-3070 Nginx routing automatically..."
        "${repo_dir}/scripts/cleanup-nginx-go-sidecar.sh" || true
      fi
    fi
    log "SUCCESS [${app_name}]: LIVE on port ${app_port} (${prev_short} -> ${target_short}, swap pause ~${down_secs}s)."
    record_summary "$app_name" "LIVE" "$app_port" "$prev_short -> $target_short" "${down_secs}s"
    return 0
  fi

  # Automatic Rollback
  log "WARNING [${app_name}]: Swap or health check failed. Rolling back automatically..."
  pm2 stop "$app_name" >/dev/null 2>&1 || true
  if [ -n "$worker_app_name" ]; then
    pm2 stop "$worker_app_name" >/dev/null 2>&1 || true
  fi
  git -C "$repo_dir" reset --hard "$prev_sha" >/dev/null 2>&1 || true
  if [ -d "$rollback_next" ] && [ -f "${rollback_next}/BUILD_ID" ]; then
    rm -rf "${repo_dir}/apps/web/.next"
    mv "$rollback_next" "${repo_dir}/apps/web/.next"
  fi
  if [ "$modules_swapped" -eq 1 ] && [ -d "$rollback_modules" ]; then
    rm -rf "${repo_dir}/node_modules"
    mv "$rollback_modules" "${repo_dir}/node_modules"
    local dir_prefix sub_nm pkg_name
    for dir_prefix in apps packages; do
      if [ -d "${rollback_submodules}/${dir_prefix}" ]; then
        for sub_nm in "${rollback_submodules}/${dir_prefix}"/*; do
          [ -e "$sub_nm" ] || continue
          pkg_name="$(basename "$sub_nm")"
          rm -rf "${repo_dir}/${dir_prefix}/${pkg_name}/node_modules"
          mv "$sub_nm" "${repo_dir}/${dir_prefix}/${pkg_name}/node_modules"
        done
      fi
    done
    rm -rf "$rollback_submodules"
    relink_workspace_packages "$repo_dir"
  fi
  if [ "$stash_created" -eq 1 ]; then
    git -C "$repo_dir" stash pop >/dev/null 2>&1 || true
  fi
  (
    cd "$repo_dir"
    pm2 delete "$app_name" >/dev/null 2>&1 || true
    if [ -n "$worker_app_name" ]; then
      pm2 delete "$worker_app_name" >/dev/null 2>&1 || true
    fi
    pm2 start "$pm2_cfg" --update-env >/dev/null 2>&1 || true
  )
  rm -rf "$staging_dir"
  ACTIVE_STAGING_DIR=""
  record_summary "$app_name" "FAILED (ROLLED BACK)" "$app_port" "$prev_short -> $target_short" "rolled back"
  return 1
}

# ==============================================================================
# Execute Ecosystem Update in Canonical Order
# ==============================================================================

log "=================================================="
log "Classic Concepts Ecosystem Low-Downtime Update"
log "Root: ${ECOSYSTEM_ROOT}"
log "Order: classicedge -> classicconcepts -> ccwhatsapp"
log "=================================================="

OVERALL_FAILED=0

if [ "$RUN_CE53" -eq 1 ]; then
  if ! update_classicedge; then
    OVERALL_FAILED=1
    if [ "$CONTINUE_ON_ERROR" -ne 1 ]; then
      log "Stopping ecosystem update after classicedge failure (pass --continue-on-error to continue)."
      RUN_CC=0
      RUN_CCWA=0
    fi
  fi
fi

if [ "$RUN_CC" -eq 1 ]; then
  if ! update_classicconcepts; then
    OVERALL_FAILED=1
    if [ "$CONTINUE_ON_ERROR" -ne 1 ]; then
      log "Stopping ecosystem update after classicconcepts failure (pass --continue-on-error to continue)."
      RUN_CCWA=0
    fi
  fi
fi

if [ "$RUN_CCWA" -eq 1 ]; then
  if ! update_ccwhatsapp; then
    OVERALL_FAILED=1
  fi
fi

pm2 save >/dev/null 2>&1 || true

ECOSYSTEM_END_EPOCH="$(date +%s)"
ECOSYSTEM_TOTAL_SECS=$((ECOSYSTEM_END_EPOCH - ECOSYSTEM_START_EPOCH))

log ""
log "=================================================="
log "ECOSYSTEM UPDATE SUMMARY (Total time: ${ECOSYSTEM_TOTAL_SECS}s)"
log "=================================================="
idx=0
while [ "$idx" -lt "${#SUMMARY_APPS[@]}" ]; do
  printf '  %-16s | %-20s | port %-5s | pause %-11s | %s\n' \
    "${SUMMARY_APPS[$idx]}" \
    "${SUMMARY_STATUS[$idx]}" \
    "${SUMMARY_PORTS[$idx]}" \
    "${SUMMARY_DOWNTIME[$idx]}" \
    "${SUMMARY_REVS[$idx]}"
  idx=$((idx + 1))
done
log "=================================================="

if [ "$OVERALL_FAILED" -ne 0 ]; then
  exit 1
fi

exit 0
}
