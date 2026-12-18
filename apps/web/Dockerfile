# Build context: repository root
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN npm install --workspace @pagerpilot/web --include-workspace-root --no-audit --no-fund
COPY apps/web apps/web
ARG NEXT_PUBLIC_API_URL=http://localhost:4300
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN npm run build -w @pagerpilot/web

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3300 HOSTNAME=0.0.0.0
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
EXPOSE 3300
CMD ["node", "apps/web/server.js"]
