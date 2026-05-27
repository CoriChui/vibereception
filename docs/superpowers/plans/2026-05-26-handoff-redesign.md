# Handoff Redesign — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the binary `ConversationStatus.HANDOFF` with a two-tier model — per-message `needsReview` flags (AI keeps working) plus conversation-level `assignedTo=HUMAN` takeover (AI silent, auto re-engages after a configurable timeout).

**Architecture:** Additive schema changes first (new columns coexist with old enum), then service-layer routing, then prompt + AI tools, then frontend, then auto-reengage cron, then data migration, then enum cleanup. Each task is independently shippable with tests green.

**Tech Stack:** NestJS 11 + Prisma 6 + PostgreSQL 16 (backend), Vite + React 19 + TanStack Query (frontend), Anthropic Claude (AI), Jest (backend tests), Vitest (frontend tests).

**Source spec:** `docs/superpowers/specs/2026-05-26-handoff-redesign-design.md`

---

## File map (decomposition decisions)

| Path | Change | Responsibility |
|---|---|---|
| `services/api/prisma/schema.prisma` | Modify | Add `needsReview`, `reviewReason`, `reviewResolvedAt`, `reviewResolvedById` on `Message`; `humanTakeoverAt` on `Conversation`; `aiReengageMinutes` on `Salon` |
| `services/api/prisma/migrations/<ts>_handoff_redesign_schema/migration.sql` | Create | Generated migration adding the columns above |
| `services/api/src/modules/conversation/anthropic.service.ts` | Modify | Replace `HANDOFF_TOOLS` array with `flag_for_review` + `escalate_to_human`. Rewrite prompt's "Human handoff guidelines" section. |
| `services/api/src/modules/conversation/conversation.service.ts` | Modify | Switch routing gate from `status === HANDOFF` to `assignedTo === HUMAN`. Add tool handlers for `flag_for_review` and `escalate_to_human`. Auto-resolve flags on owner reply. |
| `services/api/src/modules/conversation/conversation.controller.ts` | Modify | Rename `triggerHandoff` → `takeOver`, `resolveHandoff` → `handBackToAi`. New `POST :id/messages/:messageId/resolve-review`. |
| `services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts` | Create | TDD unit tests for the new tool handlers, auto-resolve, state transitions |
| `services/api/src/modules/instagram/instagram.controller.ts` | Modify | Webhook handler: skip `typing_on` when `assignedTo=HUMAN`; auto re-engage on inbound message if timeout exceeded |
| `services/api/src/modules/insights/insights.service.ts` | Modify | `getHomeSummary.needsYou` returns flagged messages instead of HANDOFF conversations |
| `services/api/src/modules/conversation/auto-reengage.service.ts` | Create | Cron-based auto re-engage scanner (Nest schedule, every 5 min) |
| `services/api/src/modules/conversation/conversation.module.ts` | Modify | Register `AutoReengageService`, ensure ScheduleModule.forRoot() is wired |
| `services/api/src/app.module.ts` | Modify | Add `ScheduleModule.forRoot()` if not present |
| `apps/web/src/lib/api-client.ts` | Modify | Add `conversationApi.takeOver`, `handBackToAi`, `resolveReview`. Update `Message` type with new flag fields. |
| `apps/web/src/pages/dashboard/conversation-detail.tsx` | Modify | Render red dot + tooltip on flagged messages. "Take over" and "Hand back to AI" buttons. |
| `apps/web/src/pages/dashboard/home.tsx` | Modify | Rename "Needs you" section heading to "Needs review"; show flagged messages with reasons |
| `apps/web/src/pages/dashboard/settings.tsx` | Modify | Add "AI re-engage timeout (minutes)" input field |
| `apps/web/src/components/dashboard/message-bubble.tsx` | Modify | Render the flag indicator (red dot + tooltip) when `message.needsReview === true` |
| `services/api/prisma/migrations/<ts>_handoff_redesign_data/migration.sql` | Create | Data migration: existing `status=HANDOFF` rows → `assignedTo=HUMAN`, `humanTakeoverAt=updatedAt`, `status=ACTIVE`. Stale rows (>7d inactive) → `status=CLOSED`. |
| `services/api/prisma/migrations/<ts>_handoff_redesign_cleanup/migration.sql` | Create | Final cleanup: drop `HANDOFF` enum value from `ConversationStatus`. Done LAST after all code paths removed. |

---

## Phase 1 — Schema additions (additive, no enum change yet)

### Task 1: Add flag + takeover columns to schema

**Files:**
- Modify: `services/api/prisma/schema.prisma`
- Create: `services/api/prisma/migrations/<timestamp>_handoff_redesign_schema/migration.sql` (generated)

- [ ] **Step 1: Add new columns to `Message`, `Conversation`, `Salon`**

In `services/api/prisma/schema.prisma`, modify the `Message` model:

```prisma
model Message {
  id                  String      @id @default(uuid()) @map("id")
  conversationId      String      @map("conversation_id")
  content             String      @map("content")
  role                MessageRole @map("role")
  externalMessageId   String?     @unique @map("external_message_id")
  metadata            Json?       @map("metadata")
  createdAt           DateTime    @default(now()) @map("created_at") @db.Timestamptz

  // NEW: per-message review flag (replaces conversation-level HANDOFF for soft escalation)
  needsReview         Boolean     @default(false) @map("needs_review")
  reviewReason        String?     @map("review_reason")
  reviewResolvedAt    DateTime?   @map("review_resolved_at") @db.Timestamptz
  reviewResolvedById  String?     @map("review_resolved_by_id") @db.Uuid

  conversation        Conversation @relation(fields: [conversationId], references: [id], onDelete: Cascade)
  reviewResolvedBy    User?        @relation("MessageReviewResolver", fields: [reviewResolvedById], references: [id], onDelete: SetNull)

  @@index([conversationId, createdAt])
  @@index([needsReview, reviewResolvedAt], map: "messages_open_flags_idx")
  @@map("messages")
}
```

Modify the `Conversation` model to add `humanTakeoverAt`:

```prisma
model Conversation {
  // ... existing fields unchanged ...
  humanTakeoverAt     DateTime?   @map("human_takeover_at") @db.Timestamptz
}
```

Modify the `Salon` model to add `aiReengageMinutes`:

```prisma
model Salon {
  // ... existing fields unchanged ...
  aiReengageMinutes   Int         @default(60) @map("ai_reengage_minutes")
}
```

Modify the `User` model to add the back-relation:

```prisma
model User {
  // ... existing fields unchanged ...
  resolvedReviews     Message[]   @relation("MessageReviewResolver")
}
```

- [ ] **Step 2: Generate migration**

Run: `cd services/api && pnpm prisma migrate dev --name handoff_redesign_schema --create-only`

Expected: a new directory `services/api/prisma/migrations/<timestamp>_handoff_redesign_schema/` containing `migration.sql` with `ALTER TABLE` statements adding the columns. No data migration yet.

- [ ] **Step 3: Inspect the generated SQL**

Read: `services/api/prisma/migrations/<timestamp>_handoff_redesign_schema/migration.sql`

Confirm:
- `ALTER TABLE messages ADD COLUMN needs_review BOOLEAN NOT NULL DEFAULT false;`
- `ALTER TABLE messages ADD COLUMN review_reason TEXT;`
- `ALTER TABLE messages ADD COLUMN review_resolved_at TIMESTAMPTZ;`
- `ALTER TABLE messages ADD COLUMN review_resolved_by_id UUID REFERENCES users(id) ON DELETE SET NULL;`
- `CREATE INDEX messages_open_flags_idx ON messages (needs_review, review_resolved_at);`
- `ALTER TABLE conversations ADD COLUMN human_takeover_at TIMESTAMPTZ;`
- `ALTER TABLE salons ADD COLUMN ai_reengage_minutes INTEGER NOT NULL DEFAULT 60;`

