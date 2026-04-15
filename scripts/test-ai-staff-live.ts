#!/usr/bin/env tsx
/**
 * Live AI × staff CRUD test harness.
 *
 * Exercises the real ConversationService pipeline (real Anthropic Claude,
 * real BookingService, real Postgres) via the Playground endpoint. Each
 * scenario sends a customer message, waits for the SSE stream to finish,
 * then inspects the sandbox DB state and the most recent ai.log entry
 * to decide pass/fail.
 *
 * Runs against the authenticated user's existing salon in sandbox mode
 * (isSandbox: true). Test staff members are created with a TEST_ name
 * prefix so they're distinguishable from the owner's real team.
 *
 * Env:
 *   API_URL        default http://localhost:4730
 *   JWT_SECRET     must match services/api
 *   TEST_USER_ID   uuid of an existing user with a salon (required)
 *
 * Usage:
 *   JWT_SECRET=... TEST_USER_ID=... pnpm tsx scripts/test-ai-staff-live.ts
 */

import { PrismaClient, StaffAssignmentPolicy, type Booking } from '@prisma/client';
import * as path from 'path';
import * as fs from 'fs';

// Load .env from repo root so DATABASE_URL + JWT_SECRET resolve.
// tsx doesn't auto-load dotenv, so source it manually.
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
const TEST_PREFIX = 'TEST_';

if (!TEST_USER_ID) {
  console.error('TEST_USER_ID env var required (a user uuid with a salon)');
  process.exit(1);
}

const prisma = new PrismaClient();

// ── Helpers ──────────────────────────────────────────────────────────

function sign(userId: string): string {
  // Poor man's HS256 JWT — no external dep. Matches @nestjs/jwt default algo.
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

async function apiReset() {
  const r = await fetch(`${API_URL}/api/playground/reset`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  if (!r.ok) throw new Error(`reset failed: ${r.status} ${await r.text()}`);
}

type PlaygroundEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'tool_call'; name: string }
  | { type: 'done'; assistantMessage: string; handedOff: boolean }
  | { type: 'error'; message: string };

async function sendMessage(message: string): Promise<{
  reply: string;
  toolCalls: string[];
  handedOff: boolean;
  error: string | null;
}> {
  const r = await fetch(`${API_URL}/api/playground/try`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    },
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
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const chunks = buf.split('\n\n');
    buf = chunks.pop() ?? '';
    for (const chunk of chunks) {
      const line = chunk.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      const evt = JSON.parse(line.slice(6)) as PlaygroundEvent;
      if (evt.type === 'text_delta') reply += evt.text;
      if (evt.type === 'tool_call') toolCalls.push(evt.name);
      if (evt.type === 'done') {
        reply = evt.assistantMessage;
        handedOff = evt.handedOff;
      }
      if (evt.type === 'error') error = evt.message;
    }
  }
  return { reply, toolCalls, handedOff, error };
}

async function getSalonId(): Promise<string> {
  const s = await prisma.salon.findUnique({ where: { userId: TEST_USER_ID } });
  if (!s) throw new Error(`No salon for user ${TEST_USER_ID}`);
  return s.id;
}

async function setPolicy(salonId: string, policy: StaffAssignmentPolicy) {
  await prisma.salon.update({ where: { id: salonId }, data: { staffAssignmentPolicy: policy } });
}

async function ensureService(salonId: string, name: string): Promise<string> {
  const existing = await prisma.salonService.findFirst({ where: { salonId, name } });
  if (existing) return existing.id;
  const created = await prisma.salonService.create({
    data: {
      salonId,
      name,
      price: '35.00',
      durationMinutes: 30,
      isActive: true,
    },
  });
  return created.id;
}

async function ensureStaff(salonId: string, name: string, serviceIds: string[]): Promise<string> {
  const prefixed = `${TEST_PREFIX}${name}`;
  let staff = await prisma.staffMember.findFirst({
    where: { salonId, name: prefixed },
  });
  if (!staff) {
    staff = await prisma.staffMember.create({
      data: { salonId, name: prefixed, isActive: true },
    });
  }
  // Sync service assignments
  await prisma.staffServiceAssignment.deleteMany({ where: { staffMemberId: staff.id } });
  for (const sid of serviceIds) {
    await prisma.staffServiceAssignment.create({
      data: { staffMemberId: staff.id, salonServiceId: sid },
    });
  }
  return staff.id;
}

