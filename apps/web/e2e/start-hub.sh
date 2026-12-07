#!/usr/bin/env bash
# Starts a hub for the e2e run against its own, freshly created database
# (redaktionen_e2e) on port 4100, so the dev database and a running dev hub are untouched.
# E2E_PORT_BASE (default 4100) and E2E_DB (default redaktionen_e2e) move it (see e2e/env.ts):
# hub = base, app = base - 1000, fake Slack = base + 10, fake OpenID = base + 20, fake site = base + 90.
# The hub runs under a small supervisor loop: when it exits it is started again with the same
# environment, so a test can restart it (e2e/hub-control.ts kills the pid in .e2e-hub.pid).
set -euo pipefail
cd "$(dirname "$0")/../../.."

BASE="${E2E_PORT_BASE:-4100}"
DB="${E2E_DB:-redaktionen_e2e}"
case "$DB" in (*[!a-z0-9_]*|"") echo "E2E_DB may only hold a-z, 0-9 and _" >&2; exit 1 ;; esac

ADMIN_URL="${E2E_PG_ADMIN_URL:-postgres://redaktionen:redaktionen@127.0.0.1:5432/postgres}"
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS ${DB} WITH (FORCE)" -c "CREATE DATABASE ${DB}"

export DATABASE_URL="postgres://redaktionen:redaktionen@127.0.0.1:5432/${DB}"
export PORT="$BASE"
export HOST=127.0.0.1
export WEB_ORIGIN="http://localhost:$((BASE - 1000))"
export DATA_DIR="$(pwd)/apps/web/.e2e-data"
export LOG_LEVEL=warn
# The command-connector test starts e2e/fake-mcp-stdio.mjs through the hub.
export CONNECTOR_COMMANDS_ENABLED=true
# The specs give access per bot (the hub's own tests cover the default, on).
export CONNECTOR_AUTO_ACCESS=false
# The browser tests (milestone 5): the hub's Chromium is the one already on this machine (never
# downloaded), and its network lock lets through only the fake site from e2e/fake-site.ts.
export BROWSER_EXECUTABLE_PATH="${PW_CHROMIUM_PATH:-/opt/pw-browsers/chromium}"
export BROWSER_TEST_ALLOW_ORIGINS="http://localhost:$((BASE + 90))"
# The files test fills one person's workspace (Kristoffer's) to see workspace_full: 25 MB instead of
# 1 GB. Nobody else comes near it (uploads in the suite are a few kB; 10 MB per file stays as is).
export WORKSPACE_MAX_TOTAL_BYTES=26214400
# run_code's time limit: 3 s instead of 10 s, so the time-out test does not wait for long.
export CODE_TIMEOUT_MS=3000
# The Slack tests (milestone 6 step B): the hub talks to the hub's own fake Slack on base + 10 (started
# below, driven by the tests through its /_fake/ endpoints), never to slack.com.
export FAKE_SLACK_PORT=$((BASE + 10))
export SLACK_API_BASE="http://127.0.0.1:${FAKE_SLACK_PORT}/api"
# Google sign-in (milestone 7): the hub's fake OpenID provider on base + 20 stands in for Google. The hub
# runs in dev mode unless .e2e-hub-mode says "google" when it (re)starts; e2e/hub-control.ts
# setHubMode() writes the file and restarts the hub, so one spec can try the Google flow and switch back.
export FAKE_OIDC_PORT=$((BASE + 20))
# Every browser in the suite comes from 127.0.0.1; the screenshots alone sign in through Google about 20
# times a minute, above the hub's per-IP default of 20.
export LOGIN_RATE_LIMIT_PER_MIN=1000
MODEFILE="$(pwd)/apps/web/.e2e-hub-mode"
rm -f "$MODEFILE"
rm -rf "$DATA_DIR"

pnpm --silent --filter hub db:migrate
pnpm --silent --filter hub db:seed

PIDFILE="$(pwd)/apps/web/.e2e-hub.pid"
hub_pid=""
slack_pid=""
oidc_pid=""
stop() {
  [ -n "$hub_pid" ] && kill "$hub_pid" 2>/dev/null || true
  [ -n "$slack_pid" ] && kill "$slack_pid" 2>/dev/null || true
  [ -n "$oidc_pid" ] && kill "$oidc_pid" 2>/dev/null || true
  rm -f "$PIDFILE" "$MODEFILE"
  exit 0
}
trap stop TERM INT

cd apps/hub
# One node process, so its pid is the fake Slack's own.
node --import tsx src/slack/fake/cli.ts > /dev/null &
slack_pid=$!
node --import tsx src/auth/fake/cli.ts > /dev/null &
oidc_pid=$!
while true; do
  # One node process (tsx as a loader), so its pid is the hub's pid.
  if [ "$(cat "$MODEFILE" 2>/dev/null || true)" = "google" ]; then
    AUTH_MODE=google GOOGLE_CLIENT_ID=fake-client GOOGLE_CLIENT_SECRET=fake-secret \
      GOOGLE_OIDC_ISSUER="http://127.0.0.1:${FAKE_OIDC_PORT}" node --import tsx src/server.ts &
  else
    node --import tsx src/server.ts &
  fi
  hub_pid=$!
  echo "$hub_pid" > "$PIDFILE"
  wait "$hub_pid" || true
  sleep 0.2
done