- [ ] **Step 4: Apply the migration**

Run: `cd services/api && pnpm prisma migrate dev`

Expected output: `Already in sync, no schema change` becomes `Applying migration <timestamp>_handoff_redesign_schema...`. Database now has the new columns.

- [ ] **Step 5: Regenerate Prisma client + typecheck**

Run: `cd services/api && pnpm prisma generate && pnpm check-types`

Expected: no errors. New types available: `Message.needsReview`, `Conversation.humanTakeoverAt`, `Salon.aiReengageMinutes`.

- [ ] **Step 6: Commit**

```bash
git add services/api/prisma/schema.prisma services/api/prisma/migrations/
git commit -m "feat(handoff): add per-message review flag + human takeover columns"
```

---

## Phase 2 — New AI tools + tool handlers (TDD)

### Task 2: Define `flag_for_review` + `escalate_to_human` tools alongside the old one

**Files:**
- Modify: `services/api/src/modules/conversation/anthropic.service.ts:215-236`

- [ ] **Step 1: Add the two new tools to HANDOFF_TOOLS (keep old tool for now)**

In `services/api/src/modules/conversation/anthropic.service.ts`, replace the `HANDOFF_TOOLS` export:

```ts
export const HANDOFF_TOOLS: Anthropic.Tool[] = [
  {
    name: 'flag_for_review',
    description:
      "Flag the customer's most recent message as needing human review. Use when you can't fully answer their question. AI keeps handling subsequent messages normally. The customer_reply is your immediate reply — give a partial answer covering what you DO know.",
    input_schema: {
      type: 'object' as const,
      properties: {
        reason: {
          type: 'string',
          description: 'Internal reason for the flag (not shown to customer).',
        },
        customer_reply: {
          type: 'string',
          description:
            "Your reply to the customer. Acknowledge what you can answer; for what you can't, say a team member will follow up.",
        },
      },
      required: ['reason', 'customer_reply'],
    },
  },
  {
    name: 'escalate_to_human',
    description:
      'Hand the conversation over to a human staff member. AI will go silent (except read receipts) until the owner hands back. Use ONLY for: complaints, dissatisfaction, refund/discount requests, manager requests, health/allergy concerns, or explicit asks for a real person.',
    input_schema: {
      type: 'object' as const,
      properties: {
        reason: {
          type: 'string',
          description: 'Internal reason for the escalation.',
        },
        customer_reply: {
          type: 'string',
          description: 'Your final reply to the customer before going silent.',
        },
      },
      required: ['reason', 'customer_reply'],
    },
  },
  // OLD — kept temporarily during rollout, removed in Phase 9
  {
    name: 'request_handoff',
    description: 'DEPRECATED — use escalate_to_human instead. Falls back to escalate_to_human behavior.',
    input_schema: {
      type: 'object' as const,
      properties: {
        reason: { type: 'string' },
        message: { type: 'string' },
      },
      required: ['reason', 'message'],
    },
  },
];
```

- [ ] **Step 2: Typecheck**

Run: `cd services/api && pnpm check-types`

Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add services/api/src/modules/conversation/anthropic.service.ts
git commit -m "feat(handoff): register flag_for_review + escalate_to_human AI tools"
```

### Task 3: TDD — tool handler for `flag_for_review`

**Files:**
- Create: `services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts`

- [ ] **Step 1: Write the failing test**

Create `services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts`:

```ts
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-member-access */

import { ConversationService } from '../conversation.service';
import { PrismaService } from '../../../prisma/prisma.service';

describe('ConversationService — handoff tool handlers', () => {
  it('flag_for_review marks the most recent USER message as needsReview', async () => {
    const userMessageId = 'msg-user-1';
    const updateCalls: any[] = [];
    const prisma = {
      message: {
        update: jest.fn().mockImplementation((args: any) => {
          updateCalls.push(args);
          return Promise.resolve({ id: args.where.id });
        }),
      },
    };
    const service = new ConversationService(prisma as unknown as PrismaService, {} as any, {} as any, {} as any, {} as any);

    await service.handleFlagForReview(userMessageId, 'cannot answer technique question');

    expect(updateCalls[0]).toEqual({
      where: { id: userMessageId },
      data: {
        needsReview: true,
        reviewReason: 'cannot answer technique question',
      },
    });
  });
});
```

(The exact `ConversationService` constructor signature is in `conversation.service.ts` — pass `{} as any` for unused deps.)

- [ ] **Step 2: Run test to verify it fails**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/handoff-redesign.spec.ts`

Expected: FAIL with `service.handleFlagForReview is not a function`.

- [ ] **Step 3: Implement the handler**

In `services/api/src/modules/conversation/conversation.service.ts`, add a new public method (placement: after the existing class methods, before the closing `}`):

```ts
async handleFlagForReview(messageId: string, reason: string): Promise<void> {
  await this.prisma.message.update({
    where: { id: messageId },
    data: {
      needsReview: true,
      reviewReason: reason,
    },
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/handoff-redesign.spec.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts services/api/src/modules/conversation/conversation.service.ts
git commit -m "feat(handoff): handleFlagForReview sets needsReview on a message"
```

### Task 4: TDD — tool handler for `escalate_to_human`

**Files:**
- Modify: `services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts`
- Modify: `services/api/src/modules/conversation/conversation.service.ts`

- [ ] **Step 1: Add failing test for escalate_to_human**

Append to `services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts`:

```ts
describe('ConversationService.handleEscalateToHuman', () => {
  it('sets assignedTo=HUMAN and stamps humanTakeoverAt', async () => {
    const conversationId = 'conv-1';
    const updateCalls: any[] = [];
    const prisma = {
      conversation: {
        update: jest.fn().mockImplementation((args: any) => {
          updateCalls.push(args);
          return Promise.resolve({ id: args.where.id });
        }),
      },
    };
    const service = new ConversationService(prisma as unknown as PrismaService, {} as any, {} as any, {} as any, {} as any);

    await service.handleEscalateToHuman(conversationId, 'customer complaint about late service');

    expect(updateCalls[0].where).toEqual({ id: conversationId });
    expect(updateCalls[0].data.assignedTo).toBe('HUMAN');
    expect(updateCalls[0].data.humanTakeoverAt).toBeInstanceOf(Date);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/handoff-redesign.spec.ts`

Expected: FAIL with `service.handleEscalateToHuman is not a function`.

- [ ] **Step 3: Implement**

In `services/api/src/modules/conversation/conversation.service.ts`, add:

```ts
async handleEscalateToHuman(conversationId: string, reason: string): Promise<void> {
  await this.prisma.conversation.update({
    where: { id: conversationId },
    data: {
      assignedTo: 'HUMAN',
      humanTakeoverAt: new Date(),
    },
  });
  this.logger.log(`Conversation ${conversationId} escalated to HUMAN: ${reason}`);
}
```

- [ ] **Step 4: Verify GREEN**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/handoff-redesign.spec.ts`

Expected: 2/2 tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts services/api/src/modules/conversation/conversation.service.ts
git commit -m "feat(handoff): handleEscalateToHuman flips conversation to HUMAN"
```

### Task 5: Wire the new tool calls into `processInboundMessage`

**Files:**
- Modify: `services/api/src/modules/conversation/conversation.service.ts` (in the tool dispatch loop around line 390-450)

- [ ] **Step 1: Add failing test for end-to-end flag_for_review through processInboundMessage**

Append to the existing handoff-redesign.spec.ts:

