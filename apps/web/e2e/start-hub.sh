#!/usr/bin/env bash
# Starts a hub for the e2e run against its own, freshly created database
# (redaktionen_e2e) on port 4100, so the dev database and a running dev hub are untouched.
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
rm -rf "$DATA_DIR"

pnpm --silent --filter hub db:migrate
pnpm --silent --filter hub db:seed
exec pnpm --silent --filter hub start
