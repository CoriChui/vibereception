# ── Stage 1: Install deps and build ──────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

# Copy workspace manifests first (maximises layer cache)
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml turbo.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY services/api/package.json ./services/api/

RUN pnpm install --frozen-lockfile

# Copy source and build
COPY packages/shared/ ./packages/shared/
COPY services/api/ ./services/api/

RUN pnpm --filter @receptionist/shared build && \
    pnpm --filter @receptionist/api exec prisma generate && \
    pnpm --filter @receptionist/api build

# ── Stage 2: Lean production image ───────────────────────────────
FROM node:20-alpine
WORKDIR /app

# node_modules: root (pnpm .pnpm store) + api (symlinks to resolve deps)
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/services/api/node_modules ./services/api/node_modules
# shared package: the symlink target must exist at the same relative path
COPY --from=builder /app/packages/shared ./packages/shared
# API: built dist + prisma schema (needed by Prisma Client at runtime)
COPY --from=builder /app/services/api/dist ./services/api/dist
COPY --from=builder /app/services/api/package.json ./services/api/
COPY --from=builder /app/services/api/prisma ./services/api/prisma
COPY --from=builder /app/package.json ./

EXPOSE 3000
CMD ["node", "services/api/dist/main.js"]
