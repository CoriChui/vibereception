# AI Voice Assistant Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an inbound AI voice receptionist — each salon on a paid voice add-on gets a phone number; callers reach a Twilio ConversationRelay session that pipes transcribed speech into the existing Claude conversation engine and speaks the replies back.

**Architecture:** Twilio owns all audio (STT/TTS/turn-taking) via ConversationRelay. A new `voice` NestJS module exposes (1) an HTTP webhook returning TwiML that opens a ConversationRelay WebSocket, and (2) a `ws` WebSocket server that relays caller text into `ConversationService.processInboundMessageStream({ channel: PHONE, ... })` and streams Claude tokens back. Calls persist as `Conversation(channel = PHONE)`; numbers, sessions, and minute metering live in new tables. A Stripe add-on price gates the feature and triggers number provisioning.

**Tech Stack:** NestJS 11, Prisma 6 / PostgreSQL 16, `ws@8` (already a dep), `twilio` SDK (new dep), Anthropic Claude (reused), Stripe (reused), Jest (`TZ=UTC`).

---

## Reuse map (do not rebuild)

- `ConversationService.processInboundMessageStream(params)` — `services/api/src/modules/conversation/conversation.service.ts:745`. Params (interface `ProcessInboundMessageStreamParams`, line 145): `{ salonId, externalUserId, externalUserName, channel, content, externalMessageId?, isSandbox?, onTextDelta, onToolCall }`. This already creates the conversation, captures the lead, runs booking tools, persists messages, and streams reply token deltas via `onTextDelta`.
- `ConversationChannel` enum — `services/api/prisma/schema.prisma:231` (currently only `INSTAGRAM`).
- Stripe checkout pattern — `services/api/src/billing/billing.service.ts:104` (`checkout.sessions.create({ line_items: [{ price, quantity: 1 }] })`).
- Salon business hours — `Salon.businessHours Json?` at `schema.prisma:102`; there is an existing day-narrowing helper referenced near `schema.prisma:181` — find it with `grep -rn "businessHours" services/api/src/modules/booking` and reuse it for the handoff time check.
- Env Zod schema — `packages/shared/src/schemas/env.ts` (add vars here AND `.env.example`, per repo rule).

## File structure

```
services/api/src/modules/voice/
  voice.module.ts            # wires controller + gateway + services
  voice.controller.ts        # POST /api/voice/incoming  → TwiML
  voice.gateway.ts           # ws server on /voice/relay; per-call socket loop
  call.service.ts            # voice prompt builder, handoff decision, metering
  phone-number.service.ts    # Twilio number provision / release
  twilio.client.ts           # thin Twilio SDK wrapper (injectable, mockable)
  twiml.ts                   # pure TwiML string builders (no I/O)
  dto/                       # any request DTOs
  __tests__/                 # specs
services/api/src/modules/billing/      # MODIFY: voice add-on price + webhook → enable/disable
packages/shared/src/schemas/env.ts     # MODIFY: TWILIO_*, VOICE_*, STRIPE_VOICE_PRICE_ID
services/api/prisma/schema.prisma      # MODIFY: enum + 2 tables + subscription voice fields
apps/web/src/pages/...                 # MODIFY/CREATE: Settings → Voice tab
```

---

## Task 1: Data model — enum, tables, subscription voice fields

**Files:**
- Modify: `services/api/prisma/schema.prisma`
- Migration: created by `prisma migrate`

- [ ] **Step 1: Add the `PHONE` channel value**

In `schema.prisma`, change the enum at line ~231:

```prisma
enum ConversationChannel {
  INSTAGRAM
  PHONE

  @@map("conversation_channel")
}
```

- [ ] **Step 2: Add the two new models** (place near other salon-scoped models)

```prisma
model SalonPhoneNumber {
  id         String   @id @default(uuid()) @map("id")
  salonId    String   @unique @map("salon_id")
  twilioSid  String   @unique @map("twilio_sid")
  e164       String   @unique @map("e164")
  status     String   @default("active") @map("status") // active | releasing | released
  isTrial    Boolean  @default(false) @map("is_trial")
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz
  updatedAt  DateTime @updatedAt @map("updated_at") @db.Timestamptz

  salon Salon @relation(fields: [salonId], references: [id])

  @@map("salon_phone_numbers")
}

model CallSession {
  id              String    @id @default(uuid()) @map("id")
  salonId         String    @map("salon_id")
  conversationId  String?   @map("conversation_id")
  callSid         String    @unique @map("call_sid")
  fromNumber      String    @map("from_number")
  durationSeconds Int       @default(0) @map("duration_seconds")
  outcome         String    @default("abandoned") @map("outcome") // booked | message | transferred | abandoned
  startedAt       DateTime  @default(now()) @map("started_at") @db.Timestamptz
  endedAt         DateTime? @map("ended_at") @db.Timestamptz

  salon        Salon         @relation(fields: [salonId], references: [id])
  conversation Conversation? @relation(fields: [conversationId], references: [id])

  @@index([salonId])
  @@map("call_sessions")
}
```

- [ ] **Step 3: Add voice fields to `Subscription` and back-relations**

In `model Subscription` add:

```prisma
  voiceEnabled    Boolean @default(false) @map("voice_enabled")
  includedMinutes Int     @default(0)     @map("included_minutes")
  minutesUsed     Int     @default(0)     @map("minutes_used")
```

Add back-relations on `model Salon`:

```prisma
  phoneNumber  SalonPhoneNumber?
  callSessions CallSession[]
```

Add to `model Conversation`:

```prisma
  callSessions CallSession[]
```

- [ ] **Step 4: Create the migration**

