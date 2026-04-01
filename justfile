# Receptionist development commands

# Start everything (Docker services + dev servers)
dev:
    docker compose up -d postgres playwright
    pnpm dev

# Start only Docker services (PostgreSQL + Playwright sidecar)
up:
    docker compose up -d postgres playwright

# Stop Docker services
down:
    docker compose down

# Start only dev servers (API + web)
serve:
    pnpm dev

# Start only API dev server
api:
    pnpm --filter @receptionist/api dev

# Start only web dev server
web:
    pnpm --filter @receptionist/web dev

# Run all checks (lint + typecheck + test)
check:
    turbo run lint check-types test

# Typecheck all packages
types:
    turbo run check-types

# Lint all packages
lint:
    turbo run lint

# Run tests
test:
    turbo run test

# Format all files
fmt:
    pnpm format

# Generate Prisma client after schema changes
generate:
    pnpm --filter @receptionist/api exec prisma generate

# Run database migrations (local)
migrate:
    pnpm --filter @receptionist/api exec prisma migrate dev

# Open Prisma Studio (visual DB browser)
studio:
    pnpm --filter @receptionist/api exec prisma studio

# Build all packages
build:
    turbo build

# Stripe webhook listener (run in separate terminal)
stripe:
    stripe listen --forward-to localhost:3000/api/billing/webhook
