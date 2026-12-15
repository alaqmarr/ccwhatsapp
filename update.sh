#!/usr/bin/env bash
{
set -Eeuo pipefail

APP_NAME="ccwhatsapp"
WORKER_APP_NAME="ccwhatsapp-worker"
DEFAULT_PORT="3007"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

LOCK_DIR="${SCRIPT_DIR}/.update.lock"
STAGING_DIR="${SCRIPT_DIR}/.deploy-staging"
ROLLBACK_NEXT="${SCRIPT_DIR}/apps/web/.next.rollback"
ROLLBACK_MODULES="${SCRIPT_DIR}/.node_modules.rollback"
ROLLBACK_SUBMODULES="${SCRIPT_DIR}/.submodules.rollback"

LOCK_ACQUIRED=0
SWAP_STARTED=0
STASH_CREATED=0
DEPS_CHANGED=0
MODULES_SWAPPED=0
PREV_GIT_SHA=""
DOWN_START_EPOCH=0

log() {
  printf '%s\n' "$*"
}

read_repo_env_value() {
  local base_dir="$1"
  local target_key="$2"
  node -e '
    const fs = require("fs");
    const path = require("path");
    const root = process.argv[1];
    const keyName = process.argv[2];
    const files = [".env.production.local", ".env.production", ".env.local", ".env"];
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
        if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("'\''") && v.endsWith("'\''"))) {
          v = v.slice(1, -1);
        }
        if (v) {
          process.stdout.write(v);
          process.exit(0);
        }
      }
    }
  ' "$base_dir" "$target_key"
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
    log "      -> Retrying PostgreSQL backup via PGDATABASE env after host-split rc=${rc}..."
  else
    log "      -> Using PGDATABASE env for PostgreSQL backup (non-standard DATABASE_URL syntax)..."
  fi
  PGDATABASE="$pg_url" pg_dump -Fc -f "$dump_file"
}

flush_redis_from_env() {
  local base_dir="$1"
  local redis_url
  redis_url="$(read_repo_env_value "$base_dir" "REDIS_URL" || true)"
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
    log "ERROR: Another update process (PID ${old_pid}) is already running."
    exit 1
  fi

  log "NOTE: Removing stale lock from finished update process..."
  rm -rf "$LOCK_DIR"
  mkdir "$LOCK_DIR"
  echo "$$" > "${LOCK_DIR}/pid"
  LOCK_ACQUIRED=1
}

cleanup_on_exit() {
  rm -rf "$STAGING_DIR" 2>/dev/null || true
  if [ "$LOCK_ACQUIRED" -eq 1 ]; then
    rm -rf "$LOCK_DIR" 2>/dev/null || true
  fi
}

preflight_fail_handler() {
  local exit_code=$?
  local fail_line="${BASH_LINENO[0]:-?}"
  local fail_func="${FUNCNAME[1]:-main}"
  trap - ERR
  log ""
  log "=================================================="
  log "ERROR: Update pre-flight/staging build failed (exit ${exit_code} at line ${fail_line} in ${fail_func})."
  log "Live '${APP_NAME}' on port 3007 was NOT stopped or modified."
  log "=================================================="
  cleanup_on_exit
  exit "$exit_code"
}