Run: `pnpm --filter @receptionist/api prisma:migrate -- --name voice_assistant`
Expected: a new folder under `services/api/prisma/migrations/` and `prisma generate` succeeds.

- [ ] **Step 5: Commit**

```bash
git add services/api/prisma/schema.prisma services/api/prisma/migrations
git commit -m "feat(voice): data model for phone numbers, call sessions, voice entitlement"
```

---

## Task 2: Env config + Twilio dependency

**Files:**
- Modify: `packages/shared/src/schemas/env.ts`
- Modify: `.env.example`
- Modify: `services/api/package.json` (add `twilio`)
- Create: `services/api/src/modules/voice/twilio.client.ts`
- Test: `services/api/src/modules/voice/__tests__/twilio.client.spec.ts`

- [ ] **Step 1: Add env vars to the Zod schema**

In `packages/shared/src/schemas/env.ts`, add (all optional so the app boots without voice configured — the feature no-ops when unset, mirroring how Meta keys are optional):

```ts
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  VOICE_WS_URL: z.string().optional(),        // wss://api.vibereception.com/voice/relay
  VOICE_DEFAULT_TTS_VOICE: z.string().default('Polly.Joanna-Neural'),
  STRIPE_VOICE_PRICE_ID: z.string().optional(),
  VOICE_TRIAL_MINUTE_CAP: z.coerce.number().default(40),
  VOICE_INCLUDED_MINUTES: z.coerce.number().default(500),
```

- [ ] **Step 2: Mirror into `.env.example`**

Append:

```
# Voice assistant (Twilio ConversationRelay)
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
VOICE_WS_URL=
VOICE_DEFAULT_TTS_VOICE=Polly.Joanna-Neural
STRIPE_VOICE_PRICE_ID=
VOICE_TRIAL_MINUTE_CAP=40
VOICE_INCLUDED_MINUTES=500
```

- [ ] **Step 3: Add the Twilio SDK**

Run: `pnpm --filter @receptionist/api add twilio`
Expected: `twilio` appears in `services/api/package.json` dependencies.

- [ ] **Step 4: Write the failing test for the client wrapper**

`services/api/src/modules/voice/__tests__/twilio.client.spec.ts`:

```ts
import { TwilioClient } from '../twilio.client';

describe('TwilioClient', () => {
  it('reports notConfigured when credentials are absent', () => {
    const client = new TwilioClient({ get: () => undefined } as never);
    expect(client.isConfigured()).toBe(false);
  });

  it('reports configured when sid + token present', () => {
    const cfg = { get: (k: string) => (k === 'TWILIO_ACCOUNT_SID' ? 'AC1' : 'tok') };
    const client = new TwilioClient(cfg as never);
    expect(client.isConfigured()).toBe(true);
  });
});
```

- [ ] **Step 5: Run it (fails — module missing)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/twilio.client.spec.ts`
Expected: FAIL (cannot find `../twilio.client`).

- [ ] **Step 6: Implement the wrapper**

`services/api/src/modules/voice/twilio.client.ts`:

```ts
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import twilio, { Twilio } from 'twilio';

@Injectable()
export class TwilioClient {
  private readonly logger = new Logger(TwilioClient.name);
  private readonly sid?: string;
  private readonly token?: string;
  private client?: Twilio;

  constructor(private readonly config: ConfigService) {
    this.sid = this.config.get<string>('TWILIO_ACCOUNT_SID');
    this.token = this.config.get<string>('TWILIO_AUTH_TOKEN');
  }

  isConfigured(): boolean {
    return Boolean(this.sid && this.token);
  }

  /** Lazily construct the real SDK client; throws if unconfigured. */
  raw(): Twilio {
    if (!this.isConfigured()) throw new Error('Twilio not configured');
    if (!this.client) this.client = twilio(this.sid!, this.token!);
    return this.client;
  }
}
```

- [ ] **Step 7: Run it (passes)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/twilio.client.spec.ts`
Expected: PASS (2 tests).

- [ ] **Step 8: Commit**

```bash
git add packages/shared/src/schemas/env.ts .env.example services/api/package.json pnpm-lock.yaml services/api/src/modules/voice/twilio.client.ts services/api/src/modules/voice/__tests__/twilio.client.spec.ts
git commit -m "feat(voice): twilio client wrapper + env config"
```

---

## Task 3: Pure TwiML builder

**Files:**
- Create: `services/api/src/modules/voice/twiml.ts`
- Test: `services/api/src/modules/voice/__tests__/twiml.spec.ts`

- [ ] **Step 1: Write the failing test**

`services/api/src/modules/voice/__tests__/twiml.spec.ts`:

```ts
import { connectConversationRelayTwiml, sayAndHangupTwiml } from '../twiml';

describe('twiml builders', () => {
  it('emits a ConversationRelay connect with ws url + voice', () => {
    const xml = connectConversationRelayTwiml({
      wsUrl: 'wss://x/voice/relay',
      voice: 'Polly.Joanna-Neural',
      welcomeGreeting: 'Hi, thanks for calling Glow Studio.',
    });
    expect(xml).toContain('<Connect>');
    expect(xml).toContain('<ConversationRelay url="wss://x/voice/relay"');
    expect(xml).toContain('ttsProvider="Amazon"');
    expect(xml).toContain('voice="Polly.Joanna-Neural"');
    expect(xml).toContain('welcomeGreeting="Hi, thanks for calling Glow Studio."');
    expect(xml.startsWith('<?xml')).toBe(true);
  });

  it('escapes XML-special characters in the greeting', () => {
    const xml = connectConversationRelayTwiml({
      wsUrl: 'wss://x', voice: 'v', welcomeGreeting: 'Tom & "Jo" <hi>',
    });
    expect(xml).toContain('Tom &amp; &quot;Jo&quot; &lt;hi&gt;');
    expect(xml).not.toContain('<hi>');
  });

  it('builds a say-then-hangup for the trial cap / errors', () => {
    const xml = sayAndHangupTwiml('Your trial limit was reached.');
    expect(xml).toContain('<Say>Your trial limit was reached.</Say>');
    expect(xml).toContain('<Hangup/>');
  });
});
```

