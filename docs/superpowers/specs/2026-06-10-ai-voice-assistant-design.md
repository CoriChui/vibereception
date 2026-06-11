# AI Voice Assistant — Design

**Date:** 2026-06-10
**Status:** Approved (design); pending implementation plan
**Author:** Konstantin + Claude

## Summary

Add an inbound AI voice receptionist to VibeReception. Each salon (on a paid
voice add-on) gets a dedicated phone number; customers call it, an AI voice
agent answers, handles questions, and books appointments — the voice mirror of
the existing Instagram DM flow. The AI brain, knowledge base, persona, and
booking tools are **reused unchanged**; only a telephony layer is added.

The telephony/audio layer is **Twilio ConversationRelay**, which handles
speech-to-text, turn-taking, interruptions, text-to-speech, and automatic
language detection. Our server only ever exchanges **text** with Twilio over a
WebSocket, so it pipes directly into the existing `AnthropicService.generateResponse`
engine with the existing booking tools.

## Scope

**In scope (inbound only):**
- Per-salon inbound phone number, AI voice answering.
- Q&A grounded in the salon's knowledge base (same as DM).
- Appointment booking via the existing booking tools.
- Time-aware human handoff (warm transfer in business hours; take-a-message
  otherwise).
- Multilingual (auto-detect, reply in caller's language).
- Paid add-on, number auto-provisioning, minute metering, trial cap.

**Out of scope (not now):**
- Outbound calls (reminders, re-engagement, no-show follow-ups).
- Multiple numbers per salon (single number default; extra numbers are a later
  paid extra).
- Call recordings / post-call summaries (Phase 2).
- Per-salon voice selection UI (Phase 2; MVP uses a sensible default voice).

## Decisions (locked during brainstorming)

| Decision | Choice |
| --- | --- |
| Direction | Inbound only |
| Stack | Twilio ConversationRelay + existing Claude brain (not a managed all-in-one platform, not realtime speech-to-speech) |
| Pricing | Voice = paid add-on at **+$79/mo**; **500 included minutes**; overage ~$0.25/min |
| Number provisioning | **1 local number auto-provisioned** on add-on enable; released on disable. Not included in base plan or by default. |
| Trial | Trial number with a **hard 40-minute cap**, then a graceful "trial limit reached" message |
| Human handoff | **Time-aware**: warm transfer to salon's verified fallback number during business hours; take-a-message after hours or on no-answer |

## Cost basis (Twilio, current as of 2026-06)

| Component | Cost |
| --- | --- |
| Phone number rental | ~$1.15 / number / month |
| Inbound voice (US local) | ~$0.0085 / min |
| ConversationRelay (STT + TTS bundled) | $0.07 / min |
| Claude (Haiku) tokens | ~$0.01 / call |
| **All-in** | **≈ $0.09–0.10 / min** |

A typical 4-minute booking call costs ≈ $0.35–0.40. At 500 included minutes the
raw cost is ≈ $46/mo + $1.15 number, so the $79 add-on holds a margin floor of
~$32 plus overage margin (~$0.25 charged vs ~$0.09 cost). Voice is ~10–50× more
expensive per interaction than Instagram DMs, which is **why it must be metered
and never bundled into "unlimited" flat pricing.**

## Architecture

```
Caller → Twilio number (per salon)
   │  incoming-call webhook (HTTP)
   ▼
VoiceController → returns TwiML <ConversationRelay ws=…, voice=…, language=auto>
   │  WebSocket (text in / text out)
   ▼
VoiceGateway ⇄ CallService → AnthropicService.generateResponse + booking tools
   │                            (SAME brain / KB / persona as Instagram DMs)
   ▼  text replies → Twilio TTS (ElevenLabs / Polly / Google) → caller
Transcript persisted as Conversation(channel = PHONE) → same dashboard inbox
```

Twilio owns all audio. Our backend is the brain and only handles text. This is
the same separation the codebase already assumes: `generateResponse()` is
channel-agnostic (takes a system prompt + messages + tools), and
`ConversationChannel` is built to extend.

## Components

New module: `services/api/src/modules/voice/`

- **`voice.controller.ts`** — Twilio incoming-call webhook. Resolves the salon
  from the called number, then returns TwiML containing a `<ConversationRelay>`
  element pointing at the WebSocket URL, configured with the salon's voice and
  automatic language detection.
- **`voice.gateway.ts`** — the ConversationRelay WebSocket handler. Processes
  Twilio frames: `setup` (call start), `prompt` (transcribed caller speech),
  `interrupt` (caller barge-in), `dtmf` (keypad). Streams Claude's reply back
  as `text` tokens so Twilio can begin speaking before generation completes.
- **`call.service.ts`** — per-call orchestration: builds the voice-tuned system
  prompt, runs `generateResponse` with the booking tools, applies handoff logic,
  records the `CallSession` and its outcome.
- **`phone-number.service.ts`** — provisions a Twilio number on add-on enable
  (search local availability, purchase, attach webhook), releases it on disable.

Reused unchanged:
- `AnthropicService.generateResponse` (+ token streaming).
- Booking tools: `check_availability`, `book_appointment`, `find_service`.
- Knowledge base / persona / salon profile.

The DM persona prose is long-form; a **voice-tuned system prompt variant** is
required — short, spoken-style sentences, no markdown, one question at a time —
because long written replies sound wrong read aloud. This is a prompt variant,
not a second brain.

## Data model (Prisma)

- `ConversationChannel.PHONE` — new enum value. Calls reuse `Conversation` +
  `Message` so they appear in the same inbox as DMs.
- **`SalonPhoneNumber`** — `id`, `salonId`, `twilioSid`, `e164`, `status`
  (active / releasing / released), `isTrial`, timestamps.
- **`CallSession`** — `id`, `conversationId`, `salonId`, `fromNumber`,
  `durationSeconds`, `outcome` (`booked` | `message` | `transferred` |
  `abandoned`), `startedAt`, `endedAt`.
- **Subscription voice entitlement** — `voiceEnabled` (bool), `includedMinutes`
  (default 500), `minutesUsed` (resets each billing cycle), with overage tracked
  for billing.

## Data flow — a call

1. Caller dials the salon's number → Twilio webhook → `VoiceController` resolves
   salon, returns `<ConversationRelay>` TwiML (voice + language config).
2. Twilio opens the WebSocket → `VoiceGateway` receives `setup`, creates a
   `Conversation(channel = PHONE)` + `CallSession`.
3. Caller speaks → Twilio sends `prompt` (text) → `CallService` appends to the
   conversation, calls `generateResponse` with booking tools.
4. Claude streams reply tokens → `VoiceGateway` relays as `text` → Twilio speaks
   them. Tool calls (availability, booking) run server-side mid-turn.
5. On handoff trigger → time-aware logic (below). On hang-up → finalize
   `CallSession` outcome + duration; increment `minutesUsed`.

## Time-aware handoff

Trigger: explicit "talk to a human," low model confidence, or repeated failure
to resolve. On trigger, `CallService` reads `salon.business_hours`:

- **In business hours** → `<Dial>` warm transfer to the salon's verified
  fallback number. If unanswered → fall through to take-a-message.
- **After hours / no answer** → take-a-message: capture caller name, number, and
  reason; save to the conversation; notify the salon (email + dashboard);
  reassure the caller that someone will call back.

Requires a new salon setting: **verified fallback phone number**.

## Pricing, metering & guardrails

- Voice add-on = **+$79/mo** via Stripe (new price). On subscribe →
  `phone-number.service` provisions 1 local number and sets `voiceEnabled`. On
  cancel → release the number, clear `voiceEnabled`.
- Each `CallSession` records duration → aggregated into `minutesUsed`. **500
  included**; minutes beyond that are tracked as overage for billing (~$0.25/min).
- **Trial:** trial number capped at **40 minutes**. On reaching the cap, the AI
  plays a graceful "trial limit reached — please subscribe" message and ends.
- **Fraud guardrails (voice numbers are a toll-fraud target):**
  - Inbound-only. The only permitted outbound dial is the warm-transfer to the
    salon's own verified fallback number.
  - Per-number rate limiting; alert on anomalous call volume.
  - Geo-restrict callable destinations for the transfer.

## Frontend — Settings → Voice

- Enable the add-on (Stripe checkout).
- Show the provisioned number.
- Pick a voice (per-salon; from ElevenLabs / Polly options). *(Phase 2 — MVP
  uses a default voice.)*
- Set + verify the fallback number; confirm business hours (reuses existing
  business-hours config).
- Live usage meter: minutes used / 500.
- Calls appear in the existing inbox with a 📞 (phone) channel badge; transcript
  viewable like a DM thread.

## Error handling & latency

- Claude error → spoken fallback line + offer to take a message or transfer;
  never dead air.
- WebSocket drop → rely on Twilio reconnect; call state keyed by `callSid`.
- Provisioning failure → surface in dashboard, do not silently leave
  `voiceEnabled` true without a number.
- Metering cap reached → graceful spoken message + notify salon.
- Latency: keep the voice system prompt tight and **stream** Claude tokens to
  ConversationRelay so speech starts before generation finishes.

## Testing

- **Unit:** handoff time-logic (in-hours vs after-hours vs no-answer), metering
  + cap enforcement (trial 40 min, plan 500 min), voice-prompt builder.
- **Integration:** `VoiceGateway` driven by mocked ConversationRelay frames
  (`setup` / `prompt` / `interrupt` / `dtmf`); assert correct `text` responses
  and tool invocation.
- **E2E:** simulated full call exercising the three outcomes — booked, message
  taken, transferred. Twilio fully mocked (no real calls in CI).
- All tests run `TZ=UTC` (repo convention) — important for the business-hours
  handoff logic.

## Phasing

- **MVP:** inbound answer + KB Q&A + booking + take-a-message + time-aware
  transfer + 1 auto-provisioned number + metering + trial cap + add-on gating +
  Settings → Voice (default voice).
- **Phase 2:** per-salon voice selection UI, call recordings + post-call
  summaries, additional numbers / locations.

## Open questions / risks

- Twilio number compliance: US local numbers may require a registered bundle /
  regulatory address depending on type — confirm during implementation.
- Overage billing mechanics in Stripe (metered usage vs. monthly true-up) — to
  be specified in the implementation plan.
- ElevenLabs voices may carry a small premium over the bundled ConversationRelay
  rate — verify exact pass-through cost before finalizing the $79 margin.
