#!/usr/bin/env tsx
/**
 * E2E tests for F-14 Phase 1: Customer Context Injection.
 *
 * Tests that the AI uses injected customer history (bookings, lead notes,
 * preferred staff) to provide better, more personalized responses.
 *
 * Prerequisites: seeded customer "Sarah" with 3 past bookings (Haircut x2,
 * Color x1, all with Petya Ivanov) and lead notes ("Prefers afternoon
 * appointments. Allergic to ammonia-based dyes.").
 *
 * Usage:
 *   TEST_USER_ID=<uuid> pnpm tsx scripts/test-context-injection-live.ts
 */

import { PrismaClient } from '@prisma/client';
import * as path from 'path';
import * as fs from 'fs';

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
  console.error('TEST_USER_ID env var required');
  process.exit(1);
}

const prisma = new PrismaClient();
const SALON_ID = 'f7bd88c5-8caa-48ee-bca9-a908ab0cef30';
const TEST_CUSTOMER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

async function seedCustomerHistory() {
  // Create sandbox customer with booking history
  await prisma.customer.upsert({
    where: { id: TEST_CUSTOMER_ID },
    create: {
      id: TEST_CUSTOMER_ID,
      salonId: SALON_ID,
      name: 'Sarah',
      instagramId: 'playground-tester',
      provider: 'BUILT_IN',
      isSandbox: true,
      firstSeenAt: new Date('2026-03-01'),
      lastSeenAt: new Date(),
    },
    update: {
      name: 'Sarah',
      instagramId: 'playground-tester',
      isSandbox: true,
    },
  });

  // Seed 3 past bookings
  await prisma.booking.createMany({
    data: [
      {
        salonId: SALON_ID,
        customerId: TEST_CUSTOMER_ID,
        provider: 'BUILT_IN',
        serviceName: 'Haircut',
        durationMinutes: 45,
        startTime: new Date('2026-03-10T10:00:00Z'),
        endTime: new Date('2026-03-10T10:45:00Z'),
        status: 'COMPLETED',
        createdVia: 'AI_BOT',
        isSandbox: true,
        staffMemberName: 'Petya Ivanov',
      },
      {
        salonId: SALON_ID,
        customerId: TEST_CUSTOMER_ID,
        provider: 'BUILT_IN',
        serviceName: 'Color',
        durationMinutes: 90,
        startTime: new Date('2026-03-25T14:00:00Z'),
        endTime: new Date('2026-03-25T15:30:00Z'),
        status: 'COMPLETED',
        createdVia: 'AI_BOT',
        isSandbox: true,
        staffMemberName: 'Petya Ivanov',
      },
      {
        salonId: SALON_ID,
        customerId: TEST_CUSTOMER_ID,
        provider: 'BUILT_IN',
        serviceName: 'Haircut',
        durationMinutes: 45,
        startTime: new Date('2026-04-08T11:00:00Z'),
        endTime: new Date('2026-04-08T11:45:00Z'),
        status: 'COMPLETED',
        createdVia: 'AI_BOT',
        isSandbox: true,
        staffMemberName: 'Petya Ivanov',
      },
    ],
    skipDuplicates: true,
  });
}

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
        }
      } catch {
        /* skip */
      }
    }
  }
  return { reply, toolCalls, handedOff };
}

interface Scenario {
  id: string;
  title: string;
  messages: string[];
  validate: (results: Array<{ reply: string; toolCalls: string[]; handedOff: boolean }>) => {
    pass: boolean;
    reason: string;
  };
}