- [ ] **Step 2: Run it (fails)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/twiml.spec.ts`
Expected: FAIL (cannot find `../twiml`).

- [ ] **Step 3: Implement**

`services/api/src/modules/voice/twiml.ts`:

```ts
function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const HEADER = '<?xml version="1.0" encoding="UTF-8"?>';

/**
 * ttsProvider maps our default-voice prefix: "Polly.*" => Amazon,
 * "Google.*" => Google, "<voiceId>" => ElevenLabs. MVP ships Amazon (Polly).
 */
function providerFor(voice: string): 'Amazon' | 'Google' | 'ElevenLabs' {
  if (voice.startsWith('Polly.')) return 'Amazon';
  if (voice.startsWith('Google.')) return 'Google';
  return 'ElevenLabs';
}

export function connectConversationRelayTwiml(opts: {
  wsUrl: string;
  voice: string;
  welcomeGreeting: string;
}): string {
  const provider = providerFor(opts.voice);
  return (
    HEADER +
    '<Response><Connect>' +
    `<ConversationRelay url="${esc(opts.wsUrl)}" ` +
    `ttsProvider="${provider}" voice="${esc(opts.voice)}" ` +
    'transcriptionProvider="Deepgram" ' +
    `welcomeGreeting="${esc(opts.welcomeGreeting)}" ` +
    'interruptible="true" />' +
    '</Connect></Response>'
  );
}

export function sayAndHangupTwiml(message: string): string {
  return `${HEADER}<Response><Say>${esc(message)}</Say><Hangup/></Response>`;
}

export function dialTransferTwiml(toE164: string): string {
  return `${HEADER}<Response><Dial>${esc(toE164)}</Dial></Response>`;
}
```

- [ ] **Step 4: Run it (passes)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/twiml.spec.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add services/api/src/modules/voice/twiml.ts services/api/src/modules/voice/__tests__/twiml.spec.ts
git commit -m "feat(voice): pure TwiML builders for ConversationRelay/say/dial"
```

---

## Task 4: CallService — handoff time-logic + metering (pure, heavily tested)

**Files:**
- Create: `services/api/src/modules/voice/call.service.ts`
- Test: `services/api/src/modules/voice/__tests__/call.service.spec.ts`

This task holds the business logic. Two pure decision functions are unit-tested in isolation; the orchestration method is thin.

- [ ] **Step 1: Write failing tests for the decision helpers**

`services/api/src/modules/voice/__tests__/call.service.spec.ts`:

```ts
import { decideHandoff, meterAllows } from '../call.service';

describe('decideHandoff', () => {
  const hours = { mon: { open: '09:00', close: '18:00' } }; // Monday 9–18

  it('returns transfer when within business hours and fallback set', () => {
    const at = new Date('2026-06-08T13:00:00Z'); // a Monday 13:00 UTC
    expect(
      decideHandoff({ businessHours: hours, timezone: 'UTC', fallbackNumber: '+1555', now: at }),
    ).toEqual({ action: 'transfer', toNumber: '+1555' });
  });

  it('returns message when after hours', () => {
    const at = new Date('2026-06-08T23:00:00Z'); // Monday 23:00 UTC
    expect(
      decideHandoff({ businessHours: hours, timezone: 'UTC', fallbackNumber: '+1555', now: at }),
    ).toEqual({ action: 'message' });
  });

  it('returns message when no fallback number even during hours', () => {
    const at = new Date('2026-06-08T13:00:00Z');
    expect(
      decideHandoff({ businessHours: hours, timezone: 'UTC', fallbackNumber: null, now: at }),
    ).toEqual({ action: 'message' });
  });
});

describe('meterAllows', () => {
  it('blocks a trial number past the cap', () => {
    expect(meterAllows({ isTrial: true, minutesUsed: 40, includedMinutes: 500, trialCap: 40 }))
      .toEqual({ allowed: false, reason: 'trial_cap' });
  });
  it('allows a trial number under the cap', () => {
    expect(meterAllows({ isTrial: true, minutesUsed: 10, includedMinutes: 500, trialCap: 40 }))
      .toEqual({ allowed: true });
  });
  it('allows paid past included minutes (overage billed, not blocked)', () => {
    expect(meterAllows({ isTrial: false, minutesUsed: 600, includedMinutes: 500, trialCap: 40 }))
      .toEqual({ allowed: true, overage: true });
  });
});
```