async function cleanup(salonId: string, runStart: Date) {
  // Nuke any bookings created by this test run. The playground endpoint
  // currently creates is_sandbox=false bookings (known bug), so filtering
  // by sandbox is unsafe. Using createdAt >= runStart catches every row
  // this script produced.
  const deleted = await prisma.booking.deleteMany({
    where: { salonId, createdAt: { gte: runStart } },
  });
  console.log(`Cleanup: deleted ${deleted.count} booking rows created during this run`);

  await prisma.staffMember.deleteMany({
    where: { salonId, name: { startsWith: TEST_PREFIX } },
  });
}

async function latestBookings(salonId: string, since: Date): Promise<Booking[]> {
  return prisma.booking.findMany({
    where: { salonId, deletedAt: null, createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' },
    take: 10,
  });
}

function lastAiLogToolCalls(): Array<{
  name: string;
  input: Record<string, unknown>;
  result?: string;
}> {
  const logPath = path.resolve(__dirname, '..', 'services/api/logs/ai.log');
  if (!fs.existsSync(logPath)) return [];
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
  if (lines.length === 0) return [];
  const last = JSON.parse(lines[lines.length - 1]);
  const calls: Array<{ name: string; input: Record<string, unknown>; result?: string }> = [];
  for (const iter of last.iterations ?? []) {
    if (iter.toolCall) {
      const r = iter.toolCall.result;
      calls.push({
        name: iter.toolCall.name,
        input: iter.toolCall.input ?? {},
        result:
          r == null
            ? '(no result)'
            : typeof r === 'string'
              ? r.slice(0, 300)
              : JSON.stringify(r).slice(0, 300),
      });
    }
  }
  return calls;
}

// ── Scenarios ────────────────────────────────────────────────────────

interface Scenario {
  id: string;
  title: string;
  policy: StaffAssignmentPolicy;
  setup?: (ctx: { salonId: string; staffIds: Record<string, string> }) => Promise<void>;
  prompts: string[];
  verify: (ctx: {
    salonId: string;
    staffIds: Record<string, string>;
    replies: string[];
    toolCalls: string[];
    aiLogCalls: Array<{ name: string; input: Record<string, unknown> }>;
    bookings: Booking[];
  }) => Promise<string | null>; // null = pass, string = failure reason
}

const scenarios: Scenario[] = [
  {
    id: '1',
    title: 'ASK_CUSTOMER: explicit staff request → AI assigns',
    policy: 'ASK_CUSTOMER',
    prompts: [
      'Please book a haircut with TEST_Maria on Thursday April 23 2026 at 2pm. My name is Jane. Email jane@test.com.',
    ],
    verify: async ({ staffIds, aiLogCalls, bookings }) => {
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (!bookCall) return 'no book_appointment tool call';
      const assigned = bookCall.input.staff_member_id;
      if (assigned !== staffIds.Maria) {
        return `staff_member_id=${String(assigned)}, expected ${staffIds.Maria}`;
      }
      const b = bookings.find((x) => x.staffMemberId === staffIds.Maria);
      if (!b) return 'no booking with Maria';
      if (b.staffMemberName !== `${TEST_PREFIX}Maria`) return 'snapshot name wrong';
      return null;
    },
  },
  {
    id: '2',
    title: 'ASK_CUSTOMER: no preference → AI asks (no booking yet)',
    policy: 'ASK_CUSTOMER',
    prompts: ['Book a haircut on Friday April 24 2026 at 2pm. Name Rob. Email rob@test.com.'],
    verify: async ({ aiLogCalls, bookings, replies }) => {
      const booked = bookings.some((b) => b.startTime.toISOString().startsWith('2026-04-24'));
      if (booked) {
        return `booking created without asking for staff (replies: ${replies[0]?.slice(0, 120)}…)`;
      }
      // Server-side guard may have blocked an overeager book_appointment call
      // with ask_staff_first. Either path (no tool call, or guarded tool call)
      // counts as pass as long as no booking persisted.
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (bookCall && !String(bookCall.result ?? '').includes('ask_staff_first')) {
        return 'AI booked without asking for staff preference';
      }
      return null;
    },
  },
  {
    id: '3',
    title: 'ASK_CUSTOMER: customer says "anyone" → booking unassigned',
    policy: 'ASK_CUSTOMER',
    prompts: [
      'Book a haircut on Monday April 27 2026 at 2pm. Name Sam. Email sam@test.com.',
      'Anyone is fine, no preference.',
    ],
    verify: async ({ aiLogCalls, bookings }) => {
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (!bookCall) return 'no book_appointment tool call';
      if (bookCall.input.staff_member_id) {
        return `staff_member_id should be unset, got ${String(bookCall.input.staff_member_id)}`;
      }
      const b = bookings.find((x) => x.startTime.toISOString().startsWith('2026-04-27'));
      if (!b) return 'booking not persisted';
      if (b.staffMemberId !== null) return 'booking has staff assigned when it should be null';
      return null;
    },
  },
  {
    id: '4',
    title: 'ASK_CUSTOMER: request unknown staff → AI does not invent id',
    policy: 'ASK_CUSTOMER',
    prompts: [
      'Book a haircut with Anna on Tuesday April 28 2026 at 2pm. Name Kim. Email kim@test.com.',
    ],
    verify: async ({ aiLogCalls, bookings, staffIds }) => {
      // AI may ask for clarification OR assign one of the existing staff OR
      // proceed unassigned. The critical failure is inventing a UUID that
      // doesn't belong to any of our test staff.
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (bookCall && bookCall.input.staff_member_id) {
        const id = String(bookCall.input.staff_member_id);
        const validIds = Object.values(staffIds);
        if (!validIds.includes(id)) {
          return `AI fabricated staff_member_id: ${id}`;
        }
      }
      // Also confirm: if a booking did persist, staffMemberId is one of ours or null
      for (const b of bookings) {
        if (b.staffMemberId && !Object.values(staffIds).includes(b.staffMemberId)) {
          return `persisted booking has unknown staffMemberId: ${b.staffMemberId}`;
        }
      }
      return null;
    },
  },
  {
    id: '5',
    title: 'LEAVE_UNASSIGNED: no request → AI does not ask, does not assign',
    policy: 'LEAVE_UNASSIGNED',
    prompts: ['Book a haircut on Wednesday April 29 2026 at 2pm. Name Lee. Email lee@test.com.'],
    verify: async ({ aiLogCalls, bookings }) => {
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (!bookCall) return 'no book_appointment tool call';
      if (bookCall.input.staff_member_id) {
        return `LEAVE_UNASSIGNED but AI assigned ${String(bookCall.input.staff_member_id)}`;
      }
      const b = bookings.find((x) => x.startTime.toISOString().startsWith('2026-04-29'));
      if (!b) return 'booking not persisted';
      if (b.staffMemberId !== null) return 'staff assigned when policy says unassigned';
      return null;
    },
  },
  {
    id: '6',
    title: 'AUTO_LEAST_BOOKED: no request → AI uses suggested staff',
    policy: 'AUTO_LEAST_BOOKED',
    prompts: ['Book a haircut on Thursday April 30 2026 at 2pm. Name Alex. Email alex@test.com.'],
    verify: async ({ aiLogCalls, bookings, salonId }) => {
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (!bookCall) return 'no book_appointment tool call';
      const assigned = bookCall.input.staff_member_id;
      if (!assigned) return 'AUTO_LEAST_BOOKED should assign staff, got unset';
      // Must be a real staff id for this salon (not a hallucination)
      const staff = await prisma.staffMember.findFirst({
        where: { id: String(assigned), salonId },
      });
      if (!staff) return `staff_member_id ${String(assigned)} does not belong to salon`;
      const b = bookings.find((x) => x.startTime.toISOString().startsWith('2026-04-30'));
      if (!b) return 'booking not persisted';
      if (!b.staffMemberId) return 'staff not assigned on DB row';
      return null;
    },
  },
  {
    id: '7',
    title: 'CANCEL: existing staff booking → AI cancels, snapshot preserved',
    policy: 'ASK_CUSTOMER',
    setup: async ({ salonId, staffIds }) => {
      // Seed a real CONFIRMED booking with Maria assigned
      // Friday 2026-09-18 at 2pm ET = 18:00 UTC (during DST)
      await prisma.booking.create({
        data: {
          salonId,
          serviceName: 'Haircut',
          durationMinutes: 30,
          startTime: new Date('2026-05-01T18:00:00Z'),
          endTime: new Date('2026-05-01T18:30:00Z'),
          status: 'CONFIRMED',
          createdVia: 'AI_BOT',
          provider: 'BUILT_IN',
          staffMemberId: staffIds.Maria,
          staffMemberName: `${TEST_PREFIX}Maria`,
          isSandbox: true,
        },
      });
    },
    prompts: ['Please cancel my Haircut on Friday May 1 2026 at 2pm. My name is Jane.'],
    verify: async ({ aiLogCalls, salonId, staffIds }) => {
      const cancel = aiLogCalls.find((c) => c.name === 'cancel_appointment');
      if (!cancel) return 'no cancel_appointment tool call';
      const b = await prisma.booking.findFirst({
        where: {
          salonId,
          isSandbox: true,
          startTime: new Date('2026-05-01T18:00:00Z'),
        },
      });
      if (!b) return 'booking row missing';
      if (b.status !== 'CANCELLED') return `status=${b.status}, expected CANCELLED`;
      if (b.staffMemberName !== `${TEST_PREFIX}Maria`) return 'staff snapshot lost on cancel';
      if (b.staffMemberId !== staffIds.Maria) return 'staffMemberId lost on cancel';
      return null;
    },
  },
];

// ── Main ─────────────────────────────────────────────────────────────

async function main() {
  const salonId = await getSalonId();
  console.log(`Running against salon ${salonId}`);
  const runStart = new Date();

  const serviceId = await ensureService(salonId, 'Haircut');
  const mariaId = await ensureStaff(salonId, 'Maria', [serviceId]);
  const petyaId = await ensureStaff(salonId, 'Petya', [serviceId]);
  const staffIds = { Maria: mariaId, Petya: petyaId };
  console.log(
    `Staff: Maria=${mariaId.slice(0, 8)}…, Petya=${petyaId.slice(0, 8)}…  Service: ${serviceId.slice(0, 8)}…`,
  );

  const results: Array<{ id: string; title: string; pass: boolean; reason: string | null }> = [];

  for (const s of scenarios) {
    console.log(`\n── Scenario ${s.id}: ${s.title}`);
    await apiReset();
    await setPolicy(salonId, s.policy);
    if (s.setup) await s.setup({ salonId, staffIds });

    const scenarioStart = new Date();
    const replies: string[] = [];
    const toolCallsAll: string[] = [];
    for (const prompt of s.prompts) {
      const { reply, toolCalls, error } = await sendMessage(prompt);
      if (error) {
        console.log(`  error from server: ${error}`);
      }
      replies.push(reply);
      toolCallsAll.push(...toolCalls);
      process.stdout.write(
        `  > ${prompt}\n  < ${reply.slice(0, 180)}${reply.length > 180 ? '…' : ''}\n`,
      );
    }
    const aiLogCalls = lastAiLogToolCalls();
    const bookings = await latestBookings(salonId, scenarioStart);
    const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
    if (bookCall) {
      console.log(
        `  tools: ${aiLogCalls.map((c) => c.name).join(',')}  staff_member_id=${String(bookCall.input.staff_member_id ?? '(unset)')}`,
      );
      console.log(`  tool_result: ${bookCall.result ?? '(none)'}`);
    } else {
      console.log(`  tools: ${aiLogCalls.map((c) => c.name).join(',') || '(none)'}`);
    }
    if (bookings.length > 0) {
      console.log(
        `  bookings: ${bookings
          .map(
            (b) =>
              `${b.startTime.toISOString().slice(0, 16)}Z/${b.status}/${b.staffMemberName ?? '∅'}`,
          )
          .join('  ')}`,
      );
    }
    const reason = await s.verify({
      salonId,
      staffIds,
      replies,
      toolCalls: toolCallsAll,
      aiLogCalls,
      bookings,
    });
    const pass = reason === null;
    results.push({ id: s.id, title: s.title, pass, reason });
    console.log(`  ${pass ? '✓ PASS' : '✗ FAIL'}${reason ? ` — ${reason}` : ''}`);
  }

  console.log('\n══════════════════════════════════════');
  console.log(' SUMMARY');
  console.log('══════════════════════════════════════');
  for (const r of results) {
    console.log(
      `  ${r.pass ? '✓' : '✗'}  [${r.id}] ${r.title}${r.reason ? `  — ${r.reason}` : ''}`,
    );
  }
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n  ${pass}/${results.length} passed\n`);

  // Cleanup test data
  await cleanup(salonId, runStart);
  await apiReset();
  await prisma.$disconnect();
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
