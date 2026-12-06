FROM node:22-slim AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.21.0 --activate
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services/platform-api ./services/platform-api
RUN pnpm install --filter @factlot-platform/platform-api... --frozen-lockfile=false
RUN pnpm --filter @factlot-platform/platform-api... build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app ./
EXPOSE 8080
CMD ["node", "services/platform-api/dist/server.js"]