- [ ] **Step 2: Run them (fail)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/call.service.spec.ts`
Expected: FAIL (cannot find `../call.service`).

- [ ] **Step 3: Implement the helpers + service shell**

`services/api/src/modules/voice/call.service.ts`. Use Luxon (repo standard — never `new Date(string)` for salon times) to resolve the day/time in the salon timezone. The `businessHours` JSON shape is `{ mon: { open, close }, ... }` keyed by lowercase 3-letter day; confirm against the existing helper found via `grep -rn "businessHours" services/api/src/modules/booking` and reuse that parser if present rather than re-implementing.

```ts
import { Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';

export type HandoffDecision =
  | { action: 'transfer'; toNumber: string }
  | { action: 'message' };

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export function decideHandoff(input: {
  businessHours: Record<string, { open: string; close: string } | null> | null;
  timezone: string;
  fallbackNumber: string | null;
  now: Date;
}): HandoffDecision {
  if (!input.fallbackNumber) return { action: 'message' };
  const dt = DateTime.fromJSDate(input.now, { zone: input.timezone });
  const day = input.businessHours?.[DAY_KEYS[dt.weekday % 7]];
  if (!day) return { action: 'message' };
  const [oh, om] = day.open.split(':').map(Number);
  const [ch, cm] = day.close.split(':').map(Number);
  const mins = dt.hour * 60 + dt.minute;
  const inHours = mins >= oh * 60 + om && mins < ch * 60 + cm;
  return inHours ? { action: 'transfer', toNumber: input.fallbackNumber } : { action: 'message' };
}

export function meterAllows(input: {
  isTrial: boolean;
  minutesUsed: number;
  includedMinutes: number;
  trialCap: number;
}): { allowed: boolean; reason?: 'trial_cap'; overage?: boolean } {
  if (input.isTrial && input.minutesUsed >= input.trialCap) {
    return { allowed: false, reason: 'trial_cap' };
  }
  if (!input.isTrial && input.minutesUsed >= input.includedMinutes) {
    return { allowed: true, overage: true };
  }
  return { allowed: true };
}

@Injectable()
export class CallService {
  /** Build the spoken-style system prompt variant (short sentences, no markdown). */
  buildVoiceSystemPromptSuffix(): string {
    return [
      'You are speaking ALOUD on a phone call, not writing.',
      'Keep replies to one or two short sentences. Ask one question at a time.',
      'No markdown, no emoji, no lists, no URLs read aloud.',
      'If you need to send a booking link, say you will text it after the call.',
    ].join(' ');
  }
}
```

Note: `DAY_KEYS[dt.weekday % 7]` maps Luxon weekday (1=Mon..7=Sun) so that `7 % 7 = 0 = sun` and `1 = mon`.

- [ ] **Step 4: Run them (pass)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/call.service.spec.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add services/api/src/modules/voice/call.service.ts services/api/src/modules/voice/__tests__/call.service.spec.ts
git commit -m "feat(voice): handoff time-logic + minute metering decisions"
```

---

## Task 5: PhoneNumberService — provision / release

**Files:**
- Create: `services/api/src/modules/voice/phone-number.service.ts`
- Test: `services/api/src/modules/voice/__tests__/phone-number.service.spec.ts`

- [ ] **Step 1: Write the failing test (Twilio + Prisma mocked)**

```ts
import { PhoneNumberService } from '../phone-number.service';

const mkTwilio = () => ({
  isConfigured: () => true,
  raw: () => ({
    availablePhoneNumbers: () => ({
      local: { list: jest.fn().mockResolvedValue([{ phoneNumber: '+15551230000' }]) },
    }),
    incomingPhoneNumbers: {
      create: jest.fn().mockResolvedValue({ sid: 'PN1', phoneNumber: '+15551230000' }),
    },
  }),
});

const mkPrisma = () => ({
  salonPhoneNumber: {
    findUnique: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'x', ...data })),
    update: jest.fn().mockResolvedValue({}),
  },
});

describe('PhoneNumberService.provisionForSalon', () => {
  it('buys a local number and stores it', async () => {
    const twilio = mkTwilio();
    const prisma = mkPrisma();
    const svc = new PhoneNumberService(twilio as never, prisma as never, {
      get: () => 'https://api/voice/incoming',
    } as never);
    const result = await svc.provisionForSalon('salon1', { isTrial: false, areaCode: '555' });
    expect(result.e164).toBe('+15551230000');
    expect(prisma.salonPhoneNumber.create).toHaveBeenCalled();
  });

  it('is idempotent — returns existing number if salon already has one', async () => {
    const prisma = mkPrisma();
    prisma.salonPhoneNumber.findUnique.mockResolvedValue({ e164: '+15559999999', twilioSid: 'PNx' });
    const svc = new PhoneNumberService(mkTwilio() as never, prisma as never, { get: () => 'u' } as never);
    const result = await svc.provisionForSalon('salon1', { isTrial: false });
    expect(result.e164).toBe('+15559999999');
    expect(prisma.salonPhoneNumber.create).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run it (fails)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/phone-number.service.spec.ts`
Expected: FAIL (cannot find module).

- [ ] **Step 3: Implement**

`services/api/src/modules/voice/phone-number.service.ts`:

```ts
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TwilioClient } from './twilio.client.js';

@Injectable()
export class PhoneNumberService {
  private readonly logger = new Logger(PhoneNumberService.name);

  constructor(
    private readonly twilio: TwilioClient,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async provisionForSalon(
    salonId: string,
    opts: { isTrial: boolean; areaCode?: string },
  ): Promise<{ e164: string; twilioSid: string }> {
    const existing = await this.prisma.salonPhoneNumber.findUnique({ where: { salonId } });
    if (existing) return { e164: existing.e164, twilioSid: existing.twilioSid };
    if (!this.twilio.isConfigured()) throw new Error('Twilio not configured');

    const voiceUrl = this.config.get<string>('VOICE_WS_URL_INCOMING') // see note below
      ?? `${this.config.get<string>('API_PUBLIC_URL') ?? ''}/api/voice/incoming`;

    const client = this.twilio.raw();
    const available = await client
      .availablePhoneNumbers('US')
      .local.list({ areaCode: opts.areaCode ? Number(opts.areaCode) : undefined, limit: 1 });
    if (available.length === 0) throw new Error('No available numbers');

    const bought = await client.incomingPhoneNumbers.create({
      phoneNumber: available[0].phoneNumber,
      voiceUrl,
      voiceMethod: 'POST',
    });

    await this.prisma.salonPhoneNumber.create({
      data: { salonId, twilioSid: bought.sid, e164: bought.phoneNumber, isTrial: opts.isTrial, status: 'active' },
    });
    this.logger.log({ salonId, e164: bought.phoneNumber }, 'provisioned voice number');
    return { e164: bought.phoneNumber, twilioSid: bought.sid };
  }

  async releaseForSalon(salonId: string): Promise<void> {
    const row = await this.prisma.salonPhoneNumber.findUnique({ where: { salonId } });
    if (!row) return;
    if (this.twilio.isConfigured()) {
      try {
        await this.twilio.raw().incomingPhoneNumbers(row.twilioSid).remove();
      } catch (err) {
        this.logger.error({ salonId, err: String(err) }, 'failed to release Twilio number');
      }
    }
    await this.prisma.salonPhoneNumber.update({
      where: { salonId },
      data: { status: 'released' },
    });
  }
}
```

Note on `voiceUrl`: confirm whether the codebase already exposes a public API base URL config; if not, reuse `frontendUrl`'s sibling or add `API_PUBLIC_URL` to the env schema in Task 2. The incoming webhook is HTTP (`/api/voice/incoming`), distinct from the WebSocket (`VOICE_WS_URL`).

- [ ] **Step 4: Run it (passes)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/phone-number.service.spec.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add services/api/src/modules/voice/phone-number.service.ts services/api/src/modules/voice/__tests__/phone-number.service.spec.ts
git commit -m "feat(voice): provision/release Twilio numbers per salon (idempotent)"
```

---

## Task 6: VoiceController — incoming-call webhook → TwiML

**Files:**
- Create: `services/api/src/modules/voice/voice.controller.ts`
- Test: `services/api/src/modules/voice/__tests__/voice.controller.spec.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { VoiceController } from '../voice.controller';

const salon = { id: 's1', name: 'Glow Studio' };
const mkDeps = (phoneRow: unknown) => ({
  prisma: {
    salonPhoneNumber: { findUnique: jest.fn().mockResolvedValue(phoneRow) },
    salon: { findUnique: jest.fn().mockResolvedValue(salon) },
  },
  config: { get: (k: string) => (k === 'VOICE_WS_URL' ? 'wss://x/voice/relay' : 'Polly.Joanna-Neural') },
  meter: { allowsForSalon: jest.fn().mockResolvedValue({ allowed: true }) },
});

describe('VoiceController.incoming', () => {
  it('returns ConversationRelay TwiML for a known number', async () => {
    const d = mkDeps({ salonId: 's1', isTrial: false });
    const c = new VoiceController(d.prisma as never, d.config as never, d.meter as never);
    const xml = await c.incoming({ To: '+15551230000', From: '+15557654321', CallSid: 'CA1' } as never);
    expect(xml).toContain('<ConversationRelay');
    expect(xml).toContain('wss://x/voice/relay');
    expect(xml).toContain('Glow Studio');
  });

  it('says+hangs up when trial cap reached', async () => {
    const d = mkDeps({ salonId: 's1', isTrial: true });
    d.meter.allowsForSalon.mockResolvedValue({ allowed: false, reason: 'trial_cap' });
    const c = new VoiceController(d.prisma as never, d.config as never, d.meter as never);
    const xml = await c.incoming({ To: '+15551230000', From: '+1', CallSid: 'CA2' } as never);
    expect(xml).toContain('<Hangup/>');
    expect(xml).not.toContain('<ConversationRelay');
  });
});
```

- [ ] **Step 2: Run it (fails)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/voice.controller.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`services/api/src/modules/voice/voice.controller.ts`. Returns `text/xml`. The WS URL carries the `CallSid` and salon id as query params so the gateway can correlate without shared memory.

```ts
import { Controller, Post, Body, Header, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service.js';
import { VoiceMeterService } from './voice-meter.service.js';
import { connectConversationRelayTwiml, sayAndHangupTwiml } from './twiml.js';

interface TwilioVoiceWebhook { To: string; From: string; CallSid: string }

@Controller('voice')
export class VoiceController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly meter: VoiceMeterService,
  ) {}

  @Post('incoming')
  @Header('Content-Type', 'text/xml')
  async incoming(@Body() body: TwilioVoiceWebhook): Promise<string> {
    const phone = await this.prisma.salonPhoneNumber.findUnique({ where: { e164: body.To } });
    if (!phone) return sayAndHangupTwiml('This number is not active.');

    const verdict = await this.meter.allowsForSalon(phone.salonId);
    if (!verdict.allowed && verdict.reason === 'trial_cap') {
      return sayAndHangupTwiml(
        'Your free trial limit has been reached. Please subscribe to keep your voice receptionist active.',
      );
    }

    const salon = await this.prisma.salon.findUnique({ where: { id: phone.salonId } });
    if (!salon) throw new NotFoundException();

    const base = this.config.get<string>('VOICE_WS_URL') ?? '';
    const wsUrl = `${base}?callSid=${encodeURIComponent(body.CallSid)}&salonId=${encodeURIComponent(phone.salonId)}`;
    const voice = this.config.get<string>('VOICE_DEFAULT_TTS_VOICE') ?? 'Polly.Joanna-Neural';

    return connectConversationRelayTwiml({
      wsUrl,
      voice,
      welcomeGreeting: `Hi, thanks for calling ${salon.name}. How can I help you today?`,
    });
  }
}
```

(Define `VoiceMeterService.allowsForSalon(salonId)` as a thin DB wrapper around `meterAllows` from Task 4 — create `voice-meter.service.ts` with a test mirroring Task 4's cases but reading the subscription + phone row. Follow the same TDD steps: failing test → implement → pass → commit.)

- [ ] **Step 4: Run it (passes)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/voice.controller.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/api/src/modules/voice/voice.controller.ts services/api/src/modules/voice/voice-meter.service.ts services/api/src/modules/voice/__tests__/voice.controller.spec.ts services/api/src/modules/voice/__tests__/voice-meter.service.spec.ts
git commit -m "feat(voice): incoming-call webhook returns ConversationRelay TwiML + meter gate"
```