rollback_live() {
  local exit_code=$?
  trap - ERR
  log ""
  log "=================================================="
  log "WARNING: Swap or health check failed! Rolling back '${APP_NAME}' automatically..."
  log "=================================================="

  pm2 stop "${APP_NAME}" >/dev/null 2>&1 || true
  pm2 stop "${WORKER_APP_NAME}" >/dev/null 2>&1 || true
  pm2 stop ccwhatsapp-go-api >/dev/null 2>&1 || true

  if [ -n "$PREV_GIT_SHA" ]; then
    git reset --hard "$PREV_GIT_SHA" >/dev/null 2>&1 || true
    if [ "$STASH_CREATED" -eq 1 ]; then
      git stash pop >/dev/null 2>&1 || true
    fi
  fi

  if [ -d "${ROLLBACK_NEXT}" ] && [ -f "${ROLLBACK_NEXT}/BUILD_ID" ]; then
    rm -rf "${SCRIPT_DIR}/apps/web/.next"
    mv "${ROLLBACK_NEXT}" "${SCRIPT_DIR}/apps/web/.next"
  fi

  if [ "$MODULES_SWAPPED" -eq 1 ] && [ -d "${ROLLBACK_MODULES}" ]; then
    rm -rf "${SCRIPT_DIR}/node_modules"
    mv "${ROLLBACK_MODULES}" "${SCRIPT_DIR}/node_modules"
    for dir_prefix in apps packages; do
      if [ -d "${ROLLBACK_SUBMODULES}/${dir_prefix}" ]; then
        for sub_nm in "${ROLLBACK_SUBMODULES}/${dir_prefix}"/*; do
          [ -e "$sub_nm" ] || continue
          pkg_name="$(basename "$sub_nm")"
          rm -rf "${SCRIPT_DIR}/${dir_prefix}/${pkg_name}/node_modules"
          mv "$sub_nm" "${SCRIPT_DIR}/${dir_prefix}/${pkg_name}/node_modules"
        done
      fi
    done
    rm -rf "${ROLLBACK_SUBMODULES}"
  fi

  pm2 delete "${APP_NAME}" >/dev/null 2>&1 || true
  pm2 delete "${WORKER_APP_NAME}" >/dev/null 2>&1 || true
  pm2 delete ccwhatsapp-go-api >/dev/null 2>&1 || true
  if pm2 start ecosystem.config.cjs --update-env >/dev/null 2>&1; then
    pm2 save >/dev/null 2>&1 || true
    log "Rollback complete: previous '${APP_NAME}' build is running again."
  else
    log "CRITICAL: Automatic rollback could not start PM2. Check 'pm2 logs ${APP_NAME}'."
  fi

  cleanup_on_exit
  exit "$exit_code"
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
      log "      -> npm install hit a stale directory state (such as ENOTEMPTY). Cleaning node_modules and retrying..."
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

clone_node_modules_to_staging() {
  if cp -al "${SCRIPT_DIR}/node_modules" "${STAGING_DIR}/node_modules" 2>/dev/null; then
    for parent in apps packages; do
      [ -d "${SCRIPT_DIR}/${parent}" ] || continue
      for pkg_dir in "${SCRIPT_DIR}/${parent}"/*; do
        [ -d "${pkg_dir}/node_modules" ] || continue
        local pkg_name
        pkg_name="$(basename "$pkg_dir")"
        [ -d "${STAGING_DIR}/${parent}/${pkg_name}" ] || continue
        cp -al "${pkg_dir}/node_modules" "${STAGING_DIR}/${parent}/${pkg_name}/node_modules" 2>/dev/null || cp -a "${pkg_dir}/node_modules" "${STAGING_DIR}/${parent}/${pkg_name}/node_modules"
      done
    done
  else
    rm -rf "${STAGING_DIR}/node_modules"
    cp -a "${SCRIPT_DIR}/node_modules" "${STAGING_DIR}/node_modules"
    for parent in apps packages; do
      [ -d "${SCRIPT_DIR}/${parent}" ] || continue
      for pkg_dir in "${SCRIPT_DIR}/${parent}"/*; do
        [ -d "${pkg_dir}/node_modules" ] || continue
        local pkg_name
        pkg_name="$(basename "$pkg_dir")"
        [ -d "${STAGING_DIR}/${parent}/${pkg_name}" ] || continue
        rm -rf "${STAGING_DIR}/${parent}/${pkg_name}/node_modules"
        cp -a "${pkg_dir}/node_modules" "${STAGING_DIR}/${parent}/${pkg_name}/node_modules"
      done
    done
  fi
  relink_workspace_packages "$STAGING_DIR"
}

run_hot_sqlite_backup() {
  local pg_url
  pg_url="$(read_repo_env_value "$SCRIPT_DIR" "DATABASE_URL" || true)"
  case "${pg_url,,}" in
    postgres://*|postgresql://*)
      if [ -f "${SCRIPT_DIR}/data/.pg-migration-completed.json" ]; then
        return 0
      fi
      ;;
  esac
  mkdir -p backups
  if ! compgen -G "data/*.db" >/dev/null 2>&1; then
    log "[3/7] No existing data/*.db files yet (will initialize automatically on start)."
    return 0
  fi

  local snap_dir="backups/pre-update-sqlite-$(date +%Y%m%d_%H%M%S)"
  mkdir -p "$snap_dir"

  local node_modules_path="${STAGING_DIR}/node_modules"
  NODE_PATH="$node_modules_path" node -e '
    const fs = require("fs");
    const path = require("path");
    const { createClient } = require("@libsql/client");
    (async () => {
      const snapDir = path.resolve(process.argv[1]);
      const files = fs.readdirSync("data").filter((f) => f.endsWith(".db"));
      for (const f of files) {
        const src = path.resolve("data", f);
        const dest = path.join(snapDir, f);
        let backedUp = false;
        const c = createClient({ url: "file:" + src });
        try {
          await c.execute("PRAGMA busy_timeout = 5000;");
          await c.execute({ sql: "VACUUM INTO ?;", args: [dest] });
          if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
            backedUp = true;
          }
        } catch {
          try {
            await c.execute("PRAGMA wal_checkpoint(PASSIVE);");
          } catch {}
        } finally {
          try { c.close(); } catch {}
        }
        if (!backedUp) {
          fs.copyFileSync(src, dest);
        }
      }
    })().catch((err) => { console.error(err); process.exit(1); });
  ' "$snap_dir"

  log "[3/7] Online SQLite backup saved to ${snap_dir} (zero server pause)"
  ls -1dt backups/pre-update-sqlite-* 2>/dev/null | tail -n +6 | xargs -r rm -rf || true
}

run_hot_postgres_backup_if_active() {
  local pg_url
  pg_url="$(read_repo_env_value "$SCRIPT_DIR" "DATABASE_URL" || true)"
  case "${pg_url,,}" in
    postgres://*|postgresql://*) ;;
    *) return 0 ;;
  esac
  if [ ! -f "${SCRIPT_DIR}/data/.pg-migration-completed.json" ]; then
    return 0
  fi
  if ! command -v pg_dump >/dev/null 2>&1; then
    return 0
  fi
  mkdir -p backups
  local dump_file="backups/pre-update-pg-$(date +%Y%m%d_%H%M%S).dump"
  run_pg_dump_safe "$pg_url" "$dump_file"
  log "[3/7] Online PostgreSQL backup saved to ${dump_file}"
  if command -v node >/dev/null 2>&1 && [ -f "${SCRIPT_DIR}/scripts/upload-backup-to-gdrive.mjs" ]; then
    node "${SCRIPT_DIR}/scripts/upload-backup-to-gdrive.mjs" "${SCRIPT_DIR}/${dump_file}" "PRE_UPDATE_AUTO" || true
  fi
  ls -1dt backups/pre-update-pg-*.dump 2>/dev/null | tail -n +6 | xargs -r rm -f || true
}

wait_for_port_health() {
  local port="$1"
  local attempt=0
  local max_attempts=30
  while [ "$attempt" -lt "$max_attempts" ]; do
    local login_code
    login_code="$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 "http://127.0.0.1:${port}/login" || echo "000")"
    if [ "$login_code" = "200" ] || [ "$login_code" = "302" ] || [ "$login_code" = "307" ]; then
      local webhook_code
      webhook_code="$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 "http://127.0.0.1:${port}/api/webhooks/whatsapp" || echo "000")"
      if [ "$webhook_code" = "400" ] || [ "$webhook_code" = "403" ] || [ "$webhook_code" = "200" ]; then
        return 0
      fi
    fi
    attempt=$((attempt + 1))
    sleep 1
  done
  return 1
}

ensure_go_toolchain() {
  local base_dir="$1"
  export PATH="/usr/local/go/bin:${HOME}/.local/go/bin:${PATH}"

  local req_ver="1.26.0"
  if [ -f "${base_dir}/apps/web/go.mod" ]; then
    local parsed_ver
    parsed_ver="$(grep -E '^go[[:space:]]+[0-9]+\.[0-9]+' "${base_dir}/apps/web/go.mod" | head -n 1 | awk '{print $2}' || true)"
    if [ -n "$parsed_ver" ]; then
      req_ver="$parsed_ver"
    fi
  fi

  local cur_ver=""
  if command -v go >/dev/null 2>&1; then
    cur_ver="$(go version 2>/dev/null | sed -n 's/.*go\([0-9][0-9.]*\).*/\1/p' | head -n 1)"
    if [ -n "$cur_ver" ] && [ "$(printf '%s\n%s\n' "$req_ver" "$cur_ver" | sort -V | head -n 1)" = "$req_ver" ]; then
      return 0
    fi
  fi

  if [ "$(uname -s)" != "Linux" ]; then
    log "ERROR: Go >= ${req_ver} is required to compile Next.js Go routes."
    return 1
  fi

  local go_arch=""
  case "$(uname -m)" in
    aarch64|arm64) go_arch="arm64" ;;
    x86_64|amd64) go_arch="amd64" ;;
    *)
      log "ERROR: Unsupported architecture for auto Go install: $(uname -m)"
      return 1
      ;;
  esac

  local go_tag=""
  go_tag="$(curl -fsSL --max-time 10 "https://go.dev/VERSION?m=text" 2>/dev/null | head -n 1 | tr -d '\r\n' || true)"
  if [ -z "$go_tag" ] || [[ ! "$go_tag" =~ ^go[0-9]+\.[0-9]+ ]]; then
    go_tag="go${req_ver}"
  fi

  local dl_url="https://go.dev/dl/${go_tag}.linux-${go_arch}.tar.gz"
  local tmp_tgz="/tmp/${go_tag}.linux-${go_arch}.tar.gz"
  log "      -> Installing Go toolchain (${go_tag}, linux-${go_arch}) automatically..."
  curl -fsSL "$dl_url" -o "$tmp_tgz"

  if [ -w "/usr/local" ] || { command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; }; then
    if [ -w "/usr/local" ]; then
      rm -rf /usr/local/go
      tar -C /usr/local -xzf "$tmp_tgz"
    else
      sudo rm -rf /usr/local/go
      sudo tar -C /usr/local -xzf "$tmp_tgz"
    fi
    export PATH="/usr/local/go/bin:${PATH}"
  else
    mkdir -p "${HOME}/.local"
    rm -rf "${HOME}/.local/go"
    tar -C "${HOME}/.local" -xzf "$tmp_tgz"
    export PATH="${HOME}/.local/go/bin:${PATH}"
  fi
  rm -f "$tmp_tgz"
  log "      -> Go ready: $(go version)"
}

