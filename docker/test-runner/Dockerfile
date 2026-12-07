# Testlöpare för Redaktionens hubb på furulabs (bara tester, ingen drift).
FROM node:22-bookworm-slim
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers
RUN npm install -g pnpm@10.28.0 && npm cache clean --force
RUN npx -y playwright@1.63.0 install --with-deps chromium \
 && ln -s "$(find /opt/pw-browsers -path '*chrome-linux*/chrome' -type f | head -1)" /opt/pw-browsers/chromium \
 && ls -la /opt/pw-browsers
# psql för appens e2e (e2e/start-hub.sh skapar sin databas med det).
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client && rm -rf /var/lib/apt/lists/*
WORKDIR /src
