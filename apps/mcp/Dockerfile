# Build context: repository root. The MCP gateway: Prometheus, Loki, GitHub, Sentry and runtime servers.
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/mcp/package.json apps/mcp/
RUN npm install --workspace @pagerpilot/mcp --workspace @pagerpilot/core --include-workspace-root --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/mcp apps/mcp
RUN npm run build -w @pagerpilot/mcp

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/apps/mcp/dist ./dist
COPY apps/mcp/package.json ./
EXPOSE 4400
CMD ["node", "dist/http.js"]
