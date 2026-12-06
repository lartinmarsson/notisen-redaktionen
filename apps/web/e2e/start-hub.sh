#!/usr/bin/env bash
# Starts a hub for the e2e run against its own, freshly created database
# (redaktionen_e2e) on port 4100, so the dev database and a running dev hub are untouched.
# The hub runs under a small supervisor loop: when it exits it is started again with the same
# environment, so a test can restart it (e2e/hub-control.ts kills the pid in .e2e-hub.pid).
set -euo pipefail
cd "$(dirname "$0")/../../.."

ADMIN_URL="${E2E_PG_ADMIN_URL:-postgres://redaktionen:redaktionen@127.0.0.1:5432/postgres}"
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS redaktionen_e2e WITH (FORCE)" -c "CREATE DATABASE redaktionen_e2e"

export DATABASE_URL="postgres://redaktionen:redaktionen@127.0.0.1:5432/redaktionen_e2e"
export PORT=4100
export HOST=127.0.0.1
export WEB_ORIGIN="http://localhost:3100"
export DATA_DIR="$(pwd)/apps/web/.e2e-data"
export LOG_LEVEL=warn
# The command-connector test starts e2e/fake-mcp-stdio.mjs through the hub.
export CONNECTOR_COMMANDS_ENABLED=true
# The browser tests (milestone 5): the hub's Chromium is the one already on this machine (never
# downloaded), and its network lock lets through only the fake site from e2e/fake-site.ts.
export BROWSER_EXECUTABLE_PATH="${PW_CHROMIUM_PATH:-/opt/pw-browsers/chromium}"
export BROWSER_TEST_ALLOW_ORIGINS="http://localhost:4190"
# The files test fills one person's workspace (Kristoffer's) to see workspace_full: 25 MB instead of
# 1 GB. Nobody else comes near it (uploads in the suite are a few kB; 10 MB per file stays as is).
export WORKSPACE_MAX_TOTAL_BYTES=26214400
# run_code's time limit: 3 s instead of 10 s, so the time-out test does not wait for long.
export CODE_TIMEOUT_MS=3000
# The Slack tests (milestone 6 step B): the hub talks to the hub's own fake Slack on :4110 (started
# below, driven by the tests through its /_fake/ endpoints), never to slack.com.
export FAKE_SLACK_PORT=4110
export SLACK_API_BASE="http://127.0.0.1:${FAKE_SLACK_PORT}/api"
rm -rf "$DATA_DIR"

pnpm --silent --filter hub db:migrate
pnpm --silent --filter hub db:seed

PIDFILE="$(pwd)/apps/web/.e2e-hub.pid"
hub_pid=""
slack_pid=""
stop() {
  [ -n "$hub_pid" ] && kill "$hub_pid" 2>/dev/null || true
  [ -n "$slack_pid" ] && kill "$slack_pid" 2>/dev/null || true
  rm -f "$PIDFILE"
  exit 0
}
trap stop TERM INT

cd apps/hub
# One node process, so its pid is the fake Slack's own.
node --import tsx src/slack/fake/cli.ts > /dev/null &
slack_pid=$!
while true; do
  # One node process (tsx as a loader), so its pid is the hub's pid.
  node --import tsx src/server.ts &
  hub_pid=$!
  echo "$hub_pid" > "$PIDFILE"
  wait "$hub_pid" || true
  sleep 0.2
done
