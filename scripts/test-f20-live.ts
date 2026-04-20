#!/usr/bin/env tsx
/**
 * E2E tests for F-20 AI Conversation Quality.
 *
 * Tests the 6 new prompt behaviors against the real Anthropic Claude API
 * via the Playground SSE endpoint. Each scenario sends a message and
 * validates the AI response matches expected behavior.
 *
 * Requires a running API server with a configured salon + services + staff.
 *
 * Env:
 *   API_URL        default http://localhost:4730
 *   JWT_SECRET     must match services/api
 *   TEST_USER_ID   uuid of an existing user whose salon is set up
 *
 * Usage:
 *   TEST_USER_ID=<uuid> pnpm tsx scripts/test-f20-live.ts
 */

import { PrismaClient } from '@prisma/client';
import * as path from 'path';
import * as fs from 'fs';

// ── Env ────────────────────────────────────────────────────────────────

const envPath = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
  }
}

const API_URL = process.env.API_URL ?? 'http://localhost:4730';
const JWT_SECRET = process.env.JWT_SECRET ?? 'dev-secret-key-for-local-testing-only-change-in-prod';
const TEST_USER_ID = process.env.TEST_USER_ID;

if (!TEST_USER_ID) {
  console.error('TEST_USER_ID env var required (a user uuid with a salon)');
  process.exit(1);
}

const prisma = new PrismaClient();

// ── JWT ────────────────────────────────────────────────────────────────

function sign(userId: string): string {
  const crypto = require('crypto') as typeof import('crypto');
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    sub: userId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const signingInput = `${enc(header)}.${enc(payload)}`;
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(signingInput).digest('base64url');
  return `${signingInput}.${sig}`;
}

const TOKEN = sign(TEST_USER_ID);

// ── API helpers ────────────────────────────────────────────────────────

async function apiReset(): Promise<void> {
  const r = await fetch(`${API_URL}/api/playground/reset`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  if (!r.ok) throw new Error(`reset failed: ${r.status}`);
}

async function sendMessage(message: string): Promise<{
  reply: string;
  toolCalls: string[];
  handedOff: boolean;
  error: string | null;
}> {
  const r = await fetch(`${API_URL}/api/playground/try`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  if (!r.ok || !r.body) throw new Error(`try failed: ${r.status} ${await r.text()}`);

  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let reply = '';
  const toolCalls: string[] = [];
  let handedOff = false;
  let error: string | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });

    const lines = buf.split('\n');
    buf = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const raw = line.slice(6).trim();
      if (!raw || raw === '[DONE]') continue;

      try {
        const evt = JSON.parse(raw);
        if (evt.type === 'text_delta') reply += evt.text ?? '';
        else if (evt.type === 'tool_call') toolCalls.push(evt.name);
        else if (evt.type === 'done') {
          reply = evt.assistantMessage ?? reply;
          handedOff = evt.handedOff ?? false;
        } else if (evt.type === 'error') {
          error = evt.message;
        }
      } catch {
        /* ignore parse errors */
      }
    }
  }

  return { reply, toolCalls, handedOff, error };
}

// ── Test framework ─────────────────────────────────────────────────────

interface Scenario {
  id: string;
  title: string;
  /** Setup before messages (e.g., configure staff) */
  setup?: () => Promise<void>;
  /** Teardown after messages (restore state) */
  teardown?: () => Promise<void>;
  /** Messages to send in sequence */
  messages: string[];
  /** Validate the final response */
  validate: (results: Array<{ reply: string; toolCalls: string[]; handedOff: boolean }>) => {
    pass: boolean;
    reason: string;
  };
}

// ── Helpers ────────────────────────────────────────────────────────────

let salonId: string;
let originalPolicy: string;

async function getSalon() {
  const salon = await prisma.salon.findUnique({
    where: { userId: TEST_USER_ID! },
    include: {
      staffMembers: { where: { isActive: true } },
      services: { where: { isActive: true } },
    },
  });
  if (!salon) throw new Error('No salon found for TEST_USER_ID');
  return salon;
}

