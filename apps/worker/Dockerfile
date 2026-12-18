# Build context: repository root. Debian, not Alpine: Temporal's native core bridge is built for glibc.
FROM node:22-bookworm-slim AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/worker/package.json apps/worker/
RUN npm install --workspace @pagerpilot/worker --workspace @pagerpilot/core --include-workspace-root --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/worker apps/worker
RUN npm run build -w @pagerpilot/worker

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/apps/worker/dist ./dist
COPY apps/worker/package.json ./
CMD ["node", "dist/worker.js"]