for cmd in git node npm pm2 curl tar; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    log "ERROR: Required command '${cmd}' not found in PATH."
    exit 1
  fi
done

acquire_lock
trap cleanup_on_exit EXIT
trap preflight_fail_handler ERR

log "=================================================="
log "Starting Zero-Downtime-Build Update (${APP_NAME})"
log "Live site stays ONLINE while building in staging."
log "=================================================="

mkdir -p data backups logs

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "master")"
if [ -z "$CURRENT_BRANCH" ] || [ "$CURRENT_BRANCH" = "HEAD" ]; then
  CURRENT_BRANCH="master"
fi
PREV_GIT_SHA="$(git rev-parse HEAD)"

# ------------------------------------------------------------------
# PHASE A: Pull, Install, Hot-Backup & Build in Staging (LIVE IS UP)
# ------------------------------------------------------------------
log "[1/7] Fetching origin/${CURRENT_BRANCH} & preparing staging workspace..."
git fetch origin "$CURRENT_BRANCH"
TARGET_REF="origin/${CURRENT_BRANCH}"

rm -rf "$STAGING_DIR"
mkdir -p "$STAGING_DIR"
git archive "$TARGET_REF" | tar -x -C "$STAGING_DIR"

for env_file in .env .env.production .env.local .env.production.local; do
  if [ -f "${SCRIPT_DIR}/${env_file}" ]; then
    cp "${SCRIPT_DIR}/${env_file}" "${STAGING_DIR}/${env_file}"
  fi