```ts
describe('processInboundMessage — tool dispatch', () => {
  it('routes flag_for_review tool to handleFlagForReview and saves customer_reply as ASSISTANT message', async () => {
    // This test would normally use the existing conversation-tools.spec.ts setup
    // (deep prisma mock + mocked AnthropicService.generateResponse that fires onToolCall).
    // For brevity, mark as a placeholder — the real integration is verified in conversation-tools.spec.ts
    // which gets updated below.
    expect(true).toBe(true);
  });
});
```

Skip this stub — the real integration test goes in the existing `conversation-tools.spec.ts`. Add this test to `services/api/src/modules/conversation/__tests__/conversation-tools.spec.ts` near the existing `request_handoff` test (search for `'request_handoff'` in that file):

```ts
test('flag_for_review tool sets needsReview on the user message and saves customer_reply', async () => {
  // Stub AnthropicService.generateResponse to immediately fire onToolCall('flag_for_review', ...)
  // and then a final text response.
  // Pattern: copy the existing 'request_handoff' test below and swap the tool name + assertion.
  // Key assertions:
  //   1. prisma.message.update called with needsReview=true, reviewReason='...'
  //   2. The returned result has handedOff=false (NOT a full handoff)
  //   3. assistantContent is the customer_reply text
});
```

Replace the comment block with an actual test mirroring the existing `request_handoff` test in that file (locate it, copy structure, change tool name to `flag_for_review`).

- [ ] **Step 2: Run to verify it fails**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/conversation-tools.spec.ts -t flag_for_review`

Expected: FAIL because no tool handler exists for `flag_for_review` in the dispatch.

- [ ] **Step 3: Add the tool handler dispatch case**

In `services/api/src/modules/conversation/conversation.service.ts`, locate the tool dispatch switch/if-chain inside `processInboundMessage` (around line 390-440, search for `'request_handoff'`). Add cases:

```ts
// Inside the onToolCall handler:
if (toolName === 'flag_for_review') {
  const reason = (input.reason as string | undefined) ?? 'AI flagged for review';
  const customerReply = (input.customer_reply as string | undefined) ?? '';
  await this.handleFlagForReview(userMessage.id, reason);
  // Save customer_reply as the AI's response; do NOT set handoffTriggered
  // (the conversation stays in AI mode).
  return { customer_reply: customerReply };
}

if (toolName === 'escalate_to_human') {
  const reason = (input.reason as string | undefined) ?? 'AI escalated to human';
  const customerReply = (input.customer_reply as string | undefined) ?? HANDOFF_HOLDING_MESSAGE;
  await this.handleEscalateToHuman(conversation.id, reason);
  handoffTriggered = true;
  handoffMessage = customerReply;
  return { customer_reply: customerReply };
}

// LEGACY — request_handoff falls back to escalate behavior
if (toolName === 'request_handoff') {
  // ... existing logic stays for now, will be removed in Phase 9
}
```

- [ ] **Step 4: Verify GREEN**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/conversation-tools.spec.ts`

Expected: all existing + new tool tests pass.

- [ ] **Step 5: Commit**

```bash
git add services/api/src/modules/conversation/conversation.service.ts services/api/src/modules/conversation/__tests__/conversation-tools.spec.ts
git commit -m "feat(handoff): wire flag_for_review + escalate_to_human into tool dispatch"
```

---

## Phase 3 — Switch routing gate from `status` to `assignedTo`

### Task 6: Replace HANDOFF status check with assignedTo check in `processInboundMessage`

**Files:**
- Modify: `services/api/src/modules/conversation/conversation.service.ts:246-258`
- Modify: `services/api/src/modules/conversation/conversation.service.ts:795-808` (the streaming variant)

- [ ] **Step 1: Add failing test for the new routing gate**

Add to `services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts`:

```ts
describe('processInboundMessage routing', () => {
  it('short-circuits when conversation.assignedTo === HUMAN (regardless of status)', async () => {
    // This is an integration-style test. The existing conversation-tools.spec.ts has
    // the deep prisma mock setup — add a similar test there with a conversation that
    // has assignedTo=HUMAN and status=ACTIVE (the new model). Assert:
    //   1. AnthropicService.generateResponse is NOT called
    //   2. The returned result has handedOff=true, assistantContent=null
    //   3. The inbound USER message is still saved (so it appears in the dashboard)
    expect(true).toBe(true); // placeholder — wire up the real test below
  });
});
```

Add the real test in `conversation-tools.spec.ts`: find the existing test that sets `conversation.status = 'HANDOFF'` and creates a new test that sets `conversation.assignedTo = 'HUMAN'` (with `status = 'ACTIVE'`) — same assertions.

