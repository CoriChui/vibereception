# Handoff Redesign — Two-Tier Flag + Takeover

**Date:** 2026-05-26
**Status:** Draft → pending implementation plan
**Author:** Konstantin (founder) + AI pairing session
**Related:** [.planning/transcripts/2026-05-26-call-vibereception-requirements.md](../../../.planning/transcripts/2026-05-26-call-vibereception-requirements.md)

---

## Problem

The current `ConversationStatus.HANDOFF` is a single binary state that conflates two different needs:
- "AI couldn't fully answer one question" → currently freezes the entire conversation
- "Owner needs to take over this customer" → also freezes the entire conversation

The AI's prompt amplifies the issue: *"The threshold for handoff is LOW — when in doubt, hand off."* This pushes the AI to escalate even benign questions like *"how do you do men's haircuts?"*, after which the customer is met with total silence — including for trivially-bookable follow-ups like *"can you just book me for menc?"*.

Observed in production (2026-05-26): a salon test conversation had the AI hand off on a service-description question. The customer then sent two more messages that the AI could have easily handled, but received zero response. The bot also kept showing a typing indicator (no AI was running, but the indicator API call still fired) — making the experience worse.

### Failure modes the current design produces

1. **False positive escalation** — AI hands off on benign questions because the prompt biases toward escalation.
2. **Silent black hole** — once `status = HANDOFF`, every subsequent customer message is ignored by AI.
3. **No partial answers** — AI either answers in full or hands off; can't say *"I know A and B; for C someone will follow up"*.
4. **No recovery** — there's no automatic path back from HANDOFF; the conversation stays stuck until manual intervention.
5. **Wasteful UX signals** — the typing indicator fires even though no AI processing will happen.
6. **No re-engagement** — if the owner doesn't reply within an hour, the customer is stranded.

## Goals

- AI should give partial answers + flag the unknown parts, not go silent.
- Real escalation (complaints, refunds, manager requests) should fully hand the wheel to the owner.
- Customers should never feel ignored — read receipts and (where appropriate) typing indicators must reflect reality.
- The owner should see a focused "needs review" inbox of flagged messages, not a binary "handoff" list.
- If the owner is unresponsive after a configurable window, the AI should automatically re-engage so the customer isn't stranded.

## Non-goals

- Replacing the AI's prompt entirely — only the handoff section needs tuning.
- Building a generic "case management" system — flags are message-level, lightweight, and self-contained.
- Multi-agent routing or queue assignment — single-owner-per-salon assumption holds.
- Changing the booking tools' behavior — they remain unchanged.

---

## Architecture

### Two distinct concepts

| Concept | Scope | AI behavior | Owner involvement |
|---|---|---|---|
| **Per-message flag** | One specific question | AI keeps responding to everything else, including new questions and bookings | Owner sees the flag in a "Needs Review" inbox; can resolve any time |
| **Human takeover** | Entire conversation | AI sends `mark_seen` only; no text replies | Owner replies directly; can hand back to AI |

These map cleanly to two distinct fields already-or-newly in the data model.

### Data model

```diff
model Conversation {
  // ... existing fields ...
- status            ConversationStatus  @default(ACTIVE)
+ status            ConversationStatus  @default(ACTIVE)  // ACTIVE | CLOSED only after migration
  assignedTo        ConversationAssignedTo @default(AI)
+ humanTakeoverAt   DateTime?  // when assignedTo flipped to HUMAN (used by auto-reengage)
}

model Message {
  // ... existing fields ...
+ needsReview         Boolean   @default(false)
+ reviewReason        String?
+ reviewResolvedAt    DateTime?
+ reviewResolvedById  String?  @db.Uuid  // user id of the resolver (owner)
}

model Salon {
  // ... existing fields ...
+ aiReengageMinutes   Int       @default(60)  // 0 disables auto re-engage
}

enum ConversationStatus {
  ACTIVE
- HANDOFF   // removed in a later migration after old code is gone
  CLOSED
}
```

**Migration**: existing `status = HANDOFF` rows are converted to `assignedTo = HUMAN, status = ACTIVE` with `humanTakeoverAt = updatedAt` (best-effort). Stale (>7 days inactive) HANDOFF conversations are set to `CLOSED`.

### AI tool changes

Replace the single `request_handoff` tool with two new tools.

#### `flag_for_review`
```ts
{
  name: 'flag_for_review',
  description:
    "Flag the customer's most recent message as needing human review. Use when you can't fully answer their question but can answer other parts. AI will keep handling subsequent messages normally. The `customer_reply` is your reply sent immediately — give a partial answer covering what you DO know.",
  input_schema: {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        description: 'Internal reason for the flag (not shown to customer).',
      },
      customer_reply: {
        type: 'string',
        description:
          "Your immediate reply to the customer. Acknowledge what you can answer; for what you can't, say a team member will follow up.",
      },
    },
    required: ['reason', 'customer_reply'],
  },
}
```