done
update_env_production_domain_safe "${STAGING_DIR}/.env.production"

log "[2/7] Preparing dependencies inside staging (live node_modules untouched)..."
if [ ! -d "${SCRIPT_DIR}/node_modules/next" ] || [ ! -f "${SCRIPT_DIR}/node_modules/next/package.json" ]; then
  DEPS_CHANGED=1
elif [ "$(uname -s)" = "Linux" ] && ls "${SCRIPT_DIR}"/node_modules/@next/swc-win32-* >/dev/null 2>&1; then
  DEPS_CHANGED=1
elif git diff --name-only "$PREV_GIT_SHA" "$TARGET_REF" | grep -qE '(^|/)(package\.json|package-lock\.json)$'; then
  DEPS_CHANGED=1
elif has_missing_declared_deps "$SCRIPT_DIR" "$STAGING_DIR"; then
  DEPS_CHANGED=1
fi

if [ "$DEPS_CHANGED" -eq 0 ]; then
  log "      -> Dependencies unchanged; cloning node_modules into staging via hardlinks..."
  clone_node_modules_to_staging
else
  log "      -> Dependencies changed or incomplete; running clean npm install inside staging..."
  install_workspace_deps_in "$STAGING_DIR"
fi

run_hot_sqlite_backup
run_hot_postgres_backup_if_active

