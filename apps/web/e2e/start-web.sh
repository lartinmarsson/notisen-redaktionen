#!/usr/bin/env bash
# Production build of the app for the e2e run: port 3100, proxying to the e2e hub on 4100 (defaults).
# Built into .next-e2e so a running `next dev` on port 3000 is not disturbed.
set -euo pipefail
cd "$(dirname "$0")/.."
# E2E_PORT_BASE (default 4100) moves both ports (see e2e/env.ts); E2E_DIST_DIR the build (default .next-e2e).
BASE="${E2E_PORT_BASE:-4100}"
export NEXT_DIST_DIR="${E2E_DIST_DIR:-.next-e2e}"
export HUB_URL="http://127.0.0.1:${BASE}"
if [ "${E2E_SKIP_BUILD:-}" != "1" ]; then
  pnpm exec next build --webpack
fi
exec pnpm exec next start --port "$((BASE - 1000))" --hostname localhost
