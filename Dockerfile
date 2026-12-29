FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN npm install -g pnpm@12.26.0

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/keeper-relayer/package.json apps/keeper-relayer/
COPY apps/web/package.json apps/web/
COPY examples/four-meme-host-demo/package.json examples/four-meme-host-demo/
COPY packages/circuits/package.json packages/circuits/
COPY packages/contracts/package.json packages/contracts/
COPY packages/openfour-widget/package.json packages/openfour-widget/
COPY packages/sdk/package.json packages/sdk/

RUN pnpm install --frozen-lockfile --filter @0xfour/web...

COPY packages/circuits/src packages/circuits/src
COPY packages/sdk packages/sdk
COPY packages/openfour-widget packages/openfour-widget
COPY apps/web apps/web

ARG VITE_PRIVY_APP_ID
ENV VITE_PRIVY_APP_ID=$VITE_PRIVY_APP_ID

RUN pnpm --filter @0xfour/sdk build \
 && pnpm --filter @0xfour/openfour-widget build \
 && pnpm --filter @0xfour/web build:spot

ENV NODE_ENV=production
ENV SERVE_STATIC=1
EXPOSE 8790
CMD ["pnpm", "--filter", "@0xfour/web", "serve"]
