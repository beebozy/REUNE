# Shared image for Reune API, job workers, and merchant worker.
# Build context is the repository root (see deploy/docker-compose.yml).

FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@10.34.4

WORKDIR /app

# Manifests first so dependency installation is cached independently of source.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/merchant/package.json apps/merchant/package.json
COPY apps/web/package.json apps/web/package.json

RUN pnpm install --frozen-lockfile --filter @reune/api --filter @reune/merchant

COPY apps/api apps/api
COPY apps/merchant apps/merchant
# Public deployment record used by `pnpm --filter @reune/api db:record-deployment`.
COPY packages/ticket-script/deployment/db-record.json packages/ticket-script/deployment/db-record.json

ENV NODE_ENV=development

# Overridden per service in docker-compose.yml.
CMD ["pnpm", "--filter", "@reune/api", "start"]
