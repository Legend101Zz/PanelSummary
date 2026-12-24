#!/usr/bin/env zsh
# ============================================================
# PanelSummary — one-command local stack
#
#   MongoDB (local, port 27018, data in .dev/mongo)   unless PANELSUMMARY_MONGODB_URL is set
#   Agent worker  :8788  — the sealed Pi harness; the ONLY process that holds the MiniMax key
#   API           :8000  — FastAPI (upload, books, editions, pages)
#   Job runner           — parse + generate jobs (calls the agent worker)
#   Frontend      :3100  — Next.js reader (never port 3000)
#
# MiniMax key lookup (never printed): $MINIMAX_API_KEY, then backend/.env,
# then the macOS Keychain item "minimax_api_key".
#
# Sign-in (Google): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and OWNER_EMAIL come from the environment when
# they are set and not empty, else from the macOS Keychain items panelsummary_google_client_id,
# panelsummary_google_client_secret and panelsummary_owner_email. They go only into the API's environment
# and are never printed. When they are missing the stack still starts, without Google sign-in.
# SIGNUP_MODE defaults to "open" here (SIGNUP_MODE=owner ./start.sh tries the owner-only fallback).
# MAKING (who may make manga) defaults to "open" here: every signed-in person, a member with their free pages
# (MAKING=owner ./start.sh tries the closed site, which is the backend's own default). It goes to the API and the job runner.
# OWN_KEY (who may draw with a model key of their own: "off", "owner" or "open") is "off" here, as in the backend, and
# goes to the same two. The worker sends the calls of such a run to the API itself (RELAY_URL), on this machine.
# The API runs on plain http here, so its session cookie is not Secure (COOKIE_SECURE=false), and its
# docs page is on (API_DOCS=true). Open the app at http://localhost:3100: the cookie belongs to "localhost".
#
# Usage: ./start.sh      Check: ./check.sh      Stop: ./stop.sh      Logs: .dev/logs/
# ============================================================
set -euo pipefail

# The Google sign-in values go ONLY into the API process, and the MiniMax key ONLY into the real agent worker. Take them out of this script's environment before
# anything is started (mongod, installs and the other services all inherit what is exported here), keep them
# in plain shell variables, and hand them to the API alone further down. The Keychain fallback is further down too.
# A name the caller had already exported would stay exported when it is assigned below (zsh keeps the flag), and every child would
# inherit the secret: so the names are unset first. `allexport` (from a ~/.zshenv, say) would export every variable this script
# assigns, the Keychain values too: it is switched off. Both are off or unset by default; this makes them so.
unsetopt allexport
# The MiniMax key is treated the same way: the caller's value is kept in a plain variable and the exported name is removed, so
# mongod, the installs and every other child never see it; only the agent worker is handed it, explicitly, further down.
unset SIGNIN_ID SIGNIN_SECRET SIGNIN_OWNER MINIMAX_KEY MINIMAX_FROM_ENV
SIGNIN_ID="${GOOGLE_CLIENT_ID:-}"
SIGNIN_SECRET="${GOOGLE_CLIENT_SECRET:-}"
SIGNIN_OWNER="${OWNER_EMAIL:-}"
MINIMAX_FROM_ENV="${MINIMAX_API_KEY:-}"
unset GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET OWNER_EMAIL MINIMAX_API_KEY

ROOT="$(cd "$(dirname "$0")" && pwd)"
DEV="$ROOT/.dev"
LOGS="$DEV/logs"
PIDS="$DEV/pids"
TOKENS_FILE="$DEV/agent-tokens.env"
API_PORT="${PANELSUMMARY_API_PORT:-8000}"
WORKER_PORT="${PANELSUMMARY_WORKER_PORT:-8788}"
WEB_PORT="${PANELSUMMARY_WEB_PORT:-3100}"
MONGO_PORT="${PANELSUMMARY_MONGO_PORT:-27018}"

step() { print -P "%F{yellow}▶ $1%f"; }
ok() { print -P "%F{green}✓ $1%f"; }
fail() { print -P "%F{red}✗ $1%f"; exit 1; }

mkdir -p "$LOGS" "$PIDS"
umask 077

