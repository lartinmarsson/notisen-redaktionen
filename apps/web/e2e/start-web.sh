#!/usr/bin/env bash
# Production build of the app for the e2e run: port 3100, proxying to the e2e hub on 4100.
# Built into .next-e2e so a running `next dev` on port 3000 is not disturbed.
set -euo pipefail
cd "$(dirname "$0")/.."
export NEXT_DIST_DIR=.next-e2e
export HUB_URL="http://127.0.0.1:4100"
if [ "${E2E_SKIP_BUILD:-}" != "1" ]; then
  pnpm exec next build --webpack
fi
exec pnpm exec next start --port 3100 --hostname localhost
