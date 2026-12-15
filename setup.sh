#!/usr/bin/env bash
{
set -euo pipefail

APP_NAME="ccwhatsapp"
DEFAULT_PORT="3007"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

install_workspace_deps() {
  # 1. Remove any orphaned npm atomic-rename temp directories (.next-*, .libsql-*, etc.) that trigger ENOTEMPTY
  if [ -d "node_modules" ]; then
    find node_modules apps packages -maxdepth 3 -name ".*-*" -exec rm -rf {} + 2>/dev/null || true
    # If Windows optional binaries were copied onto Linux or next/package.json is broken, wipe node_modules cleanly
    if [ "$(uname -s)" = "Linux" ] && { ls node_modules/@next/swc-win32-* >/dev/null 2>&1 || { [ -d "node_modules/next" ] && [ ! -f "node_modules/next/package.json" ]; }; }; then
      echo "      -> Detected incomplete or cross-platform node_modules; cleaning before install..."
      rm -rf node_modules apps/*/node_modules packages/*/node_modules
    fi
  fi

  # 2. Install workspace dependencies (including TypeScript & Tailwind build devDependencies)
  if ! NODE_ENV=development npm install --include=dev --no-audit --no-fund --legacy-peer-deps; then
    echo "      -> npm install hit a stale directory state (such as ENOTEMPTY). Cleaning node_modules and retrying..."
    rm -rf node_modules apps/*/node_modules packages/*/node_modules
    npm cache verify >/dev/null 2>&1 || true
    if ! NODE_ENV=development npm install --include=dev --no-audit --no-fund --legacy-peer-deps; then
      echo "      -> Retrying with fresh Linux package-lock resolution..."
      rm -rf node_modules apps/*/node_modules packages/*/node_modules package-lock.json
      NODE_ENV=development npm install --include=dev --no-audit --no-fund --legacy-peer-deps
    fi
  fi
}

echo "=================================================="
echo "Classic Concepts WhatsApp Desk - First-Time Setup"
echo "PM2 Process: ${APP_NAME} | Default Port: ${DEFAULT_PORT}"
echo "=================================================="

# 1. Verify Node.js & npm
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js (>= 20) is not installed. Please install Node.js 20/22 LTS first."
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "ERROR: Node.js >= 20 is required (found $(node -v))."
  exit 1
fi
echo "[1/7] Node.js $(node -v) & npm $(npm -v) verified."

# 2. Ensure Go toolchain (>= required in apps/web/go.mod) & PM2 are installed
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
    echo "ERROR: Go >= ${req_ver} is required to compile Next.js Go routes."
    return 1
  fi

  local go_arch=""
  case "$(uname -m)" in
    aarch64|arm64) go_arch="arm64" ;;
    x86_64|amd64) go_arch="amd64" ;;
    *)
      echo "ERROR: Unsupported architecture for auto Go install: $(uname -m)"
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
  echo "      -> Installing Go toolchain (${go_tag}, linux-${go_arch})..."
  curl -fsSL "$dl_url" -o "$tmp_tgz"
  if [ -w "/usr/local" ]; then
    rm -rf /usr/local/go
    tar -C /usr/local -xzf "$tmp_tgz"
    export PATH="/usr/local/go/bin:${PATH}"
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo rm -rf /usr/local/go
    sudo tar -C /usr/local -xzf "$tmp_tgz"
    export PATH="/usr/local/go/bin:${PATH}"
  else
    mkdir -p "${HOME}/.local"
    rm -rf "${HOME}/.local/go"
    tar -C "${HOME}/.local" -xzf "$tmp_tgz"
    export PATH="${HOME}/.local/go/bin:${PATH}"
  fi
  rm -f "$tmp_tgz"
  echo "      -> Go ready: $(go version)"
}

ensure_go_toolchain "$SCRIPT_DIR"

if ! command -v pm2 >/dev/null 2>&1; then
  echo "[2/7] Installing PM2 globally..."
  npm install -g pm2
else
  echo "[2/7] PM2 $(pm2 -v) already installed."
fi

# 3. Prepare runtime directories (SQLite databases, daily backups, PM2 logs)
mkdir -p data backups logs
chmod +x setup.sh update.sh 2>/dev/null || true
echo "[3/7] Runtime folders ready (./data, ./backups, ./logs)."

# 4. Prepare .env.production if not yet created
if [ ! -f ".env.production" ]; then
  if [ -f ".env.production.example" ]; then
    cp .env.production.example .env.production
    echo "[4/7] Created .env.production from .env.production.example."
    echo "      -> Edit .env.production anytime to add credentials."
  fi
else
  echo "[4/7] Found existing .env.production."
fi

# 5. Check Redis availability (optional; auto-falls back to 100MB in-memory LRU)
if command -v redis-cli >/dev/null 2>&1 && redis-cli -h 127.0.0.1 -p 6379 ping >/dev/null 2>&1; then
  echo "[5/7] Local Redis server is online (using isolated DB /1 for ccwhatsapp)."
else
  echo "[5/7] Local Redis daemon not detected; built-in 100MB in-memory cache will run automatically."
fi

# 6. Install dependencies, typecheck, and build production Next.js bundle
echo "[6/7] Installing workspace dependencies & building Next.js app..."
install_workspace_deps
npm run typecheck
rm -rf apps/web/.next
DATABASE_URL="" DATABASE_ENGINE="sqlite" DATABASE_DATA_DIR="${SCRIPT_DIR}/.build-db" NODE_OPTIONS="--max-old-space-size=1536" npm run build
rm -rf "${SCRIPT_DIR}/.build-db"

# 7. Start PM2 process "ccwhatsapp" on port 3007
echo "[7/7] Starting PM2 process '${APP_NAME}'..."
if pm2 describe "${APP_NAME}" >/dev/null 2>&1; then
  pm2 delete "${APP_NAME}" || true
fi
pm2 start ecosystem.config.cjs --update-env
pm2 save

APP_PORT="$(node -e "console.log(require('./ecosystem.config.cjs').apps[0].env.PORT || '${DEFAULT_PORT}')")"
echo "Waiting for '${APP_NAME}' to listen on http://127.0.0.1:${APP_PORT}..."
sleep 3

if curl -sSf -L -o /dev/null "http://127.0.0.1:${APP_PORT}/login"; then
  echo "=================================================="
  echo "SUCCESS: '${APP_NAME}' is LIVE on port ${APP_PORT}!"
  echo "Next steps:"
  echo "  1. Point Nginx for chat.ccapl.cc -> http://127.0.0.1:${APP_PORT}"
  echo "     (Set 'proxy_buffering off;' on /api/realtime/stream for live SSE ticks)"
  echo "  2. Open https://chat.ccapl.cc/setup to create your DEV account & connect Meta"
  echo "  3. Run 'pm2 startup' once if not already enabled on boot"
  echo "=================================================="
else
  echo "WARNING: Health check did not immediately return 200. Recent PM2 logs:"
  pm2 logs "${APP_NAME}" --lines 30 --nostream || true
fi

exit 0
}