#### `escalate_to_human`
```ts
{
  name: 'escalate_to_human',
  description:
    "Hand the conversation over to a human staff member. AI will go silent (except read receipts) until the owner explicitly hands back. Use ONLY for: complaints, dissatisfaction, refund/discount requests, manager requests, health/allergy concerns, or explicit asks for a real person.",
  input_schema: {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        description: 'Internal reason for the escalation.',
      },
      customer_reply: {
        type: 'string',
        description:
          'Your final reply to the customer explaining a team member will follow up.',
      },
    },
    required: ['reason', 'customer_reply'],
  },
}
```

### Prompt updates (handoff section)

Replace the existing *"Human handoff guidelines"* section in `anthropic.service.ts:465-477` with:

```
Reply guidelines:
- ALWAYS attempt to give a useful reply. If you can answer part of the question, give that partial answer.
- For the parts you CANNOT confidently answer, call flag_for_review. The flag is internal; the customer sees your customer_reply.
- Do NOT go silent. Even if the entire question is outside your scope, give an acknowledgement reply ("good question — our team will follow up on that specifically") via flag_for_review.

Escalation guidelines:
- Reserve escalate_to_human for genuine human-required scenarios:
  * Customer complaints, dissatisfaction, negative experience reports
  * Refund, discount, promo code, or price negotiation requests
  * Explicit requests for a manager, owner, or "real person"
  * Health, allergy, medical concerns
  * Group bookings, weddings, custom packages requiring quote
  * Customer references long-term personal history you do not have context for
- When you escalate, you are giving up the wheel. The AI will go silent until the owner hands back. So only escalate when continued AI handling would be wrong, not just incomplete.
- Service-description questions, recommendation questions, simple availability questions → answer what you can and use flag_for_review for the gaps. Do NOT escalate.
```

### State machine

```
                  ┌──────────────────────────────────────┐
                  │      Conversation: assignedTo        │
                  └──────────────────────────────────────┘

         flag_for_review tool                escalate_to_human tool
                  │                                   │
                  ▼                                   ▼
  ┌─────────────────────────┐         ┌──────────────────────────┐
  │   AI (default)          │ ◀──────▶│   HUMAN                  │
  │                         │  manual │                          │
  │ - AI replies to all     │  toggle │ - AI sends mark_seen     │
  │ - Per-message flags OK  │         │ - No text replies        │
  │ - Owner sees flag inbox │         │ - Owner replies directly │
  └─────────────────────────┘         └──────────────────────────┘
                                                  │
                                                  ▼ after aiReengageMinutes
                                          (if no owner reply)
                                                  │
                                                  ▼
                                          back to AI (auto)
```

### Webhook handler changes

In `instagram.controller.ts` `receiveWebhook`:

1. **Always** call `sendSenderAction(salonId, senderId, 'mark_seen')` — read receipts are universal.
2. Look up conversation state cheaply:
   - If `assignedTo === HUMAN` (or no conversation yet) → skip `typing_on`, save inbound message, do not call AI. (Salon owner sees the new message via the dashboard.)
   - Otherwise → fire `typing_on`, call AI normally.
3. For the human takeover state, also check `humanTakeoverAt` vs `aiReengageMinutes`: if expired and there's been no owner outbound message in that window, flip `assignedTo` back to AI and process this message normally.

### Conversation service changes

#### Removing the HANDOFF short-circuit

Replace `conversation.service.ts:246-258` (the `if (conversation.status === HANDOFF)` block) with `if (conversation.assignedTo === HUMAN)` — and the new behavior is to:
- Save the inbound message as `USER` (current)
- Notify the owner (existing email/webhook path, if any)
- **Return `{ handedOff: true, assistantContent: null }`** so the controller skips outbound

This is the **same outward behavior** as the current HANDOFF short-circuit, just gated on `assignedTo` instead of `status`.

#### Tool handlers

| Tool | Effect |
|---|---|
| `flag_for_review(reason, customer_reply)` | Set `needsReview=true, reviewReason=reason` on the most recent USER message in this conversation. Save `customer_reply` as the AI's reply. Conversation stays in AI mode. |
| `escalate_to_human(reason, customer_reply)` | Set `assignedTo=HUMAN, humanTakeoverAt=now`. Save `customer_reply` as the AI's final reply. Notify owner (email + dashboard). |

#### Auto-resolve on owner reply

When the owner sends a message via the dashboard (`POST /conversations/:id/messages` or similar staff reply endpoint):
- After saving the message, run an update:
  ```sql
  UPDATE messages
  SET needs_review = false,
      review_resolved_at = NOW(),
      review_resolved_by_id = <owner_user_id>
  WHERE conversation_id = <id> AND needs_review = true;
  ```
- Idempotent — if there were no flags, the update is a no-op.

#### Auto re-engage