---

## Task 7: VoiceGateway — ConversationRelay WebSocket loop

**Files:**
- Create: `services/api/src/modules/voice/voice.gateway.ts`
- Modify: `services/api/src/main.ts` (attach the ws server to the HTTP server on `/voice/relay`)
- Test: `services/api/src/modules/voice/__tests__/voice.gateway.spec.ts`

ConversationRelay frames (JSON over the socket): inbound `{type:'setup', callSid, ...}`, `{type:'prompt', voicePrompt:'<text>'}`, `{type:'interrupt'}`, `{type:'dtmf', digit}`. Outbound to speak: `{type:'text', token:'<chunk>', last:false}`.

- [ ] **Step 1: Write the failing test (drive the handler with fake frames)**

```ts
import { VoiceGateway } from '../voice.gateway';

function fakeSocket() {
  const sent: string[] = [];
  return {
    sent,
    send: (s: string) => sent.push(s),
    close: jest.fn(),
    on: jest.fn(),
  };
}

describe('VoiceGateway.handleFrame', () => {
  it('on prompt, streams Claude deltas back as text frames', async () => {
    const conversation = {
      processInboundMessageStream: jest.fn().mockImplementation(async (p) => {
        await p.onTextDelta('Sure');
        await p.onTextDelta(', tomorrow at 3?');
        return { finalText: 'Sure, tomorrow at 3?' };
      }),
    };
    const gw = new VoiceGateway(conversation as never, {} as never, {} as never);
    const sock = fakeSocket();
    const ctx = { callSid: 'CA1', salonId: 's1' };
    await gw.handleFrame(sock as never, ctx, JSON.stringify({ type: 'prompt', voicePrompt: 'book me in' }));

    const texts = sock.sent.map((s) => JSON.parse(s));
    expect(texts[0]).toMatchObject({ type: 'text', token: 'Sure' });
    expect(texts.at(-1)).toMatchObject({ type: 'text', last: true });
    expect(conversation.processInboundMessageStream).toHaveBeenCalledWith(
      expect.objectContaining({ salonId: 's1', channel: 'PHONE', content: 'book me in' }),
    );
  });
});
```

