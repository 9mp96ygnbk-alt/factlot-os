FROM node:22-slim AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.21.0 --activate
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services/ai-mcp ./services/ai-mcp
RUN pnpm install --filter @factlot-platform/ai-mcp... --frozen-lockfile=false
RUN pnpm --filter @factlot-platform/ai-mcp... build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app ./
EXPOSE 8080
CMD ["node", "services/ai-mcp/dist/server.js"]