A background task (existing job runner or a Nest cron) every 5 minutes:
```sql
SELECT c.id, c.salon_id
FROM conversations c
JOIN salons s ON s.id = c.salon_id
WHERE c.assigned_to = 'HUMAN'
  AND c.human_takeover_at < NOW() - (s.ai_reengage_minutes * INTERVAL '1 minute')
  AND s.ai_reengage_minutes > 0;
```
For each row:
- Set `assignedTo = AI`, clear `humanTakeoverAt`
- Inject a synthetic system message into the AI context next time the customer writes: *"Note: this conversation was handed off to a human X hours ago but no reply was sent. Continue helping the customer with what you can; if the original escalation reason is still relevant, flag again."*

This avoids hitting Claude when there's no inbound message — we re-engage lazily on the next inbound DM. The auto re-engage transition itself is just a DB update.

### Dashboard / frontend changes

1. **Conversation thread view** (`apps/web/src/pages/dashboard/conversation-detail.tsx`)
   - Add red dot + tooltip to each message with `needsReview = true`, showing `reviewReason`
   - Tooltip is on hover (desktop) / tap (mobile)
   - "Take over" button at the top → switches `assignedTo` to HUMAN
   - "Hand back to AI" button when in HUMAN mode

2. **Home page "Needs You" section** (`apps/web/src/pages/dashboard/home.tsx`)
   - Rename to "Needs Review"
   - List the 3 most-recent messages with `needsReview = true` (newest first)
   - Each row: customer name, brief AI reason, "Open conversation →" link

3. **Settings** (`apps/web/src/pages/dashboard/settings.tsx`)
   - New field: "AI re-engage timeout" — minutes (default 60, 0 = disabled)
   - Helper text: *"If you don't reply to a customer within this time after taking over, the AI will re-engage automatically."*

### Backend API additions

| Endpoint | Purpose |
|---|---|
| `POST /api/conversations/:id/take-over` | Sets `assignedTo = HUMAN, humanTakeoverAt = now` |
| `POST /api/conversations/:id/hand-back-to-ai` | Sets `assignedTo = AI, humanTakeoverAt = null` |
| `POST /api/messages/:id/resolve-review` | Sets `needsReview = false` on a specific message (manual override) |
| `GET /api/salon/insights/needs-review` | Returns the list of recent flagged messages (powers Home page section) |

### Error handling

- **Idempotency**: all state transitions are idempotent. Calling "take over" twice is fine.
- **Race condition**: if two webhook events arrive at once for a conversation that's about to flip to HUMAN, both can save their inbound messages; only one tool call will succeed in flipping state, the other becomes a no-op.
- **Owner replies during AI generation**: rare race. If owner replies while the AI is mid-generation, the AI's response still sends (we don't preemptively cancel). On the NEXT inbound message, the new `assignedTo = HUMAN` state will be honored.
- **Auto re-engage during owner activity**: safeguard the cron with `WHERE updated_at < NOW() - 5 minutes` so we don't re-engage if the owner just took an action.

### Testing strategy

- **Unit tests** for the service layer:
  - Tool handler for `flag_for_review` sets needsReview correctly
  - Tool handler for `escalate_to_human` flips assignedTo + records humanTakeoverAt
  - Auto-resolve clears all flags when owner replies
  - Webhook handler skips typing_on when assignedTo = HUMAN
  - Auto re-engage transitions HUMAN → AI after timeout
- **Integration tests**: end-to-end conversation flow with a simulated AI that triggers each tool
- **Manual browser verification**: drive a full conversation through the dashboard, confirm flags + takeover UI behaves correctly
- **Migration smoke test**: against a copy of prod data, verify all HANDOFF conversations migrate cleanly

---

## Rollout plan

This is a meaningful architectural change. Suggested phasing:

1. **Schema migration** (additive only — no drop yet)
2. **Service layer + tool handlers** with TDD; HANDOFF status still functional alongside new fields
3. **Prompt update** + new tools registered (without removing old ones initially, so any in-flight AI calls don't break)
4. **Webhook + ConversationService routing** based on `assignedTo` instead of `status`
5. **Backend endpoints** for take-over / hand-back / resolve-review
6. **Frontend** — flags in conversation thread, take-over button, settings field, Home "Needs Review" rename
7. **Auto re-engage cron**
8. **Data migration** of existing HANDOFF rows
9. **Remove `request_handoff` tool** + remove `HANDOFF` enum value (cleanup migration)
10. **Browser end-to-end verification + production deploy**

Each step ships independently with green tests + lint + typecheck.

## Open items / followups

- Should owners get an email notification when a flag is raised? (probably yes, but throttled — maybe digest every N minutes if multiple flags within window)
- Should the "Take over" button be one-click or require a confirmation? (proposed: one-click, since it's reversible)
- Long-term: extend `flag_for_review` to support multiple flags per message? (not needed for MVP)