- [ ] **Step 2: Run it (fails)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/voice.gateway.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the gateway**

`services/api/src/modules/voice/voice.gateway.ts`. The gateway is a plain injectable (not `@WebSocketGateway`, since `@nestjs/websockets` is not installed — we attach a raw `ws` server in `main.ts`). It exposes `handleFrame(socket, ctx, raw)` which is unit-testable, plus `attach(server)` for wiring.

```ts
import { Injectable, Logger } from '@nestjs/common';
import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'http';
import { URL } from 'url';
import { ConversationService } from '../conversation/conversation.service.js';
import { CallService } from './call.service.js';
import { CallSessionService } from './call-session.service.js';
import { ConversationChannel } from '@prisma/client';

interface CallCtx { callSid: string; salonId: string }

@Injectable()
export class VoiceGateway {
  private readonly logger = new Logger(VoiceGateway.name);

  constructor(
    private readonly conversation: ConversationService,
    private readonly call: CallService,
    private readonly sessions: CallSessionService,
  ) {}

  attach(server: Server): void {
    const wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req, socket, head) => {
      if (!req.url?.startsWith('/voice/relay')) return;
      wss.handleUpgrade(req, socket, head, (ws) => {
        const u = new URL(req.url!, 'http://x');
        const ctx: CallCtx = {
          callSid: u.searchParams.get('callSid') ?? '',
          salonId: u.searchParams.get('salonId') ?? '',
        };
        void this.sessions.start(ctx.callSid, ctx.salonId);
        ws.on('message', (data) => void this.handleFrame(ws, ctx, data.toString()));
        ws.on('close', () => void this.sessions.finalize(ctx.callSid));
      });
    });
  }

  async handleFrame(ws: Pick<WebSocket, 'send' | 'close'>, ctx: CallCtx, raw: string): Promise<void> {
    let frame: { type: string; voicePrompt?: string };
    try { frame = JSON.parse(raw); } catch { return; }
    if (frame.type !== 'prompt' || !frame.voicePrompt) return;

    await this.conversation.processInboundMessageStream({
      salonId: ctx.salonId,
      externalUserId: ctx.callSid,
      externalUserName: 'Phone caller',
      channel: ConversationChannel.PHONE,
      content: frame.voicePrompt,
      onTextDelta: async (delta: string) => {
        ws.send(JSON.stringify({ type: 'text', token: delta, last: false }));
      },
      onToolCall: async () => {},
    });
    ws.send(JSON.stringify({ type: 'text', token: '', last: true }));
  }
}
```

