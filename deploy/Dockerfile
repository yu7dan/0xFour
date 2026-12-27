# 0xFour V3 — Keeper + Sponsored Relayer + Issuer + Market Indexer
#
# The service needs a persistent volume for its SQLite stores (DATA_DIR) and
# outbound access to BSC Testnet RPC. It never needs the circuit .zkey: proving
# happens in the browser, the relayer only simulates and broadcasts.
FROM node:24-bookworm-slim AS base
RUN corepack enable && corepack prepare pnpm@12.26.0 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/circuits/package.json packages/circuits/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/sdk/package.json packages/sdk/package.json
COPY packages/openfour-widget/package.json packages/openfour-widget/package.json
COPY apps/keeper-relayer/package.json apps/keeper-relayer/package.json
COPY apps/web/package.json apps/web/package.json
COPY examples/four-meme-host-demo/package.json examples/four-meme-host-demo/package.json
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm --filter @0xfour/sdk build

FROM base AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app /app
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["pnpm", "--filter", "@0xfour/keeper-relayer", "start"]
