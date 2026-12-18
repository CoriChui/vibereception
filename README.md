# VibeReception

An AI receptionist for beauty salons. It answers Instagram DMs and voice notes, finds a free slot and books it in whatever calendar the salon already uses.

## What it does

- **Conversation engine** on Claude Haiku 4.5 over the Instagram Messaging API. Voice notes are transcribed with Groq Whisper.
- **One booking interface, many providers:** built-in scheduler, Google Calendar, Square, Calendly and Apple Calendar (CalDAV). Fresha works through the Google Calendar bridge. See `docs/provider-integration-matrix.md`.
- **Loop guard:** stops two connected AI accounts from replying to each other forever.
- Salon onboarding, staff and services, leads, insights, Stripe subscriptions, server-side GA4 / Meta / Google Ads conversions.

## Stack

pnpm + Turborepo monorepo. `services/api`: NestJS 11, Prisma, PostgreSQL 16, Anthropic SDK, Stripe. `apps/web`: React 19, Vite, React Router 7. `services/playwright-sidecar`: browser automation for providers without an API.

## Run it

Needs Node 20+, pnpm 9 and Docker.

```bash
pnpm install
cp .env.example .env    # add your own API keys
docker compose up -d    # Postgres and Redis
pnpm dev
pnpm test
```

## Status

Built April to July 2026. Not running as a service now. Published as a code sample.