log "[4/7] Preparing Go toolchain, testing internal Go packages & building Next.js (live remains online)..."
ensure_go_toolchain "$STAGING_DIR"
(
  cd "$STAGING_DIR"
  if [ -f "${STAGING_DIR}/apps/web/go.mod" ]; then
    (
      cd "${STAGING_DIR}/apps/web"
      go mod download
      go test ./internal/...
    )
  fi
  npm run typecheck
  if node -e "const p=require('./package.json'); process.exit(p.scripts && p.scripts.lint ? 0 : 1)" 2>/dev/null; then
    npm run lint
  fi
  DATABASE_URL="" DATABASE_ENGINE="sqlite" DATABASE_DATA_DIR="${STAGING_DIR}/.build-db" NODE_OPTIONS="--max-old-space-size=1536" npm run build
  rm -rf "${STAGING_DIR}/.build-db"
)

if [ ! -f "${STAGING_DIR}/apps/web/.next/BUILD_ID" ]; then
  log "ERROR: Staging build completed without apps/web/.next/BUILD_ID."
  exit 1
fi
log "      -> Staging build verified! Ready for quick final swap on port 3007."

# ------------------------------------------------------------------
# PHASE B: Fast Swap & Health Check with Auto-Rollback (~2-4s pause)
# ------------------------------------------------------------------
trap - ERR
SWAP_STARTED=1

update_env_production_domain_safe "${SCRIPT_DIR}/.env.production"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  git stash push -m "pre-update-$(date +%Y%m%d_%H%M%S)" >/dev/null 2>&1 && STASH_CREATED=1 || true
fi