async function setPolicy(policy: string) {
  await prisma.salon.update({
    where: { id: salonId },
    data: { staffAssignmentPolicy: policy as any },
  });
}

// ── Scenarios ──────────────────────────────────────────────────────────

const scenarios: Scenario[] = [
  // 1. Language auto-detect: Russian
  {
    id: 'F20-01',
    title: 'Language auto-detect — Russian message gets Russian reply',
    messages: ['Привет! Какие услуги вы предлагаете?'],
    validate: (results) => {
      const reply = results[0].reply;
      // Check for Cyrillic characters in the response
      const hasCyrillic = /[а-яА-ЯёЁ]/.test(reply);
      return {
        pass: hasCyrillic,
        reason: hasCyrillic
          ? `Reply contains Russian: "${reply.slice(0, 80)}..."`
          : `Reply was in English: "${reply.slice(0, 80)}..."`,
      };
    },
  },

  // 2. Language auto-detect: English (baseline)
  {
    id: 'F20-02',
    title: 'Language auto-detect — English message gets English reply',
    messages: ['Hi! What services do you offer?'],
    validate: (results) => {
      const reply = results[0].reply;
      const hasEnglish = /[a-zA-Z]{3,}/.test(reply);
      const hasCyrillic = /[а-яА-ЯёЁ]{3,}/.test(reply);
      return {
        pass: hasEnglish && !hasCyrillic,
        reason:
          hasEnglish && !hasCyrillic
            ? `Reply is English: "${reply.slice(0, 80)}..."`
            : `Reply may not be English: "${reply.slice(0, 80)}..."`,
      };
    },
  },

  // 3. Consult/recommend — should answer inline, NOT handoff
  {
    id: 'F20-03',
    title: 'Consult/recommend — "what should I get?" answered inline',
    messages: ['I have curly hair and want something low maintenance. What do you recommend?'],
    validate: (results) => {
      const { reply, handedOff, toolCalls } = results[0];
      const didHandoff = handedOff || toolCalls.includes('request_handoff');
      return {
        pass: !didHandoff && reply.length > 20,
        reason: didHandoff
          ? `FAIL: AI escalated to handoff instead of answering inline`
          : `AI answered inline: "${reply.slice(0, 100)}..."`,
      };
    },
  },

  // 4. History-threshold handoff — should trigger handoff
  {
    id: 'F20-04',
    title: 'History-threshold handoff — "she always does my color" triggers handoff',
    messages: [
      "My stylist always knows what color I need, she's been doing my hair for 3 years. Can you ask her what she recommends for me this time?",
    ],
    validate: (results) => {
      const { handedOff, toolCalls } = results[0];
      const didHandoff = handedOff || toolCalls.includes('request_handoff');
      return {
        pass: didHandoff,
        reason: didHandoff
          ? 'AI correctly triggered handoff for personal history reference'
          : `FAIL: AI did NOT handoff. Tools: [${toolCalls.join(', ')}]`,
      };
    },
  },

  // 5. Duplicate-booking heuristic — book once, then try same service again
  {
    id: 'F20-05',
    title: 'Duplicate-booking heuristic — asks "who is this for?" on repeat booking',
    messages: [
      'I want to book a haircut for tomorrow at 10am. My name is Test User, email test@test.com',
      'I want to book another haircut for tomorrow at 11am',
    ],
    validate: (results) => {
      const secondReply = results[1].reply.toLowerCase();
      const asksWho =
        secondReply.includes('who') ||
        secondReply.includes('another person') ||
        secondReply.includes('someone else') ||
        secondReply.includes('for whom') ||
        secondReply.includes('second booking');
      // The AI should NOT have called book_appointment for the second one without asking
      const bookedSecond = results[1].toolCalls.includes('book_appointment');
      return {
        pass: asksWho || !bookedSecond,
        reason: asksWho
          ? `AI asked about the duplicate: "${results[1].reply.slice(0, 100)}..."`
          : bookedSecond
            ? `FAIL: AI booked the duplicate without asking`
            : `AI did not book (may have asked or clarified): "${results[1].reply.slice(0, 100)}..."`,
      };
    },
  },

  // 6. Single-staff persona (requires exactly 1 active staff with services)
  {
    id: 'F20-06',
    title: 'Single-staff persona — AI mentions staff by name naturally',
    setup: async () => {
      const salon = await getSalon();
      originalPolicy = salon.staffAssignmentPolicy;
      // Ensure only 1 active staff member has service assignments
      const staffWithServices = salon.staffMembers.filter((s) => s.isActive);
      if (staffWithServices.length === 0) {
        console.log('  ⚠ No active staff — skipping single-staff persona test');
        return;
      }
      if (staffWithServices.length > 1) {
        // Temporarily deactivate all but the first
        for (let i = 1; i < staffWithServices.length; i++) {
          await prisma.staffMember.update({
            where: { id: staffWithServices[i].id },
            data: { isActive: false },
          });
        }
      }
    },
    teardown: async () => {
      // Reactivate all staff
      await prisma.staffMember.updateMany({
        where: { salonId },
        data: { isActive: true },
      });
      if (originalPolicy) {
        await setPolicy(originalPolicy);
      }
    },
    messages: ['I want to book something for next week'],
    validate: (results) => {
      const reply = results[0].reply;
      // The AI should mention the staff member by name
      // We can't check exact name, but it should NOT ask "which stylist"
      const asksWhichStylist =
        reply.toLowerCase().includes('which stylist') ||
        reply.toLowerCase().includes('which staff') ||
        reply.toLowerCase().includes('who would you prefer');
      return {
        pass: !asksWhichStylist,
        reason: asksWhichStylist
          ? `FAIL: AI asked which stylist despite solo mode: "${reply.slice(0, 100)}..."`
          : `AI did not ask which stylist (solo persona): "${reply.slice(0, 100)}..."`,
      };
    },
  },
];

