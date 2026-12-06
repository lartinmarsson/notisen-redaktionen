# syntax=docker/dockerfile:1
# Hubben (apps/hub) för drift. Byggs från repots rot:
#   docker build -f docker/hub.Dockerfile -t redaktionen-hub .
# Flerstegsbygge: steg 1 installerar allt och bygger dist/ med esbuild, steg 2 tar bara med
# produktionsberoenden, dist/ och migreringarna, plus Chromium för webbläsarverktygen.
# Kör som användaren node (uid 1000), aldrig root.

ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
# Bakom en proxy som bryter upp TLS: docker build --secret id=build_ca,src=<ca.pem> (annars hoppas det över).
RUN --mount=type=secret,id=build_ca,required=false \
    if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi \
 && npm install -g pnpm@10.28.0 && npm cache clean --force
WORKDIR /src
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/hub/package.json apps/hub/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=secret,id=build_ca,required=false \
    if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi \
 && pnpm install --frozen-lockfile --filter hub...
COPY packages/shared packages/shared
COPY apps/hub apps/hub
RUN --mount=type=secret,id=build_ca,required=false \
    if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi \
 && pnpm --filter hub build \
 && pnpm --filter hub deploy --prod --legacy /out \
 && cp -r apps/hub/dist apps/hub/drizzle /out/ \
 && rm -rf /out/src /out/test /out/scripts /out/vitest.config.ts /out/drizzle.config.ts /out/tsconfig.json

FROM ${NODE_IMAGE} AS runtime
# Chromium från Debian (säkerhetsuppdateras med apt) och typsnitt så att sidor ritas rätt.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-dejavu-core fonts-liberation tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# BROWSER_SANDBOX=off: Chromiums egen sandlåda kräver user namespaces, som Dockers standardprofil
# (seccomp) stänger av; containern (icke-root, utan extra rättigheter) är gränsen i stället.
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    DATA_DIR=/data \
    PROVIDERS_FILE=/data/providers.local.json \
    MIGRATIONS_DIR=/app/apps/hub/drizzle \
    BROWSER_EXECUTABLE_PATH=/usr/bin/chromium \
    BROWSER_SANDBOX=off
# Samma djup som i repot (/app/apps/hub/dist), så att sökvägar relativt koden stämmer.
WORKDIR /app/apps/hub
COPY --from=build --chown=root:root /out ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# tini skickar SIGTERM vidare så att hubben stänger ordnat (SIGTERM → app.close()).
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--enable-source-maps", "dist/server.js"]