trap rollback_live ERR

DOWN_START_EPOCH="$(date +%s)"
log "[5/7] Pausing '${APP_NAME}' & '${WORKER_APP_NAME}' briefly for final swap..."
if pm2 describe "${APP_NAME}" >/dev/null 2>&1; then
  pm2 stop "${APP_NAME}" || true
fi
if pm2 describe "${WORKER_APP_NAME}" >/dev/null 2>&1; then
  pm2 stop "${WORKER_APP_NAME}" || true
fi
if pm2 describe ccwhatsapp-go-api >/dev/null 2>&1; then
  pm2 stop ccwhatsapp-go-api || true
fi

log "[6/7] Swapping verified build into place & starting '${APP_NAME}'..."
if ! git merge --ff-only "$TARGET_REF" >/dev/null 2>&1; then
  git reset --hard "$TARGET_REF"
fi
chmod +x setup.sh update.sh reset-db.sh scripts/cleanup-nginx-go-sidecar.sh 2>/dev/null || true

rm -rf "$ROLLBACK_NEXT"
if [ -d "${SCRIPT_DIR}/apps/web/.next" ]; then
  mv "${SCRIPT_DIR}/apps/web/.next" "$ROLLBACK_NEXT"
fi
mv "${STAGING_DIR}/apps/web/.next" "${SCRIPT_DIR}/apps/web/.next"
rm -f "${SCRIPT_DIR}/bin/ccwhatsapp-go-api" 2>/dev/null || true