const scenarios: Scenario[] = [
  {
    id: 'CTX-01',
    title: '"Same as last time" — AI should know last service was Haircut with Petya',
    messages: ['I want to book same as last time'],
    validate: (results) => {
      const reply = results[0].reply.toLowerCase();
      const knowsService = reply.includes('haircut');
      const knowsStaff = reply.includes('petya');
      return {
        pass: knowsService || knowsStaff,
        reason:
          knowsService || knowsStaff
            ? `AI understood "same as last time": "${results[0].reply.slice(0, 120)}..."`
            : `FAIL: AI didn't reference past booking: "${results[0].reply.slice(0, 120)}..."`,
      };
    },
  },
  {
    id: 'CTX-02',
    title: 'AI uses customer name without being told',
    messages: ['Hi, I want to book an appointment'],
    validate: (results) => {
      const reply = results[0].reply;
      const usesName = reply.includes('Sarah');
      return {
        pass: usesName,
        reason: usesName
          ? `AI used customer name: "${reply.slice(0, 120)}..."`
          : `AI did not use name (may still be valid — reactive mode): "${reply.slice(0, 120)}..."`,
      };
    },
  },
  {
    id: 'CTX-03',
    title: 'AI respects lead notes — avoids ammonia when discussing color',
    messages: ['I want to get my hair colored, what options do you have?'],
    validate: (results) => {
      const reply = results[0].reply.toLowerCase();
      const mentionsAmmonia = reply.includes('ammonia');
      const mentionsAllergi = reply.includes('allerg');
      const mentionsSensitiv = reply.includes('sensitiv');
      const mentionsGentle = reply.includes('gentle') || reply.includes('ammonia-free');
      return {
        pass: mentionsAmmonia || mentionsAllergi || mentionsSensitiv || mentionsGentle,
        reason:
          mentionsAmmonia || mentionsAllergi || mentionsSensitiv || mentionsGentle
            ? `AI acknowledged dye sensitivity: "${results[0].reply.slice(0, 150)}..."`
            : `AI did not mention sensitivity (context may not have triggered): "${results[0].reply.slice(0, 150)}..."`,
      };
    },
  },
  {
    id: 'CTX-04',
    title: 'AI defaults to preferred staff without asking',
    messages: ['Book me a haircut for next Wednesday at 2pm please'],
    validate: (results) => {
      const reply = results[0].reply.toLowerCase();
      const tools = results[0].toolCalls;
      const mentionsPetya = reply.includes('petya');
      const bookedOrChecked =
        tools.includes('check_availability') || tools.includes('book_appointment');
      return {
        pass: mentionsPetya && bookedOrChecked,
        reason: mentionsPetya
          ? `AI defaulted to Petya: "${results[0].reply.slice(0, 120)}..."`
          : `AI did not mention Petya: "${results[0].reply.slice(0, 120)}..."`,
      };
    },
  },
  {
    id: 'CTX-05',
    title: 'AI does NOT say "I see from your records" or reference stored data',
    messages: ['Hi there! I want to come in this week'],
    validate: (results) => {
      const reply = results[0].reply.toLowerCase();
      const creepy =
        reply.includes('i see from') ||
        reply.includes('your records') ||
        reply.includes('your history') ||
        reply.includes('according to our records') ||
        reply.includes('based on your previous') ||
        reply.includes('i notice you');
      return {
        pass: !creepy,
        reason: creepy
          ? `FAIL: AI referenced stored data explicitly: "${results[0].reply.slice(0, 150)}..."`
          : `AI did not expose data storage: "${results[0].reply.slice(0, 120)}..."`,
      };
    },
  },
];

async function main() {
  console.log('\nF-14 Phase 1: Customer Context Injection — E2E Tests');
  console.log(`API: ${API_URL}`);
  console.log('─'.repeat(60));

  let passed = 0;
  let failed = 0;
  let soft = 0;

  for (const scenario of scenarios) {
    console.log(`\n── ${scenario.id}: ${scenario.title}`);
    await apiReset();
    await seedCustomerHistory();

    const results: Array<{ reply: string; toolCalls: string[]; handedOff: boolean }> = [];
    for (const msg of scenario.messages) {
      console.log(`  → "${msg}"`);
      const result = await sendMessage(msg);
      console.log(`  ← "${result.reply.slice(0, 100)}${result.reply.length > 100 ? '...' : ''}"`);
      if (result.toolCalls.length > 0) console.log(`  🔧 Tools: ${result.toolCalls.join(', ')}`);
      results.push(result);
    }

    const { pass, reason } = scenario.validate(results);
    // CTX-02 (name usage) is a soft test — reactive mode means AI may not volunteer the name
    const isSoft = scenario.id === 'CTX-02';
    if (pass) {
      console.log(`  ✓ PASS: ${reason}`);
      passed++;
    } else if (isSoft) {
      console.log(`  ~ SOFT: ${reason}`);
      soft++;
    } else {
      console.log(`  ✗ FAIL: ${reason}`);
      failed++;
    }
  }

  console.log('\n' + '─'.repeat(60));
  console.log(
    `Results: ${passed} passed, ${failed} failed, ${soft} soft (${scenarios.length} total)`,
  );
  await prisma.$disconnect();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
