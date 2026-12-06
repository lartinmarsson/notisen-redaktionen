# syntax=docker/dockerfile:1
# Appen (apps/web) för drift. Byggs från repots rot:
#   docker build -f docker/web.Dockerfile -t redaktionen-app .
# Appen skickar /api/* vidare till hubben; adressen (HUB_URL) bakas in vid bygget, därför ett
# byggargument. I docker-compose.prod.yml heter hubben "hub".
# Kör som användaren node (uid 1000), aldrig root.

ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS build
ARG HUB_URL=http://hub:4000
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1 HUB_URL=${HUB_URL}
# Bakom en proxy som bryter upp TLS: docker build --secret id=build_ca,src=<ca.pem> (annars hoppas det över).
RUN --mount=type=secret,id=build_ca,required=false \
    if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi \
 && npm install -g pnpm@10.28.0 && npm cache clean --force
WORKDIR /src
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=secret,id=build_ca,required=false \
    if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi \
 && pnpm install --frozen-lockfile --filter web...
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN --mount=type=secret,id=build_ca,required=false \
    if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi \
 && pnpm --filter web build \
 && pnpm --filter web deploy --prod --legacy /out \
 && cp -r apps/web/.next /out/.next \
 && rm -rf /out/.next/cache /out/e2e /out/src /out/playwright.config.ts /out/tsconfig.json

FROM ${NODE_IMAGE} AS runtime
ARG HUB_URL=http://hub:4000
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HUB_URL=${HUB_URL}
WORKDIR /app/apps/web
COPY --from=build --chown=root:root /out ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/logga-in').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
# Inte `pnpm start` (den lyssnar bara på localhost): Caddy når appen över Docker-nätet.
CMD ["node_modules/.bin/next", "start", "--hostname", "0.0.0.0", "--port", "3000"]