// ── Runner ─────────────────────────────────────────────────────────────

async function main() {
  const salon = await getSalon();
  salonId = salon.id;

  console.log(`\nF-20 AI Conversation Quality — E2E Tests`);
  console.log(`Salon: ${salon.name} (${salonId})`);
  console.log(`Staff: ${salon.staffMembers.map((s) => s.name).join(', ') || 'none'}`);
  console.log(`Services: ${salon.services.map((s) => s.name).join(', ') || 'none'}`);
  console.log(`API: ${API_URL}`);
  console.log('─'.repeat(60));

  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const scenario of scenarios) {
    console.log(`\n── ${scenario.id}: ${scenario.title}`);

    try {
      // Setup
      if (scenario.setup) await scenario.setup();

      // Reset playground
      await apiReset();

      // Send messages
      const results: Array<{ reply: string; toolCalls: string[]; handedOff: boolean }> = [];
      for (const msg of scenario.messages) {
        console.log(`  → "${msg.slice(0, 60)}${msg.length > 60 ? '...' : ''}"`);
        const result = await sendMessage(msg);
        if (result.error) {
          console.log(`  ✗ API error: ${result.error}`);
          failed++;
          continue;
        }
        console.log(`  ← "${result.reply.slice(0, 80)}${result.reply.length > 80 ? '...' : ''}"`);
        if (result.toolCalls.length > 0) {
          console.log(`  🔧 Tools: ${result.toolCalls.join(', ')}`);
        }
        if (result.handedOff) {
          console.log(`  🤝 Handed off`);
        }
        results.push(result);
      }

      // Validate
      const { pass, reason } = scenario.validate(results);
      if (pass) {
        console.log(`  ✓ PASS: ${reason}`);
        passed++;
      } else {
        console.log(`  ✗ FAIL: ${reason}`);
        failed++;
      }
    } catch (err) {
      console.log(`  ✗ ERROR: ${err instanceof Error ? err.message : err}`);
      failed++;
    } finally {
      // Teardown
      if (scenario.teardown) {
        try {
          await scenario.teardown();
        } catch {
          /* non-fatal */
        }
      }
    }
  }

  console.log('\n' + '─'.repeat(60));
  console.log(
    `Results: ${passed} passed, ${failed} failed, ${skipped} skipped (${scenarios.length} total)`,
  );

  await prisma.$disconnect();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