- [ ] **Step 2: Run to verify it fails**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/conversation-tools.spec.ts -t assignedTo`

Expected: FAIL — current code only checks `status === HANDOFF`.

- [ ] **Step 3: Update the routing gate in both `processInboundMessage` and `processInboundMessageStream`**

In `services/api/src/modules/conversation/conversation.service.ts`, replace **both** occurrences (around lines 246 and 795) of:

```ts
if (conversation.status === ConversationStatus.HANDOFF) {
```

with:

```ts
if (conversation.assignedTo === 'HUMAN') {
```

Keep the rest of the block (the log line, the early return) identical. The log line should be updated to:

```ts
this.logger.log(
  `Conversation ${conversation.id} assignedTo=HUMAN — message queued for owner, skipping AI`,
);
```

- [ ] **Step 4: Verify GREEN — all conversation tests pass**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation`

Expected: all tests pass (including the original `status=HANDOFF` test, because we never migrate that test's seed conversation — the new code still treats `assignedTo === HUMAN` as the gate, but if a test seeds `status=HANDOFF` without setting `assignedTo`, the conversation defaults to `assignedTo=AI` and now flows to the AI normally. Update the existing test in conversation-tools.spec.ts to use `assignedTo: 'HUMAN'` instead of `status: 'HANDOFF'`.)

- [ ] **Step 5: Commit**

```bash
git add services/api/src/modules/conversation/conversation.service.ts services/api/src/modules/conversation/__tests__/
git commit -m "feat(handoff): gate AI short-circuit on assignedTo=HUMAN, not status=HANDOFF"
```

---

## Phase 4 — Auto-resolve flags on owner reply

### Task 7: TDD — when owner sends a manual reply, resolve all open flags in the conversation

**Files:**
- Modify: `services/api/src/modules/conversation/conversation.service.ts` — `sendManualReply` method
- Modify: `services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts`

- [ ] **Step 1: Find the existing `sendManualReply` method**

Run: `cd services/api && grep -n "sendManualReply" src/modules/conversation/conversation.service.ts`

Note the line number. Read that method (typically ~50 lines).

- [ ] **Step 2: Add failing test**

Append to `services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts`:

```ts
describe('sendManualReply', () => {
  it('auto-resolves all open flags on the conversation', async () => {
    const conversationId = 'conv-1';
    const ownerId = 'user-owner-1';
    const updateManyCalls: any[] = [];

    const prisma = {
      conversation: {
        findUnique: jest.fn().mockResolvedValue({
          id: conversationId,
          salonId: 'salon-1',
          assignedTo: 'HUMAN',
        }),
      },
      message: {
        create: jest.fn().mockResolvedValue({ id: 'staff-msg-1' }),
        updateMany: jest.fn().mockImplementation((args: any) => {
          updateManyCalls.push(args);
          return Promise.resolve({ count: 2 });
        }),
      },
      salon: {
        findUnique: jest.fn().mockResolvedValue({ userId: ownerId }),
      },
    };
    const service = new ConversationService(prisma as unknown as PrismaService, {} as any, {} as any, {} as any, {} as any);

    // Pass through the existing call signature (look at the controller to see what gets passed).
    await service.sendManualReply(conversationId, 'salon-1', 'Hi! Sorry for the delay.');

    expect(updateManyCalls[0]).toEqual({
      where: { conversationId, needsReview: true, reviewResolvedAt: null },
      data: expect.objectContaining({
        needsReview: false,
        reviewResolvedAt: expect.any(Date),
      }),
    });
  });
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/handoff-redesign.spec.ts -t auto-resolves`

Expected: FAIL — `updateMany` is never called.

- [ ] **Step 4: Implement the auto-resolve**

In `services/api/src/modules/conversation/conversation.service.ts`, in `sendManualReply`, after the staff-message is created, add:

```ts
// Auto-resolve any open flags on this conversation — the owner just replied,
// so we treat that as acknowledgement that all flagged items are handled.
await this.prisma.message.updateMany({
  where: { conversationId, needsReview: true, reviewResolvedAt: null },
  data: {
    needsReview: false,
    reviewResolvedAt: new Date(),
  },
});
```

Note: we don't have `reviewResolvedById` here because the controller doesn't pass the user id down. If you want to record it, change `sendManualReply`'s signature to accept `resolverId: string` and update both the controller call site and the data object. For MVP, leaving it null is acceptable.

- [ ] **Step 5: Verify GREEN**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation`

Expected: all tests pass.

- [ ] **Step 6: Commit**

```bash
git add services/api/src/modules/conversation/conversation.service.ts services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts
git commit -m "feat(handoff): auto-resolve open flags when owner sends manual reply"
```

---

## Phase 5 — Webhook handler: skip typing_on when HUMAN

### Task 8: TDD — typing_on suppressed for HUMAN conversations; mark_seen still fires

**Files:**
- Modify: `services/api/src/modules/instagram/instagram.controller.ts`
- Modify: `services/api/src/modules/instagram/__tests__/instagram-webhook-typing.spec.ts`

- [ ] **Step 1: Add lookup helper to ConversationService**

Failing test first in `services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts`:

```ts
describe('findAssignedTo', () => {
  it('returns the assignedTo state for an existing conversation', async () => {
    const prisma = {
      conversation: {
        findFirst: jest.fn().mockResolvedValue({ assignedTo: 'HUMAN' }),
      },
    };
    const service = new ConversationService(prisma as unknown as PrismaService, {} as any, {} as any, {} as any, {} as any);

    const result = await service.findAssignedTo('salon-1', 'ig-user-123', 'INSTAGRAM');

    expect(result).toBe('HUMAN');
  });

  it('returns null when no conversation exists', async () => {
    const prisma = {
      conversation: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const service = new ConversationService(prisma as unknown as PrismaService, {} as any, {} as any, {} as any, {} as any);

    const result = await service.findAssignedTo('salon-1', 'ig-user-123', 'INSTAGRAM');

    expect(result).toBe(null);
  });
});
```

- [ ] **Step 2: Run to verify FAIL**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/handoff-redesign.spec.ts -t findAssignedTo`

Expected: FAIL with `service.findAssignedTo is not a function`.

- [ ] **Step 3: Implement**

In `services/api/src/modules/conversation/conversation.service.ts`, add:

```ts
async findAssignedTo(
  salonId: string,
  externalUserId: string,
  channel: ConversationChannel,
): Promise<'AI' | 'HUMAN' | null> {
  const conversation = await this.prisma.conversation.findFirst({
    where: {
      salonId,
      externalUserId,
      channel,
      isSandbox: false,
      status: { in: ['ACTIVE', 'HANDOFF'] }, // status filter kept until enum cleanup
    },
    select: { assignedTo: true },
  });
  return conversation?.assignedTo ?? null;
}
```

- [ ] **Step 4: Verify GREEN**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/handoff-redesign.spec.ts -t findAssignedTo`

Expected: 2/2 pass.

- [ ] **Step 5: Add failing test for webhook handler**

Modify `services/api/src/modules/instagram/__tests__/instagram-webhook-typing.spec.ts`. Add a new test (mirroring the existing "still sends mark_seen but skips typing_on when HANDOFF" test, but using the new state model — that test was for an interim signal; replace it):

```ts
it('still sends mark_seen but skips typing_on when conversation.assignedTo === HUMAN', async () => {
  conversationService.findAssignedTo = jest.fn().mockResolvedValue('HUMAN');

  callWebhook({ mid: 'mid-human', text: 'hi I need to reschedule' });
  await drainAsync();

  expect(instagramService.sendSenderAction).toHaveBeenCalledWith(
    SALON_ID,
    SENDER_ID,
    'mark_seen',
  );
  expect(instagramService.sendSenderAction).not.toHaveBeenCalledWith(
    SALON_ID,
    SENDER_ID,
    'typing_on',
  );
});
```

Also update the mock in the `beforeEach` to add `findAssignedTo: jest.fn().mockResolvedValue('AI')`.

- [ ] **Step 6: Verify webhook test fails**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/instagram/__tests__/instagram-webhook-typing.spec.ts`

Expected: FAIL — webhook handler still fires `typing_on` unconditionally.

- [ ] **Step 7: Update webhook handler**

In `services/api/src/modules/instagram/instagram.controller.ts`, in the `void (async () => { ... })()` block inside `receiveWebhook`:

Replace the existing two-line `Promise.all([mark_seen, typing_on])` block with:

```ts
const assignedTo = await this.conversationService.findAssignedTo(
  connection.salon.id,
  event.sender!.id,
  ConversationChannel.INSTAGRAM,
);

// mark_seen always fires — the customer's message was read regardless of mode.
await this.instagramService.sendSenderAction(
  connection.salon.id,
  event.sender!.id,
  'mark_seen',
);

// typing_on only fires when AI is actually going to respond.
if (assignedTo !== 'HUMAN') {
  await this.instagramService.sendSenderAction(
    connection.salon.id,
    event.sender!.id,
    'typing_on',
  );
}
```

- [ ] **Step 8: Verify GREEN**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/instagram src/modules/conversation`

Expected: all tests pass.

- [ ] **Step 9: Commit**

```bash
git add services/api/src/modules/instagram/instagram.controller.ts services/api/src/modules/instagram/__tests__/instagram-webhook-typing.spec.ts services/api/src/modules/conversation/conversation.service.ts services/api/src/modules/conversation/__tests__/handoff-redesign.spec.ts
git commit -m "feat(handoff): suppress typing_on when conversation is in HUMAN mode"
```

---

## Phase 6 — Prompt rewrite

### Task 9: Rewrite the AI prompt's handoff section

**Files:**
- Modify: `services/api/src/modules/conversation/anthropic.service.ts:463-477`

- [ ] **Step 1: Replace the existing handoff guideline block**

In `services/api/src/modules/conversation/anthropic.service.ts`, locate the block that starts with `'Human handoff guidelines:'` (around line 463). Replace the entire `cacheableLines.push(...)` block for that section with:

```ts
cacheableLines.push(
  '',
  'Reply guidelines:',
  '- ALWAYS attempt to give a useful reply. If you can answer part of the question, give that partial answer.',
  '- For the parts you CANNOT confidently answer, call flag_for_review. The flag is internal; the customer sees your customer_reply field, which should give a partial answer.',
  '- Do NOT go silent. Even if the entire question is outside your scope, give an acknowledgement reply ("good question — our team will follow up on that specifically") via flag_for_review.',
  '',
  'Escalation guidelines:',
  '- Reserve escalate_to_human for genuine human-required scenarios:',
  '  * Customer complaints, dissatisfaction, negative experience reports',
  '  * Refund, discount, promo code, or price negotiation requests',
  '  * Explicit requests for a manager, owner, or "real person"',
  '  * Health, allergy, medical concerns',
  '  * Group bookings, weddings, custom packages requiring quote',
  '  * Customer references long-term personal history you do not have context for',
  '- When you call escalate_to_human, you are giving up the wheel — the AI goes silent until the owner hands back.',
  '- Service-description questions, recommendation questions, simple availability questions → answer what you can and use flag_for_review for the gaps. Do NOT escalate.',
  '- Do NOT use the deprecated request_handoff tool. Always use escalate_to_human (or flag_for_review) instead.',
);
```

- [ ] **Step 2: Typecheck + format**

Run: `cd services/api && pnpm check-types && pnpm lint`

Expected: clean.

- [ ] **Step 3: Run all existing tests to confirm nothing broke**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation`

Expected: all pass.

- [ ] **Step 4: Commit**

```bash
git add services/api/src/modules/conversation/anthropic.service.ts
git commit -m "feat(handoff): rewrite AI prompt to favor flag_for_review over escalation"
```

---

## Phase 7 — Backend endpoints: take-over, hand-back, resolve-review

### Task 10: Rename + add new endpoints

**Files:**
- Modify: `services/api/src/modules/conversation/conversation.controller.ts`
- Modify: `services/api/src/modules/conversation/conversation.service.ts`

- [ ] **Step 1: Rename existing `triggerHandoff` method to `takeOver`, add `handBackToAi`**

In `services/api/src/modules/conversation/conversation.service.ts`:

Locate `triggerHandoff` and rename to `takeOver`. Update its body to set `assignedTo=HUMAN, humanTakeoverAt=now` (instead of `status=HANDOFF`):

```ts
async takeOver(conversationId: string, salonId: string): Promise<Conversation> {
  return this.prisma.conversation.update({
    where: { id: conversationId, salonId },
    data: {
      assignedTo: 'HUMAN',
      humanTakeoverAt: new Date(),
    },
  });
}

async handBackToAi(conversationId: string, salonId: string): Promise<Conversation> {
  return this.prisma.conversation.update({
    where: { id: conversationId, salonId },
    data: {
      assignedTo: 'AI',
      humanTakeoverAt: null,
    },
  });
}

async resolveReview(messageId: string, userId: string): Promise<void> {
  await this.prisma.message.update({
    where: { id: messageId },
    data: {
      needsReview: false,
      reviewResolvedAt: new Date(),
      reviewResolvedById: userId,
    },
  });
}
```

Also: keep `resolveHandoff` as a thin alias of `handBackToAi` for backward compat with any callers; remove in Phase 9.

- [ ] **Step 2: Update controller routes**

In `services/api/src/modules/conversation/conversation.controller.ts`:

Replace `triggerHandoff` route handler with:

```ts
@Post(':id/take-over')
@ApiOperation({ summary: 'Owner takes over the conversation; AI goes silent' })
async takeOver(
  @Param('salonId') salonId: string,
  @Param('id') id: string,
  @CurrentUser() user: User,
) {
  await this.verifySalonOwnership(salonId, user.id);
  const updated = await this.conversationService.takeOver(id, salonId);
  return ApiResponseDto.ok(updated);
}

@Post(':id/hand-back-to-ai')
@ApiOperation({ summary: 'Owner hands the conversation back to AI' })
async handBackToAi(
  @Param('salonId') salonId: string,
  @Param('id') id: string,
  @CurrentUser() user: User,
) {
  await this.verifySalonOwnership(salonId, user.id);
  const updated = await this.conversationService.handBackToAi(id, salonId);
  return ApiResponseDto.ok(updated);
}

@Post(':id/messages/:messageId/resolve-review')
@ApiOperation({ summary: 'Mark a flagged message as reviewed (no-op if already resolved)' })
async resolveReview(
  @Param('salonId') salonId: string,
  @Param('messageId') messageId: string,
  @CurrentUser() user: User,
) {
  await this.verifySalonOwnership(salonId, user.id);
  await this.conversationService.resolveReview(messageId, user.id);
  return ApiResponseDto.ok({ resolved: true });
}
```

Leave the original `:id/handoff` and `:id/resolve` endpoints active but mark them deprecated in Swagger description. Remove in Phase 9.

- [ ] **Step 3: Typecheck**

Run: `cd services/api && pnpm check-types`

Expected: clean.

- [ ] **Step 4: Smoke-test via curl** (manual)

Start dev server (`just dev` in background, wait for both ports). Then:

```bash
TOKEN=$(cat /tmp/devjwt)
CONV_ID="<pick a conversation id from the DB>"
SALON_ID="<the salon id>"
curl -X POST -H "Authorization: Bearer $TOKEN" "http://localhost:4730/api/salons/$SALON_ID/conversations/$CONV_ID/take-over"
# Should return { data: { ..., assignedTo: 'HUMAN', humanTakeoverAt: '...' } }

curl -X POST -H "Authorization: Bearer $TOKEN" "http://localhost:4730/api/salons/$SALON_ID/conversations/$CONV_ID/hand-back-to-ai"
# Should return { data: { ..., assignedTo: 'AI', humanTakeoverAt: null } }
```

- [ ] **Step 5: Commit**

```bash
git add services/api/src/modules/conversation/conversation.controller.ts services/api/src/modules/conversation/conversation.service.ts
git commit -m "feat(handoff): take-over / hand-back-to-ai / resolve-review endpoints"
```

---

## Phase 8 — Frontend: flag indicators, take-over button, settings field

### Task 11: API client additions

**Files:**
- Modify: `apps/web/src/lib/api-client.ts`

- [ ] **Step 1: Add Message review fields + new conversation methods**

In `apps/web/src/lib/api-client.ts`, find the `Message` type interface and extend it:

```ts
export interface Message {
  // ... existing fields ...
  needsReview: boolean;
  reviewReason: string | null;
  reviewResolvedAt: string | null;
  reviewResolvedById: string | null;
}
```

In the `conversationApi` export, add:

```ts
takeOver(salonId: string, conversationId: string): Promise<{ id: string; assignedTo: 'AI' | 'HUMAN' }> {
  return apiClient(`/salons/${salonId}/conversations/${conversationId}/take-over`, { method: 'POST' });
},
handBackToAi(salonId: string, conversationId: string): Promise<{ id: string; assignedTo: 'AI' | 'HUMAN' }> {
  return apiClient(`/salons/${salonId}/conversations/${conversationId}/hand-back-to-ai`, { method: 'POST' });
},
resolveReview(salonId: string, conversationId: string, messageId: string): Promise<{ resolved: true }> {
  return apiClient(`/salons/${salonId}/conversations/${conversationId}/messages/${messageId}/resolve-review`, { method: 'POST' });
},
```

- [ ] **Step 2: Typecheck the frontend**

Run: `cd apps/web && pnpm check-types`

Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/lib/api-client.ts
git commit -m "feat(handoff): frontend API client for take-over + resolve-review"
```

### Task 12: Render flag indicator on flagged messages

**Files:**
- Modify: `apps/web/src/components/dashboard/message-bubble.tsx`

- [ ] **Step 1: Read the current MessageBubble**

Run: `cd apps/web && cat src/components/dashboard/message-bubble.tsx | head -40`

Note the props shape and how it currently renders a message.

- [ ] **Step 2: Add flag indicator**

In `apps/web/src/components/dashboard/message-bubble.tsx`, add to the props interface:

```ts
interface MessageBubbleProps {
  // ... existing props ...
  needsReview?: boolean;
  reviewReason?: string | null;
}
```

Inside the JSX, alongside the message timestamp, render:

```tsx
{needsReview && (
  <span
    className="ml-1 inline-flex items-center"
    title={reviewReason ?? 'AI flagged this message for review'}
  >
    <span className="block h-[6px] w-[6px] rounded-full bg-destructive shadow-[0_0_0_3px_hsl(var(--destructive)/0.18)]" />
  </span>
)}
```

- [ ] **Step 3: Pass the flag through from conversation-detail.tsx**

In `apps/web/src/pages/dashboard/conversation-detail.tsx`, find where `MessageBubble` is rendered (likely inside a `.map`) and pass:

```tsx
<MessageBubble
  // ... existing props ...
  needsReview={message.needsReview}
  reviewReason={message.reviewReason}
/>
```

- [ ] **Step 4: Typecheck**

Run: `cd apps/web && pnpm check-types`

Expected: clean.

- [ ] **Step 5: Browser smoke test**

Start dev server. Open dashboard, navigate to any conversation that has a flagged message in the DB. Confirm a red dot appears next to the message with the AI's reason on hover.

If no conversation has a flagged message yet, run:

```bash
docker compose exec -T postgres psql -U receptionist -d receptionist_db -c "UPDATE messages SET needs_review = true, review_reason = 'test flag' WHERE id = (SELECT id FROM messages WHERE role='USER' LIMIT 1);"
```

Then reload and check.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/components/dashboard/message-bubble.tsx apps/web/src/pages/dashboard/conversation-detail.tsx
git commit -m "feat(handoff): render red-dot flag indicator on reviewed messages"
```

### Task 13: Take-over / Hand-back-to-AI buttons on conversation detail

**Files:**
- Modify: `apps/web/src/pages/dashboard/conversation-detail.tsx`

- [ ] **Step 1: Add the buttons**

In `apps/web/src/pages/dashboard/conversation-detail.tsx`, near the top of the conversation header, add conditional buttons based on `conversation.assignedTo`:

```tsx
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { conversationApi } from '@/lib/api-client';

// ... inside the component ...
const queryClient = useQueryClient();
const takeOverMutation = useMutation({
  mutationFn: () => conversationApi.takeOver(salonId, conversation.id),
  onSuccess: () => queryClient.invalidateQueries({ queryKey: ['conversation', conversation.id] }),
});
const handBackMutation = useMutation({
  mutationFn: () => conversationApi.handBackToAi(salonId, conversation.id),
  onSuccess: () => queryClient.invalidateQueries({ queryKey: ['conversation', conversation.id] }),
});

// In the JSX, near the header:
{conversation.assignedTo === 'AI' ? (
  <button
    onClick={() => takeOverMutation.mutate()}
    disabled={takeOverMutation.isPending}
    className="text-[10px] uppercase tracking-[0.2em] text-accent hover:underline"
  >
    Take over →
  </button>
) : (
  <button
    onClick={() => handBackMutation.mutate()}
    disabled={handBackMutation.isPending}
    className="text-[10px] uppercase tracking-[0.2em] text-accent hover:underline"
  >
    Hand back to AI →
  </button>
)}
```

- [ ] **Step 2: Typecheck**

Run: `cd apps/web && pnpm check-types`

Expected: clean.

- [ ] **Step 3: Browser smoke test**

Open a conversation, click "Take over". Verify:
- `assignedTo` becomes HUMAN (reload to confirm)
- Button changes to "Hand back to AI"
- Send a fresh DM to that IG account — AI should NOT reply (only mark_seen fires)
- Click "Hand back to AI". Send another DM — AI replies again.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/pages/dashboard/conversation-detail.tsx
git commit -m "feat(handoff): take-over + hand-back-to-ai buttons on conversation detail"
```

### Task 14: Settings field for aiReengageMinutes

**Files:**
- Modify: `apps/web/src/pages/dashboard/settings.tsx`
- Modify: `apps/web/src/lib/api-client.ts` — extend salon update DTO

- [ ] **Step 1: Add field to salonApi update**

In `apps/web/src/lib/api-client.ts`, find the salon update interface and add:

```ts
aiReengageMinutes?: number;
```

- [ ] **Step 2: Render the input**

In `apps/web/src/pages/dashboard/settings.tsx`, in the AI section, add:

```tsx
<div className="space-y-2">
  <label htmlFor="ai-reengage-minutes" className="text-sm font-medium text-foreground">
    AI re-engage timeout (minutes)
  </label>
  <input
    id="ai-reengage-minutes"
    type="number"
    min={0}
    max={1440}
    value={salon.aiReengageMinutes ?? 60}
    onChange={(e) => updateSalon({ aiReengageMinutes: parseInt(e.target.value, 10) })}
    className="block w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
  />
  <p className="text-xs italic text-muted-foreground">
    After you take over a conversation, if you don't reply within this many minutes,
    AI will automatically re-engage. Set to 0 to disable auto re-engage.
  </p>
</div>
```

- [ ] **Step 3: Backend DTO update**

In `services/api/src/modules/salon/dto/update-salon.dto.ts` (or wherever the salon update DTO lives), add an optional `aiReengageMinutes: number` field with `@IsInt() @Min(0) @Max(1440) @IsOptional()`.

- [ ] **Step 4: Typecheck both sides**

Run: `cd /Users/konstantintsoy/Desktop/web/receptionist && pnpm exec turbo check-types`

Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/pages/dashboard/settings.tsx apps/web/src/lib/api-client.ts services/api/src/modules/salon/dto/update-salon.dto.ts
git commit -m "feat(handoff): settings field for AI re-engage timeout"
```

### Task 15: Update Home page "Needs You" → "Needs Review" with flagged messages

**Files:**
- Modify: `services/api/src/modules/insights/insights.service.ts` — change `needsYou` data shape
- Modify: `apps/web/src/pages/dashboard/home.tsx`
- Modify: `services/api/src/modules/insights/__tests__/home-summary.spec.ts`

- [ ] **Step 1: Update home-summary test for the new shape**

In `services/api/src/modules/insights/__tests__/home-summary.spec.ts`, update the `'returns up to 3 HANDOFF conversations in needsYou, newest first'` test. Rename it and change to:

```ts
it('returns up to 3 messages with needsReview=true in needsYou, newest first', async () => {
  prisma.message.findMany = jest.fn().mockResolvedValue([
    { id: 'm1', conversationId: 'c1', content: 'Hi, what techniques do you use?', reviewReason: 'no technique data', createdAt: new Date('2026-05-26T13:00:00Z'), conversation: { externalUserName: 'sarah_k' } },
    { id: 'm2', conversationId: 'c2', content: '...', reviewReason: 'unknown topic', createdAt: new Date('2026-05-26T12:00:00Z'), conversation: { externalUserName: 'ana_p' } },
  ]);

  const result = await service.getHomeSummary(SALON_ID);

  expect(result.needsYou).toEqual([
    expect.objectContaining({ messageId: 'm1', conversationId: 'c1', externalUserName: 'sarah_k', reviewReason: 'no technique data' }),
    expect.objectContaining({ messageId: 'm2', conversationId: 'c2', externalUserName: 'ana_p', reviewReason: 'unknown topic' }),
  ]);
});
```

Also extend the mocked prisma object in `beforeEach` with `message: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) }`.

- [ ] **Step 2: Run to verify FAIL**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/insights/__tests__/home-summary.spec.ts -t needsReview`

Expected: FAIL.

- [ ] **Step 3: Update the service**

In `services/api/src/modules/insights/insights.service.ts`, update `HomeSummaryResult.needsYou` type:

```ts
needsYou: Array<{
  messageId: string;
  conversationId: string;
  externalUserName: string | null;
  reviewReason: string | null;
  createdAt: string;
}>;
```

Replace the `handoffConversations` query in `getHomeSummary` with:

```ts
this.prisma.message.findMany({
  where: {
    needsReview: true,
    reviewResolvedAt: null,
    conversation: { salonId, isSandbox: false },
  },
  orderBy: { createdAt: 'desc' },
  take: 3,
  select: {
    id: true,
    conversationId: true,
    reviewReason: true,
    createdAt: true,
    conversation: { select: { externalUserName: true } },
  },
}),
```

Map the result:

```ts
needsYou: handoffMessages.map((m) => ({
  messageId: m.id,
  conversationId: m.conversationId,
  externalUserName: m.conversation.externalUserName,
  reviewReason: m.reviewReason,
  createdAt: m.createdAt.toISOString(),
})),
```

- [ ] **Step 4: Verify GREEN**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/insights`

Expected: all pass.

- [ ] **Step 5: Update frontend**

In `apps/web/src/pages/dashboard/home.tsx`:

- Rename `SectionTitle` "Needs you" → "Needs review"
- Update `NeedsYouSection` to render the new shape:

```tsx
{data.needsYou.map((item) => (
  <li key={item.messageId}>
    <Link
      to={`/dashboard/conversations/${item.conversationId}`}
      className="flex items-center justify-between px-4 py-3 transition-colors hover:bg-muted/30 sm:px-6 sm:py-4"
    >
      <div className="flex items-center gap-3">
        <span className="block h-[6px] w-[6px] rounded-full bg-destructive shadow-[0_0_0_3px_hsl(var(--destructive)/0.18)]" />
        <div>
          <p className="font-medium text-sm text-foreground">
            @{item.externalUserName ?? 'unknown'}
          </p>
          <p className="font-display text-[12px] font-light italic text-muted-foreground" style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}>
            {item.reviewReason ?? 'AI flagged for review'}
          </p>
        </div>
      </div>
      <span className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">Review →</span>
    </Link>
  </li>
))}
```

Also update the `HomeSummaryData` interface in `apps/web/src/lib/api-client.ts` to match.

- [ ] **Step 6: Typecheck**

Run: `cd /Users/konstantintsoy/Desktop/web/receptionist && pnpm exec turbo check-types`

Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add services/api/src/modules/insights/ apps/web/src/pages/dashboard/home.tsx apps/web/src/lib/api-client.ts
git commit -m "feat(handoff): Home 'Needs Review' lists flagged messages instead of HANDOFF convos"
```

---

## Phase 9 — Auto-reengage cron

### Task 16: TDD — `AutoReengageService` scans expired HUMAN conversations

**Files:**
- Create: `services/api/src/modules/conversation/auto-reengage.service.ts`
- Create: `services/api/src/modules/conversation/__tests__/auto-reengage.spec.ts`
- Modify: `services/api/src/modules/conversation/conversation.module.ts`
- Modify: `services/api/src/app.module.ts`

- [ ] **Step 1: Ensure @nestjs/schedule is installed**

Run: `cd /Users/konstantintsoy/Desktop/web/receptionist && pnpm add @nestjs/schedule --filter @receptionist/api`

Then verify in `services/api/src/app.module.ts` that `ScheduleModule.forRoot()` is in the imports array. If not, add:

```ts
import { ScheduleModule } from '@nestjs/schedule';
// ...
@Module({
  imports: [
    // ... existing ...
    ScheduleModule.forRoot(),
  ],
})
```

- [ ] **Step 2: Failing test**

Create `services/api/src/modules/conversation/__tests__/auto-reengage.spec.ts`:

```ts
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-member-access */

import { AutoReengageService } from '../auto-reengage.service';
import { PrismaService } from '../../../prisma/prisma.service';

describe('AutoReengageService.scan', () => {
  it('flips conversations whose humanTakeoverAt exceeds the salon timeout back to AI', async () => {
    const longAgo = new Date(Date.now() - 90 * 60 * 1000); // 90 min ago
    const recent = new Date(Date.now() - 5 * 60 * 1000); // 5 min ago

    const updateCalls: any[] = [];
    const prisma = {
      conversation: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'c-expired', salonId: 's1', humanTakeoverAt: longAgo, salon: { aiReengageMinutes: 60 } },
          { id: 'c-still-fresh', salonId: 's2', humanTakeoverAt: recent, salon: { aiReengageMinutes: 60 } },
          { id: 'c-disabled', salonId: 's3', humanTakeoverAt: longAgo, salon: { aiReengageMinutes: 0 } },
        ]),
        updateMany: jest.fn().mockImplementation((args: any) => {
          updateCalls.push(args);
          return Promise.resolve({ count: args.where.id.in.length });
        }),
      },
    };
    const service = new AutoReengageService(prisma as unknown as PrismaService);

    await service.scan();

    // Only c-expired qualifies (c-still-fresh too recent; c-disabled has 0 timeout)
    expect(updateCalls[0]).toEqual({
      where: { id: { in: ['c-expired'] } },
      data: { assignedTo: 'AI', humanTakeoverAt: null },
    });
  });

  it('is a no-op when no conversations qualify', async () => {
    const prisma = {
      conversation: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn(),
      },
    };
    const service = new AutoReengageService(prisma as unknown as PrismaService);
    await service.scan();
    expect(prisma.conversation.updateMany).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 3: Run FAIL**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/auto-reengage.spec.ts`

Expected: FAIL with "cannot find module '../auto-reengage.service'".

- [ ] **Step 4: Implement**

Create `services/api/src/modules/conversation/auto-reengage.service.ts`:

```ts
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service.js';

@Injectable()
export class AutoReengageService {
  private readonly logger = new Logger(AutoReengageService.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async scan(): Promise<void> {
    const candidates = await this.prisma.conversation.findMany({
      where: {
        assignedTo: 'HUMAN',
        humanTakeoverAt: { not: null },
      },
      include: {
        salon: { select: { aiReengageMinutes: true } },
      },
    });

    const now = Date.now();
    const expiredIds = candidates
      .filter((c) => {
        const timeoutMin = c.salon.aiReengageMinutes;
        if (timeoutMin <= 0) return false;
        if (!c.humanTakeoverAt) return false;
        const elapsedMs = now - c.humanTakeoverAt.getTime();
        return elapsedMs >= timeoutMin * 60 * 1000;
      })
      .map((c) => c.id);

    if (expiredIds.length === 0) return;

    await this.prisma.conversation.updateMany({
      where: { id: { in: expiredIds } },
      data: { assignedTo: 'AI', humanTakeoverAt: null },
    });

    this.logger.log(`Auto-reengaged ${expiredIds.length} conversation(s) after takeover timeout`);
  }
}
```

- [ ] **Step 5: Register in module**

In `services/api/src/modules/conversation/conversation.module.ts`, add `AutoReengageService` to providers:

```ts
import { AutoReengageService } from './auto-reengage.service.js';
// ...
@Module({
  providers: [
    // ... existing ...
    AutoReengageService,
  ],
})
```

- [ ] **Step 6: Verify GREEN**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest src/modules/conversation/__tests__/auto-reengage.spec.ts`

Expected: 2/2 pass.

- [ ] **Step 7: Commit**

```bash
git add services/api/package.json services/api/src/modules/conversation/ services/api/src/app.module.ts
git commit -m "feat(handoff): auto-reengage cron flips HUMAN conversations back to AI after timeout"
```

---

## Phase 10 — Data migration of existing HANDOFF rows

### Task 17: Backfill existing HANDOFF → assignedTo=HUMAN

**Files:**
- Create: `services/api/prisma/migrations/<timestamp>_handoff_redesign_data/migration.sql`

- [ ] **Step 1: Create empty migration**

Run: `cd services/api && pnpm prisma migrate dev --name handoff_redesign_data --create-only`

(If no schema change, prisma may refuse — alternatively create the directory + file manually.)

- [ ] **Step 2: Write the SQL**

Edit `services/api/prisma/migrations/<timestamp>_handoff_redesign_data/migration.sql`:

```sql
-- Backfill: any conversation currently in HANDOFF should map to assignedTo=HUMAN.
-- Stale HANDOFF (>7 days since last update) → CLOSED.
-- Active HANDOFF (within 7 days) → ACTIVE with assignedTo=HUMAN, takeover stamp = updated_at.

UPDATE conversations
SET
  assigned_to = 'HUMAN',
  human_takeover_at = updated_at,
  status = 'ACTIVE'
WHERE status = 'HANDOFF' AND updated_at > NOW() - INTERVAL '7 days';

UPDATE conversations
SET
  status = 'CLOSED'
WHERE status = 'HANDOFF' AND updated_at <= NOW() - INTERVAL '7 days';
```

- [ ] **Step 3: Apply migration**

Run: `cd services/api && pnpm prisma migrate dev`

Expected: migration applied. No errors.

- [ ] **Step 4: Verify in DB**

Run:

```bash
docker compose exec -T postgres psql -U receptionist -d receptionist_db -c "SELECT status, assigned_to, COUNT(*) FROM conversations GROUP BY status, assigned_to;"
```

Expected: zero rows with `status = HANDOFF`. Some rows with `assigned_to = HUMAN` and `status = ACTIVE`. Some with `status = CLOSED`.

- [ ] **Step 5: Commit**

```bash
git add services/api/prisma/migrations/
git commit -m "feat(handoff): migrate existing HANDOFF conversations to assignedTo=HUMAN"
```

---

## Phase 11 — Cleanup: drop request_handoff tool, drop HANDOFF enum

### Task 18: Remove deprecated `request_handoff` tool

**Files:**
- Modify: `services/api/src/modules/conversation/anthropic.service.ts`
- Modify: `services/api/src/modules/conversation/conversation.service.ts`

- [ ] **Step 1: Remove the deprecated tool from HANDOFF_TOOLS array**

In `services/api/src/modules/conversation/anthropic.service.ts`, delete the `request_handoff` entry from the array (the last entry added in Phase 2).

- [ ] **Step 2: Remove the `request_handoff` case from the tool dispatch**

In `services/api/src/modules/conversation/conversation.service.ts`, find and delete the `if (toolName === 'request_handoff') { ... }` block.

- [ ] **Step 3: Find any other references**

Run: `cd services/api && grep -rn "request_handoff" src/`

Expected: zero matches (or only inside comments — delete those too).

- [ ] **Step 4: Run all tests**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest`

Expected: all pass (any test that referenced `request_handoff` should be updated to use `escalate_to_human` or `flag_for_review` instead).

- [ ] **Step 5: Commit**

```bash
git add services/api/src/modules/conversation/
git commit -m "chore(handoff): remove deprecated request_handoff tool"
```

### Task 19: Drop HANDOFF enum value

**Files:**
- Modify: `services/api/prisma/schema.prisma`
- Create: `services/api/prisma/migrations/<timestamp>_drop_handoff_status/migration.sql`

- [ ] **Step 1: Update enum**

In `services/api/prisma/schema.prisma`, change:

```prisma
enum ConversationStatus {
  ACTIVE
  HANDOFF
  CLOSED
  @@map("conversation_status")
}
```

to:

```prisma
enum ConversationStatus {
  ACTIVE
  CLOSED
  @@map("conversation_status")
}
```

- [ ] **Step 2: Update `findAssignedTo` to remove the legacy HANDOFF filter**

In `services/api/src/modules/conversation/conversation.service.ts`, find `findAssignedTo` (added in Task 8) and remove `'HANDOFF'` from the `status: { in: [...] }` array. Status filter becomes `status: { in: ['ACTIVE'] }`.

- [ ] **Step 3: Generate migration**

Run: `cd services/api && pnpm prisma migrate dev --name drop_handoff_status`

This drops the `HANDOFF` value from the enum. Postgres requires no values still reference it; the data migration in Phase 10 already ensured that.

- [ ] **Step 4: Verify all tests still pass**

Run: `cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest`

Expected: all pass.

- [ ] **Step 5: Run typecheck across the monorepo**

Run: `cd /Users/konstantintsoy/Desktop/web/receptionist && pnpm exec turbo check-types`

Expected: clean (any references to `ConversationStatus.HANDOFF` in TS code should already be gone; if not, search and remove).

- [ ] **Step 6: Commit**

```bash
git add services/api/prisma/ services/api/src/modules/conversation/conversation.service.ts
git commit -m "chore(handoff): drop HANDOFF enum value from ConversationStatus"
```

---

## Phase 12 — End-to-end verification + deploy

### Task 20: Full e2e verification

- [ ] **Step 1: Run full test suite**

Run: `cd /Users/konstantintsoy/Desktop/web/receptionist && pnpm exec turbo lint check-types && cd services/api && NODE_OPTIONS=--experimental-vm-modules TZ=UTC pnpm exec jest && cd ../../apps/web && pnpm exec vitest run`

Expected: all green across all packages.

- [ ] **Step 2: Browser end-to-end happy path**

Start dev (`just dev` background). With a Comet tab on `http://localhost:4731/dashboard`:

1. Open a conversation. Confirm "Take over" button visible (assignedTo=AI).
2. Click "Take over". Reload — assignedTo=HUMAN, button shows "Hand back to AI".
3. Send an Instagram DM to the linked test account → confirm in logs:
   - `mark_seen` fires
   - `typing_on` does NOT fire
   - AI did NOT generate a reply
   - Inbound message saved
4. From dashboard, send a manual reply → confirm any open flags on that conversation auto-resolved.
5. Click "Hand back to AI". Send a DM → AI should reply again normally.
6. Manually update a USER message to `needsReview=true, reviewReason='test'` in the DB:
   ```sql
   UPDATE messages SET needs_review = true, review_reason = 'test flag' WHERE id = (SELECT id FROM messages WHERE conversation_id = '<conv-id>' AND role = 'USER' ORDER BY created_at DESC LIMIT 1);
   ```
7. Reload conversation detail. Red dot should appear on that message with the reason on hover.
8. Open Home page. "Needs review" section should list the flagged message.
9. Send another manual reply → flag auto-resolves, red dot disappears on reload.

- [ ] **Step 3: Tear down dev**

Run: `lsof -ti :4730,:4731 | xargs kill -9 2>/dev/null; pkill -f 'stripe listen' 2>/dev/null; docker compose down`

- [ ] **Step 4: Push and deploy**

```bash
git push gitlab main
```

Then poll the GitLab pipeline until green (use the GitLab API token to check status). Once deploy-api + deploy-web jobs are green, smoke-test production:

```bash
ssh root@<server-ip> "docker logs receptionist-api-1 --tail 30 | grep -i 'started\|error'"
```

Confirm no startup errors.

- [ ] **Step 5: Production smoke**

From a real Instagram tester account, send a DM to the connected salon. Confirm:
- mark_seen fires
- typing_on fires
- AI replies normally with flag_for_review or normal answer
- No console errors in prod API logs

---

## Done

When all tasks complete:
- Spec lives at `docs/superpowers/specs/2026-05-26-handoff-redesign-design.md`
- Plan lives at `docs/superpowers/plans/2026-05-26-handoff-redesign.md`
- All commits pushed to `gitlab/main`
- Pipeline green
- Production confirmed working

The `ConversationStatus.HANDOFF` enum value no longer exists. All escalation goes through one of two tools: `flag_for_review` (most cases) or `escalate_to_human` (true escalation). The customer never sees silence.
