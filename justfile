# Receptionist development commands

# Start everything (Docker services + migrations + ngrok + Stripe webhook listener + dev servers)
dev:
    #!/usr/bin/env bash
    set -e
    docker compose up -d
    echo "Waiting for postgres to be ready..."
    for i in {1..30}; do
      if docker compose exec -T postgres pg_isready -U receptionist -d receptionist_db > /dev/null 2>&1; then
        echo "  postgres ready"
        break
      fi
      if [ "$i" -eq 30 ]; then
        echo "  postgres did not become ready in time; aborting" >&2
        exit 1
      fi
      sleep 1
    done
    echo "Applying Prisma migrations..."
    pnpm --filter @receptionist/api exec prisma migrate deploy
    ngrok http --domain=uncupped-unmagnetised-ervin.ngrok-free.dev 4731 > /tmp/receptionist-ngrok.log 2>&1 &
    NGROK_PID=$!
    stripe listen --forward-to localhost:4730/api/billing/webhook > /tmp/receptionist-stripe.log 2>&1 &
    STRIPE_PID=$!
    trap "kill $NGROK_PID $STRIPE_PID 2>/dev/null || true" EXIT
    echo "ngrok started (pid $NGROK_PID) → https://uncupped-unmagnetised-ervin.ngrok-free.dev"
    echo "stripe webhook listener started (pid $STRIPE_PID) → forwarding to /api/billing/webhook"
    echo "  (logs: /tmp/receptionist-ngrok.log, /tmp/receptionist-stripe.log)"
    pnpm dev

# Start ngrok with static domain (for Instagram + Calendly webhooks)
ngrok:
    ngrok http --domain=uncupped-unmagnetised-ervin.ngrok-free.dev 4731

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

# Reset local database (drops all data, re-runs migrations + seed)
db-reset:
    pnpm --filter @receptionist/api exec prisma migrate reset --force

# Seed the local database with test data
db-seed:
    pnpm --filter @receptionist/api exec prisma db seed

# Open Prisma Studio (visual DB browser)
studio:
    pnpm --filter @receptionist/api exec prisma studio

# Build all packages
build:
    turbo build

# Install dependencies (frozen lockfile)
install:
    pnpm install --frozen-lockfile

# Clean all build artifacts and caches (run `just install` after)
clean:
    rm -rf node_modules apps/*/node_modules services/*/node_modules packages/*/node_modules
    rm -rf apps/*/dist services/*/dist packages/*/dist
    find . -name ".turbo" -type d -not -path "*/node_modules/*" -prune -exec rm -rf {} +

# Tail ngrok and stripe logs (when running via `just dev`)
logs:
    tail -f /tmp/receptionist-ngrok.log /tmp/receptionist-stripe.log

# Stripe webhook listener (run in separate terminal)
stripe:
    stripe listen --forward-to localhost:4730/api/billing/webhook
