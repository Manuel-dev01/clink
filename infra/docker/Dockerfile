# Local runs only (infra/docker/compose.yml). Testnet. The VPS uses systemd instead (infra/setup-vps.sh).
# x86_64: the pinned fnn release is an x86_64 binary.
FROM --platform=linux/amd64 node:24-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
ARG FNN_VERSION=v0.10.1
RUN curl -fsSL "https://github.com/nervosnetwork/fiber/releases/download/${FNN_VERSION}/fnn_${FNN_VERSION}-x86_64-linux-portable.tar.gz" -o /tmp/fnn.tgz \
  && mkdir /tmp/fnn && tar -xzf /tmp/fnn.tgz -C /tmp/fnn \
  && install -m 755 "$(find /tmp/fnn -name fnn -type f | head -1)" /usr/local/bin/fnn \
  && rm -rf /tmp/fnn /tmp/fnn.tgz && fnn --version
WORKDIR /clink
COPY package.json package-lock.json ./
COPY app/package.json app/
COPY server/package.json server/
COPY scripts/package.json scripts/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm -w app run build

# Bot players: the same image plus Chromium.
FROM base AS bots
RUN apt-get update && apt-get install -y --no-install-recommends chromium && rm -rf /var/lib/apt/lists/*
ENV CHROME_PATH=/usr/bin/chromium CHROME_ARGS="--no-sandbox --disable-dev-shm-usage"
ENTRYPOINT ["npx", "tsx", "scripts/bots/bots.ts"]

FROM base