if [ "$DEPS_CHANGED" -eq 1 ] && [ -d "${STAGING_DIR}/node_modules" ]; then
  rm -rf "$ROLLBACK_MODULES" "$ROLLBACK_SUBMODULES"
  MODULES_SWAPPED=1
  if [ -d "${SCRIPT_DIR}/node_modules" ]; then
    mv "${SCRIPT_DIR}/node_modules" "$ROLLBACK_MODULES"
  fi
  mv "${STAGING_DIR}/node_modules" "${SCRIPT_DIR}/node_modules"

  mkdir -p "${ROLLBACK_SUBMODULES}/apps" "${ROLLBACK_SUBMODULES}/packages"
  for parent in apps packages; do
    [ -d "${SCRIPT_DIR}/${parent}" ] || continue
    for pkg_dir in "${SCRIPT_DIR}/${parent}"/*; do
      [ -d "$pkg_dir" ] || continue
      pkg_name="$(basename "$pkg_dir")"
      if [ -d "${pkg_dir}/node_modules" ]; then
        mv "${pkg_dir}/node_modules" "${ROLLBACK_SUBMODULES}/${parent}/${pkg_name}"
      fi
      if [ -d "${STAGING_DIR}/${parent}/${pkg_name}/node_modules" ]; then
        mv "${STAGING_DIR}/${parent}/${pkg_name}/node_modules" "${pkg_dir}/node_modules"
      fi
    done
  done
  relink_workspace_packages "$SCRIPT_DIR"
fi

PG_MIGRATE_URL="$(read_repo_env_value "$SCRIPT_DIR" "DATABASE_URL" || true)"
case "${PG_MIGRATE_URL,,}" in
  postgres://*|postgresql://*)
    if [ ! -f "${SCRIPT_DIR}/data/.pg-migration-completed.json" ] && [ -f "${SCRIPT_DIR}/scripts/migrate-sqlite-to-postgres.ts" ]; then
      log "[PG-MIGRATE] Running verified one-time SQLite -> PostgreSQL migration (live processes paused)..."
      NODE_ENV=production node "${SCRIPT_DIR}/node_modules/tsx/dist/cli.mjs" "${SCRIPT_DIR}/scripts/migrate-sqlite-to-postgres.ts"
    fi
    ;;
esac

flush_redis_from_env "$SCRIPT_DIR"

pm2 flush "${APP_NAME}" >/dev/null 2>&1 || true
pm2 flush "${WORKER_APP_NAME}" >/dev/null 2>&1 || true
pm2 flush ccwhatsapp-go-api >/dev/null 2>&1 || true
if pm2 describe "${APP_NAME}" >/dev/null 2>&1; then
  pm2 delete "${APP_NAME}" >/dev/null 2>&1 || true
fi
if pm2 describe "${WORKER_APP_NAME}" >/dev/null 2>&1; then
  pm2 delete "${WORKER_APP_NAME}" >/dev/null 2>&1 || true
fi
if pm2 describe ccwhatsapp-go-api >/dev/null 2>&1; then
  pm2 delete ccwhatsapp-go-api >/dev/null 2>&1 || true
fi
pm2 start ecosystem.config.cjs --update-env
pm2 save >/dev/null 2>&1 || true

APP_PORT="$(node -e "console.log(require('./ecosystem.config.cjs').apps[0].env.PORT || '${DEFAULT_PORT}')")"
log "[7/7] Verifying '${APP_NAME}' health (Next.js + native Go routes) on http://127.0.0.1:${APP_PORT}..."

if wait_for_port_health "$APP_PORT"; then
  ver_code="$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 "http://127.0.0.1:${APP_PORT}/api/version" || echo "000")"
  if [ "$ver_code" != "200" ]; then
    log "ERROR: Native Go route /api/version returned HTTP ${ver_code} on port ${APP_PORT}."
    pm2 logs "${APP_NAME}" --lines 30 --nostream || true
    false
  fi
  trap - ERR
  DOWN_END_EPOCH="$(date +%s)"
  DOWN_SECS=$((DOWN_END_EPOCH - DOWN_START_EPOCH))
  rm -rf "$ROLLBACK_NEXT" "$ROLLBACK_MODULES" "$ROLLBACK_SUBMODULES"
  log "=================================================="
  log "SUCCESS: '${APP_NAME}' updated & LIVE on port ${APP_PORT}!"
  log "Total restart window: ~${DOWN_SECS}s (chats, contacts, templates & DB intact)."
  if [ "${SKIP_PERF_CHECK:-0}" != "1" ] && [ -f "${SCRIPT_DIR}/scripts/perf-check.mjs" ]; then
    log "[PERF] Running read-only post-deploy performance check (zero dummy data, zero DB writes)..."
    if ! node "${SCRIPT_DIR}/scripts/perf-check.mjs" --base-url "http://127.0.0.1:${APP_PORT}"; then
      log "WARNING: Post-deploy performance check reported unexpected errors. Inspect logs above."
    fi
  fi
  if [ -f "/etc/nginx/conf.d/ccwhatsapp-go-tier1-upstream.conf" ] || [ -f "/etc/nginx/snippets/ccwhatsapp-go-tier1-locations.conf" ]; then
    if [ -x "${SCRIPT_DIR}/scripts/cleanup-nginx-go-sidecar.sh" ] && sudo -n true >/dev/null 2>&1; then
      log "Removing legacy port-3070 Nginx routing automatically..."
      if "${SCRIPT_DIR}/scripts/cleanup-nginx-go-sidecar.sh"; then
        log "Legacy port-3070 Nginx rules removed; traffic routes directly to 127.0.0.1:${APP_PORT}."
      else
        log "NOTE: Automatic Nginx cleanup failed; run './scripts/cleanup-nginx-go-sidecar.sh' manually."
      fi
    else
      log "NOTE: Old port-3070 Nginx routing detected. Run './scripts/cleanup-nginx-go-sidecar.sh' once to route all Nginx sites directly to ${APP_PORT}."
    fi
  fi
  log "=================================================="
else
  log "ERROR: '${APP_NAME}' failed post-restart health check on port ${APP_PORT}."
  pm2 logs "${APP_NAME}" --lines 30 --nostream || true
  false
fi

exit 0
}