(Create `call-session.service.ts` with `start(callSid, salonId)` → upsert a `CallSession`, and `finalize(callSid)` → set `endedAt`, compute `durationSeconds`, increment the salon's `minutesUsed` (ceil to minutes). TDD it with the same failing-test-first rhythm; mock Prisma.)

- [ ] **Step 3b: Wire handoff execution into `onToolCall` (closes the spec's time-aware handoff)**

The conversation engine exposes escalation via `HANDOFF_TOOLS` (`anthropic.service.ts:217`) and `ConversationService.handleEscalateToHuman`. In the gateway's `onToolCall(name, input)`, detect the escalation tool by name; when it fires, call `CallService` to resolve the action and act on the socket:

```ts
onToolCall: async (name: string, input: Record<string, unknown>) => {
  if (!name.toLowerCase().includes('escalat') && !name.toLowerCase().includes('handoff')) return;
  const decision = await this.call.resolveHandoff(ctx.salonId); // wraps decideHandoff with salon + fallback lookup
  if (decision.action === 'transfer') {
    // Tell ConversationRelay to end the AI session and warm-transfer the live call.
    ws.send(JSON.stringify({ type: 'end', handoffData: JSON.stringify({ transferTo: decision.toNumber }) }));
    await this.sessions.markOutcome(ctx.callSid, 'transferred');
  } else {
    // After-hours / no fallback: the AI continues, but in message-taking mode.
    ws.send(JSON.stringify({ type: 'text', token: 'I can take a message and have the team call you back. ', last: false }));
    await this.sessions.markOutcome(ctx.callSid, 'message');
  }
},
```

Add `CallService.resolveHandoff(salonId)` — loads the salon (`businessHours`, `timezone`) + the salon's verified fallback number, then returns `decideHandoff({...})`. TDD it: mock Prisma, assert transfer vs message for in-hours/after-hours/no-fallback (reuse the Task 4 cases at the service layer). Add `CallSessionService.markOutcome(callSid, outcome)`.

Note on the actual transfer mechanism: ConversationRelay ends with a handoff signal; the live call returns to Twilio, where your call's TwiML (or a status-callback handler) issues `dialTransferTwiml(decision.toNumber)` from `twiml.ts`. Confirm the exact ConversationRelay end/handoff frame shape against the current docs (`https://www.twilio.com/docs/voice/twiml/connect/conversationrelay`) during implementation — the `type:'end'` + handoff-data contract is the part most likely to have changed.

- [ ] **Step 4: Wire the gateway into `main.ts`**

In `services/api/src/main.ts`, after `await app.listen(port);`, resolve and attach:

```ts
const voiceGateway = app.get(VoiceGateway);
voiceGateway.attach(app.getHttpServer());
```

- [ ] **Step 5: Run the gateway test (passes)**

Run: `pnpm --filter @receptionist/api exec jest src/modules/voice/__tests__/voice.gateway.spec.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add services/api/src/modules/voice/voice.gateway.ts services/api/src/modules/voice/call-session.service.ts services/api/src/main.ts services/api/src/modules/voice/__tests__/voice.gateway.spec.ts services/api/src/modules/voice/__tests__/call-session.service.spec.ts
git commit -m "feat(voice): ConversationRelay websocket gateway streaming Claude replies"
```

---

## Task 8: VoiceModule wiring

**Files:**
- Create: `services/api/src/modules/voice/voice.module.ts`
- Modify: `services/api/src/app.module.ts`

- [ ] **Step 1: Create the module**

```ts
import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { ConversationModule } from '../conversation/conversation.module.js';
import { TwilioClient } from './twilio.client.js';
import { CallService } from './call.service.js';
import { CallSessionService } from './call-session.service.js';
import { VoiceMeterService } from './voice-meter.service.js';
import { PhoneNumberService } from './phone-number.service.js';
import { VoiceController } from './voice.controller.js';
import { VoiceGateway } from './voice.gateway.js';

@Module({
  imports: [PrismaModule, ConversationModule],
  controllers: [VoiceController],
  providers: [
    TwilioClient, CallService, CallSessionService, VoiceMeterService,
    PhoneNumberService, VoiceGateway,
  ],
  exports: [PhoneNumberService, VoiceGateway],
})
export class VoiceModule {}
```

(`twiml.ts` exports pure functions — import them directly where used; do not register them as providers.)

- [ ] **Step 2: Register in `app.module.ts`**

Add `VoiceModule` to the `imports` array (follow the existing import style — `.js` extension, alphabetical grouping if present).

- [ ] **Step 3: Verify boot + full typecheck**

Run: `pnpm --filter @receptionist/api run check-types`
Expected: 0 errors.

- [ ] **Step 4: Commit**

```bash
git add services/api/src/modules/voice/voice.module.ts services/api/src/app.module.ts
git commit -m "feat(voice): register VoiceModule"
```

---

## Task 9: Stripe add-on → enable/disable voice + provisioning

**Files:**
- Modify: `services/api/src/billing/billing.service.ts`
- Modify: `services/api/src/billing/billing.controller.ts` (a `createVoiceCheckout` route)
- Modify: the Stripe webhook handler (find via `grep -rn "constructEvent\|webhook" services/api/src/billing`)
- Test: `services/api/src/billing/__tests__/voice-addon.spec.ts`

- [ ] **Step 1: Write the failing test for the webhook → enable flow**

```ts
import { applyVoiceSubscriptionChange } from '../voice-addon';

describe('applyVoiceSubscriptionChange', () => {
  it('enables voice + provisions a number when the voice price becomes active', async () => {
    const prisma = {
      subscription: { update: jest.fn().mockResolvedValue({}) },
    };
    const phone = { provisionForSalon: jest.fn().mockResolvedValue({ e164: '+1', twilioSid: 'PN' }) };
    await applyVoiceSubscriptionChange(
      { salonId: 's1', userId: 'u1', active: true, includedMinutes: 500 },
      prisma as never, phone as never,
    );
    expect(prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ voiceEnabled: true, includedMinutes: 500 }) }),
    );
    expect(phone.provisionForSalon).toHaveBeenCalledWith('s1', { isTrial: false });
  });

  it('disables voice + releases the number when canceled', async () => {
    const prisma = { subscription: { update: jest.fn().mockResolvedValue({}) } };
    const phone = { releaseForSalon: jest.fn().mockResolvedValue(undefined) };
    await applyVoiceSubscriptionChange(
      { salonId: 's1', userId: 'u1', active: false, includedMinutes: 0 },
      prisma as never, phone as never,
    );
    expect(prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ voiceEnabled: false }) }),
    );
    expect(phone.releaseForSalon).toHaveBeenCalledWith('s1');
  });
});
```

- [ ] **Step 2: Run it (fails)**

Run: `pnpm --filter @receptionist/api exec jest src/billing/__tests__/voice-addon.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `voice-addon.ts` + wire into the webhook**

Create `services/api/src/billing/voice-addon.ts`:

```ts
import type { PrismaService } from '../prisma/prisma.service.js';
import type { PhoneNumberService } from '../modules/voice/phone-number.service.js';

export async function applyVoiceSubscriptionChange(
  ev: { salonId: string; userId: string; active: boolean; includedMinutes: number },
  prisma: PrismaService,
  phone: PhoneNumberService,
): Promise<void> {
  await prisma.subscription.update({
    where: { userId: ev.userId },
    data: { voiceEnabled: ev.active, includedMinutes: ev.includedMinutes },
  });
  if (ev.active) await phone.provisionForSalon(ev.salonId, { isTrial: false });
  else await phone.releaseForSalon(ev.salonId);
}
```

In the existing Stripe webhook handler, detect when a subscription's items include `STRIPE_VOICE_PRICE_ID` (active) vs not, and call `applyVoiceSubscriptionChange`. Add a `createVoiceCheckout` controller method mirroring the existing checkout (`billing.service.ts:104`) but with `line_items: [{ price: STRIPE_VOICE_PRICE_ID, quantity: 1 }]`.

- [ ] **Step 4: Run it (passes)**

Run: `pnpm --filter @receptionist/api exec jest src/billing/__tests__/voice-addon.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/api/src/billing services/api/src/modules/voice
git commit -m "feat(voice): stripe voice add-on enables/disables voice + (de)provisions number"
```

---

## Task 10: Frontend — Settings → Voice tab

**Files:**
- Create: `apps/web/src/pages/settings/voice-section.tsx` (follow the existing settings-section pattern — find a sibling, e.g. `grep -rln "Settings" apps/web/src/pages | head`)
- Modify: settings page/router to add the "Voice" tab
- Modify: `apps/web/src/lib/api-client.ts` (voice endpoints: get status, start checkout)
- Test: `apps/web/src/pages/settings/__tests__/voice-section.test.tsx`

- [ ] **Step 1: Write the failing component test**

```tsx
import { render, screen } from '@testing-library/react';
import { VoiceSection } from '../voice-section';

vi.mock('@/lib/hooks/voice', () => ({
  useVoiceStatus: () => ({ data: { enabled: true, number: '+1 555 123 0000', minutesUsed: 120, includedMinutes: 500 } }),
}));

describe('VoiceSection', () => {
  it('shows the provisioned number and usage when enabled', () => {
    render(<VoiceSection />);
    expect(screen.getByText(/\+1 555 123 0000/)).toBeInTheDocument();
    expect(screen.getByText(/120.*\/.*500/)).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run it (fails)**

Run: `pnpm --filter @receptionist/web exec vitest run src/pages/settings/__tests__/voice-section.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement the section** (enable CTA → Stripe checkout when disabled; number + voice picker + fallback-number field + usage meter when enabled). Use existing UI primitives from `apps/web/src/components/ui/` and the editorial design system. Wire data through a `useVoiceStatus` TanStack Query hook + `api-client` methods (`GET /api/voice/status`, `POST /api/voice/checkout`).

- [ ] **Step 4: Register the tab** in the settings router/layout alongside Profile/Booking.

- [ ] **Step 5: Run it (passes) + web typecheck**

Run: `pnpm --filter @receptionist/web exec vitest run src/pages/settings/__tests__/voice-section.test.tsx`
Run: `pnpm --filter @receptionist/web run check-types`
Expected: PASS; 0 type errors.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src
git commit -m "feat(voice): Settings → Voice tab (enable, number, usage, fallback)"
```

---

## Task 11: Full verification

- [ ] **Step 1: Backend typecheck + voice/billing tests**

Run: `pnpm --filter @receptionist/api run check-types`
Run: `pnpm --filter @receptionist/api exec jest src/modules/voice src/billing`
Expected: 0 type errors; all green.

- [ ] **Step 2: Lint changed files**

Run: `pnpm --filter @receptionist/api exec eslint src/modules/voice src/billing`
Expected: clean.

- [ ] **Step 3: Frontend tests + typecheck**

Run: `pnpm --filter @receptionist/web run check-types && pnpm --filter @receptionist/web exec vitest run src/pages/settings`
Expected: green.

- [ ] **Step 4: Manual smoke (staging Twilio number)** — buy one test number pointed at a tunnel to local `/api/voice/incoming`, call it, confirm: greeting plays, a booking question runs `check_availability`, a "talk to a human" after hours takes a message, transcript appears in the inbox with the 📞 badge, `CallSession` minutes increment.

---

## Notes carried from the spec (resolve during implementation)

- **Twilio number compliance:** US local numbers may need a registered regulatory bundle; handle the purchase error path in `PhoneNumberService` (surface to dashboard, don't leave `voiceEnabled` true without a number).
- **Stripe overage billing:** this plan tracks `minutesUsed` and flags overage; the actual metered-usage charge (Stripe usage records vs. monthly true-up) is deferred — confirm the billing mechanic before charging overage.
- **ElevenLabs premium:** MVP ships Polly (`Polly.Joanna-Neural`, bundled rate). Verify ElevenLabs pass-through cost before exposing it in the Phase-2 voice picker.
- **TZ=UTC:** all backend tests run under `TZ=UTC` (repo convention) — the `decideHandoff` tests already assume this.
</content>