[[ "$WEB_PORT" == "3000" ]] && fail "Port 3000 is reserved on this machine; choose another PANELSUMMARY_WEB_PORT."
for cmd in node pnpm uv; do command -v "$cmd" >/dev/null || fail "Missing '$cmd'."; done

port_busy() { lsof -ti:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

# start <name> <marker> <command...>: run detached, remember pid + a command marker for safe stop
start_service() {
  local name="$1" marker="$2"; shift 2
  if [[ -f "$PIDS/$name.pid" ]] && ps -p "$(cat "$PIDS/$name.pid")" -o command= 2>/dev/null | grep -q -- "$marker"; then
    ok "$name already running"; return
  fi
  nohup "$@" >"$LOGS/$name.log" 2>&1 </dev/null &
  echo "$!" >"$PIDS/$name.pid"
  echo "$marker" >"$PIDS/$name.marker"
}

wait_url() {
  local url="$1" tries="${2:-60}"
  for _ in $(seq 1 "$tries"); do curl -sf "$url" >/dev/null 2>&1 && return 0; sleep 1; done
  return 1
}

# --- secrets -----------------------------------------------------------------
# Opt-in replay worker (track F1): PANELSUMMARY_REPLAY_WORKER=<replay package dir> starts the replay worker
# instead of the real one. It makes no model call, so no MiniMax key is looked up, read or passed on.
REPLAY_PKG="${PANELSUMMARY_REPLAY_WORKER:-}"
MINIMAX_KEY=""
[[ -z "$REPLAY_PKG" ]] && MINIMAX_KEY="$MINIMAX_FROM_ENV"
if [[ -z "$REPLAY_PKG" && -z "$MINIMAX_KEY" && -f "$ROOT/backend/.env" ]]; then
  MINIMAX_KEY="$(grep -E '^MINIMAX_API_KEY=' "$ROOT/backend/.env" | head -1 | cut -d= -f2- | tr -d '"'"'"' ')"
fi
if [[ -z "$REPLAY_PKG" && -z "$MINIMAX_KEY" ]] && command -v security >/dev/null; then
  MINIMAX_KEY="$(security find-generic-password -s minimax_api_key -w 2>/dev/null || true)"
fi
[[ -n "$MINIMAX_KEY" || -n "$REPLAY_PKG" ]] || fail "No MiniMax key found (MINIMAX_API_KEY, backend/.env, or Keychain 'minimax_api_key')."

if [[ ! -f "$TOKENS_FILE" ]] || ! grep -q '^AGENT_WORKER_TOKEN=' "$TOKENS_FILE"; then
  echo "AGENT_WORKER_TOKEN=$(openssl rand -hex 32)" >"$TOKENS_FILE"
fi
AGENT_WORKER_TOKEN="$(grep '^AGENT_WORKER_TOKEN=' "$TOKENS_FILE" | cut -d= -f2-)"

# --- database ------------------------------------------------------------------
if [[ -n "${PANELSUMMARY_MONGODB_URL:-}" ]]; then
  MONGO_URL="$PANELSUMMARY_MONGODB_URL"
  ok "Using PANELSUMMARY_MONGODB_URL"
else
  command -v mongod >/dev/null || fail "Missing 'mongod' (brew install mongodb-community) or set PANELSUMMARY_MONGODB_URL."
  mkdir -p "$DEV/mongo"
  if ! port_busy "$MONGO_PORT"; then
    step "Starting MongoDB on :$MONGO_PORT"
    start_service mongo "mongod --dbpath $DEV/mongo" mongod --dbpath "$DEV/mongo" --port "$MONGO_PORT" --bind_ip 127.0.0.1
    sleep 2
  fi
  MONGO_URL="mongodb://127.0.0.1:$MONGO_PORT"
  ok "MongoDB at $MONGO_URL (local, never the Atlas URL in backend/.env)"
fi
DB_NAME="${PANELSUMMARY_DB_NAME:-panelsummary}"

# --- dependencies --------------------------------------------------------------
if [[ ! -d "$ROOT/node_modules/.pnpm" ]]; then step "pnpm install"; (cd "$ROOT" && pnpm install --frozen-lockfile); fi
if [[ ! -d "$ROOT/frontend/node_modules" ]]; then step "frontend npm ci"; (cd "$ROOT/frontend" && npm ci); fi
# Python 3.12 (pydantic-core has no wheel for newer Pythons yet). A venv without uvicorn is
# a half-made one from a failed install: make it again instead of skipping it.
if [[ ! -x "$ROOT/backend/.venv/bin/uvicorn" ]]; then
  step "backend venv (Python 3.12)"
  (cd "$ROOT/backend" && uv venv --clear -p 3.12 && uv pip install -r requirements.txt) || fail "backend venv failed (needs Python 3.12 through uv)"
fi
mkdir -p "$ROOT/frontend/public/fonts"
cp "$ROOT/packages/manga-render/fonts/"*.ttf "$ROOT/frontend/public/fonts/"

# --- agent worker (MiniMax harness) -------------------------------------------
if [[ -n "$REPLAY_PKG" ]]; then
  [[ "$REPLAY_PKG" == /* ]] || REPLAY_PKG="$ROOT/$REPLAY_PKG"
  [[ -f "$REPLAY_PKG/plan.json" ]] || fail "PANELSUMMARY_REPLAY_WORKER: no replay package at $REPLAY_PKG (plan.json is missing)"
  if ! port_busy "$WORKER_PORT"; then
    step "Starting the REPLAY worker on :$WORKER_PORT (no model call, no MiniMax key) from $REPLAY_PKG"
    start_service worker "agent-worker/scripts/replay-worker.ts" env -i PATH="$PATH" HOME="$HOME" \
      AGENT_WORKER_TOKEN="$AGENT_WORKER_TOKEN" AGENT_WORKER_PORT="$WORKER_PORT" AGENT_WORKER_HOST=127.0.0.1 \
      REPLAY_PACKAGE="$REPLAY_PKG" ${FAIL_PAGES:+FAIL_PAGES=$FAIL_PAGES} ${FAIL_TIMES:+FAIL_TIMES=$FAIL_TIMES} \
      ${PROVIDER_STOP:+PROVIDER_STOP=$PROVIDER_STOP} ${PROVIDER_STOP_TIMES:+PROVIDER_STOP_TIMES=$PROVIDER_STOP_TIMES} \
      ${REPLAY_DELAYS:+REPLAY_DELAYS=$REPLAY_DELAYS} ${REPLAY_FAST:+REPLAY_FAST=$REPLAY_FAST} ${REPLAY_COSTS:+REPLAY_COSTS=$REPLAY_COSTS} \
      "$ROOT/apps/agent-worker/node_modules/.bin/tsx" "$ROOT/apps/agent-worker/scripts/replay-worker.ts"
  fi
elif ! port_busy "$WORKER_PORT"; then
  step "Starting the agent worker on :$WORKER_PORT"
  start_service worker "agent-worker/src/index.ts" env -i PATH="$PATH" HOME="$HOME" \
    MINIMAX_API_KEY="$MINIMAX_KEY" AGENT_WORKER_TOKEN="$AGENT_WORKER_TOKEN" \
    AGENT_WORKER_PORT="$WORKER_PORT" AGENT_WORKER_HOST=127.0.0.1 AGENT_MAX_CONCURRENCY="${AGENT_MAX_CONCURRENCY:-4}" \
    RELAY_URL="http://127.0.0.1:$API_PORT/internal/relay" \
    RELAY_MAX_CONCURRENCY="${RELAY_MAX_CONCURRENCY:-4}" \
    "$ROOT/apps/agent-worker/node_modules/.bin/tsx" "$ROOT/apps/agent-worker/src/index.ts"
fi
wait_url "http://127.0.0.1:$WORKER_PORT/readyz" 60 || fail "Agent worker not ready (see .dev/logs/worker.log)"
ok "Agent worker ready"
unset MINIMAX_KEY MINIMAX_FROM_ENV

# --- Google sign-in values (API only) ---------------------------------------------
# An environment value that is not empty wins; an empty or unset one is looked up in the Keychain.
# Nothing here is echoed, logged or written to a file.
keychain_value() { command -v security >/dev/null && security find-generic-password -s "$1" -w 2>/dev/null || true; }
# (The environment values were read and removed from the environment at the top of this script.)
[[ -n "$SIGNIN_ID" ]] || SIGNIN_ID="$(keychain_value panelsummary_google_client_id)"
[[ -n "$SIGNIN_SECRET" ]] || SIGNIN_SECRET="$(keychain_value panelsummary_google_client_secret)"
[[ -n "$SIGNIN_OWNER" ]] || SIGNIN_OWNER="$(keychain_value panelsummary_owner_email)"
SIGNUP_MODE="${SIGNUP_MODE:-open}"
# Who may make manga: every signed-in person, unless MAKING=owner ./start.sh asks for the site owner only.
MAKING="${MAKING:-open}"
# Who may draw with a model key of their own: nobody unless OWN_KEY=owner or OWN_KEY=open ./start.sh asks for it.
OWN_KEY="${OWN_KEY:-off}"

BACKEND_ENV=(MONGODB_URL="$MONGO_URL" DB_NAME="$DB_NAME" AGENT_WORKER_URL="http://127.0.0.1:$WORKER_PORT"
  AGENT_WORKER_TOKEN="$AGENT_WORKER_TOKEN" CORS_ORIGINS="http://localhost:$WEB_PORT,http://127.0.0.1:$WEB_PORT" MAKING="$MAKING"
  OWN_KEY="$OWN_KEY" RELAY_MAX_CONCURRENCY="${RELAY_MAX_CONCURRENCY:-4}")
# Only the API gets the sign-in settings (not the runner, the worker or the web). The plain ones go on the
# command line; the Google values go through the API's environment inside a subshell, so they are never
# in a process's argument list.
API_ENV=(WEB_ORIGIN="http://localhost:$WEB_PORT" GOOGLE_REDIRECT_URI="http://localhost:$API_PORT/api/auth/google/callback"
  COOKIE_SECURE=false SIGNUP_MODE="$SIGNUP_MODE" API_DOCS=true)

# --- API + runner ----------------------------------------------------------------
if ! port_busy "$API_PORT"; then
  step "Starting the API on :$API_PORT"
  (
    export GOOGLE_CLIENT_ID="$SIGNIN_ID" GOOGLE_CLIENT_SECRET="$SIGNIN_SECRET" OWNER_EMAIL="$SIGNIN_OWNER"
    start_service api "app.serve --host 127.0.0.1 --port $API_PORT" \
      env -C "$ROOT/backend" "${BACKEND_ENV[@]}" "${API_ENV[@]}" "$ROOT/backend/.venv/bin/python" -m app.serve --host 127.0.0.1 --port "$API_PORT"
  )
  # One plain line, never a value. It says what THIS start gave the API.
  if [[ -z "$SIGNIN_ID" || -z "$SIGNIN_SECRET" ]]; then
    ok "Google sign-in: not set up (no client id or secret)"
  elif [[ -z "$SIGNIN_OWNER" ]]; then
    ok "Google sign-in: set up, but no owner email (everyone signs in as a member)"
  else
    ok "Google sign-in: set up"
  fi
else
  ok "API already running: sign-in settings unchanged (./stop.sh first to change them)"
fi
unset API_ENV SIGNIN_ID SIGNIN_SECRET SIGNIN_OWNER
wait_url "http://127.0.0.1:$API_PORT/health" 60 || fail "API not healthy (see .dev/logs/api.log)"
ok "API healthy"
step "Starting the job runner"
start_service runner "app.runner" env -C "$ROOT/backend" "${BACKEND_ENV[@]}" "$ROOT/backend/.venv/bin/python" -m app.runner
ok "Job runner started"

# --- frontend ----------------------------------------------------------------------
if ! port_busy "$WEB_PORT"; then
  step "Starting the frontend on :$WEB_PORT"
  start_service web "next dev" env -C "$ROOT/frontend" NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_URL="http://localhost:$API_PORT" \
    zsh -c "tail -f /dev/null | exec npx next dev -p $WEB_PORT"
fi
wait_url "http://127.0.0.1:$WEB_PORT" 120 || fail "Frontend not up (see .dev/logs/web.log)"
ok "Open http://localhost:$WEB_PORT"
