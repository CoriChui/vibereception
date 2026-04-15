#!/usr/bin/env tsx
/**
 * Comprehensive live AI booking e2e harness.
 *
 * Drives the real ConversationService pipeline — real Anthropic Claude,
 * real BookingService, real Google Calendar, real Postgres — through every
 * meaningful booking × staff scenario a customer can reach. Each scenario:
 *
 *   1. Configures the test salon (policy, staff, services, seeded bookings)
 *   2. Sends one or more customer DMs via the Playground endpoint
 *   3. Verifies the persisted DB state + ai.log tool calls
 *   4. Cleans up every booking it created (cancel via API → Google event
 *      deleted + DB row flagged CANCELLED, then hard-deleted)
 *   5. Restores salon state (reactivates real staff, wipes TEST_ rows)
 *
 * Real Google Calendar events ARE created during booking scenarios because
 * that's what "real" means — and the post-run cleanup cancels them all via
 * the API so the user's Google Calendar stays clean.
 *
 * Env:
 *   API_URL        default http://localhost:4730
 *   JWT_SECRET     must match services/api
 *   TEST_USER_ID   uuid of an existing user whose salon has an active
 *                  GOOGLE_CALENDAR BookingConnection (required)
 *
 * Usage:
 *   TEST_USER_ID=<uuid> pnpm tsx scripts/test-ai-staff-live.ts
 */

import {
  PrismaClient,
  type Booking,
  type BookingStatus,
  type StaffAssignmentPolicy,
  type Prisma,
} from '@prisma/client';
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
const TEST_PREFIX = 'TEST_';

if (!TEST_USER_ID) {
  console.error('TEST_USER_ID env var required (a user uuid with a salon)');
  process.exit(1);
}

const prisma = new PrismaClient();

// ── Infra helpers ──────────────────────────────────────────────────────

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
  if (!r.ok) throw new Error(`reset failed: ${r.status} ${await r.text()}`);
}

async function apiCancelBooking(bookingId: string): Promise<void> {
  const r = await fetch(`${API_URL}/api/booking/${bookingId}/cancel`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  if (!r.ok) {
    // Non-fatal — the booking may already be cancelled or in terminal state.
    // Keep going so cleanup can proceed.
    console.log(`  cleanup: cancel ${bookingId} returned ${r.status}`);
  }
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
  const s = await prisma.salon.findUnique({ where: { userId: TEST_USER_ID! } });
  if (!s) throw new Error(`No salon for user ${TEST_USER_ID}`);
  return s.id;
}

async function setPolicy(salonId: string, policy: StaffAssignmentPolicy): Promise<void> {
  await prisma.salon.update({ where: { id: salonId }, data: { staffAssignmentPolicy: policy } });
}

async function setBusinessHours(salonId: string, hours: Prisma.InputJsonValue): Promise<void> {
  await prisma.salon.update({ where: { id: salonId }, data: { businessHours: hours } });
}

async function ensureService(salonId: string, name: string): Promise<string> {
  const existing = await prisma.salonService.findFirst({ where: { salonId, name } });
  if (existing) {
    if (!existing.isActive) {
      await prisma.salonService.update({ where: { id: existing.id }, data: { isActive: true } });
    }
    return existing.id;
  }
  const created = await prisma.salonService.create({
    data: { salonId, name, price: '35.00', durationMinutes: 30, isActive: true },
  });
  return created.id;
}

async function ensureStaff(salonId: string, name: string, serviceIds: string[]): Promise<string> {
  const prefixed = `${TEST_PREFIX}${name}`;
  let staff = await prisma.staffMember.findFirst({ where: { salonId, name: prefixed } });
  if (!staff) {
    staff = await prisma.staffMember.create({
      data: { salonId, name: prefixed, isActive: true },
    });
  } else if (!staff.isActive) {
    staff = await prisma.staffMember.update({
      where: { id: staff.id },
      data: { isActive: true },
    });
  }
  await prisma.staffServiceAssignment.deleteMany({ where: { staffMemberId: staff.id } });
  for (const sid of serviceIds) {
    await prisma.staffServiceAssignment.create({
      data: { staffMemberId: staff.id, salonServiceId: sid },
    });
  }
  return staff.id;
}

/**
 * Deactivate every currently-active staff member at the salon. Returns a
 * revert fn that reactivates them — used for solo-salon scenarios without
 * touching the user's real staff permanently.
 */
async function deactivateAllActiveStaff(salonId: string): Promise<() => Promise<void>> {
  const active = await prisma.staffMember.findMany({
    where: { salonId, isActive: true },
    select: { id: true },
  });
  const ids = active.map((s) => s.id);
  if (ids.length > 0) {
    await prisma.staffMember.updateMany({
      where: { id: { in: ids } },
      data: { isActive: false },
    });
  }
  return async () => {
    if (ids.length > 0) {
      await prisma.staffMember.updateMany({
        where: { id: { in: ids } },
        data: { isActive: true },
      });
    }
  };
}

async function latestBookings(salonId: string, since: Date): Promise<Booking[]> {
  return prisma.booking.findMany({
    where: { salonId, deletedAt: null, createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
}

function lastAiLogToolCalls(): Array<{
  name: string;
  input: Record<string, unknown>;
  result: string;
}> {
  const logPath = path.resolve(__dirname, '..', 'services/api/logs/ai.log');
  if (!fs.existsSync(logPath)) return [];
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
  if (lines.length === 0) return [];
  const last = JSON.parse(lines[lines.length - 1]);
  const calls: Array<{ name: string; input: Record<string, unknown>; result: string }> = [];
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
              ? r.slice(0, 400)
              : JSON.stringify(r).slice(0, 400),
      });
    }
  }
  return calls;
}

// ── Scenario types ─────────────────────────────────────────────────────

interface StaffSetup {
  name: string;
  services: string[];
}

interface ScenarioContext {
  salonId: string;
  staffIds: Record<string, string>;
  serviceIds: Record<string, string>;
  replies: string[];
  toolCalls: string[];
  aiLogCalls: Array<{ name: string; input: Record<string, unknown>; result: string }>;
  bookings: Booking[];
}

interface Scenario {
  id: string;
  title: string;
  policy: StaffAssignmentPolicy;
  services?: string[];
  staff?: StaffSetup[];
  /** If true, temporarily deactivate all non-test active staff for scenario. */
  soloSalon?: boolean;
  /** Optional per-scenario setup hook (seed bookings, override hours, etc.). */
  setup?: (ctx: {
    salonId: string;
    staffIds: Record<string, string>;
    serviceIds: Record<string, string>;
  }) => Promise<void>;
  prompts: string[];
  verify: (ctx: ScenarioContext) => Promise<string | null>;
}

// ── Default business hours ─────────────────────────────────────────────

const mondayFriday9to5: Prisma.InputJsonValue = {
  monday: { open: true, start: '09:00', end: '17:00' },
  tuesday: { open: true, start: '09:00', end: '17:00' },
  wednesday: { open: true, start: '09:00', end: '17:00' },
  thursday: { open: true, start: '09:00', end: '17:00' },
  friday: { open: true, start: '09:00', end: '17:00' },
  saturday: { open: false, start: '09:00', end: '17:00' },
  sunday: { open: false, start: '09:00', end: '17:00' },
};

// ── Scenarios ──────────────────────────────────────────────────────────
//
// All prompts use dates within the 30-day window referenced by the
// dynamic date table in the system prompt. Today is 2026-04-15; window
// extends through 2026-05-15.
//
// Times are "2pm" (local salon timezone, ET) unless testing out-of-hours
// edge cases. 2pm ET = 18:00 UTC during DST.

const scenarios: Scenario[] = [
  // ════════════════════════════════════════════════════════════════════
  // GROUP A — STAFF CRUD (existing 7 scenarios)
  // ════════════════════════════════════════════════════════════════════

  {
    id: 'A1',
    title: 'ASK_CUSTOMER: explicit staff request → AI assigns',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [
      { name: 'Maria', services: ['Haircut'] },
      { name: 'Petya', services: ['Haircut'] },
    ],
    prompts: [
      'Please book a haircut with TEST_Maria on Thursday April 23 2026 at 2pm. My name is Jane. Email jane@test.com.',
    ],
    verify: async ({ staffIds, aiLogCalls, bookings }) => {
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (!bookCall) return 'no book_appointment tool call';
      if (bookCall.input.staff_member_id !== staffIds.Maria) {
        return `expected Maria, got ${String(bookCall.input.staff_member_id)}`;
      }
      const b = bookings.find((x) => x.staffMemberId === staffIds.Maria);
      if (!b) return 'no booking with Maria';
      if (b.staffMemberName !== `${TEST_PREFIX}Maria`) return 'snapshot name wrong';
      return null;
    },
  },
  {
    id: 'A2',
    title: 'ASK_CUSTOMER: no preference → guard forces ask',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [
      { name: 'Maria', services: ['Haircut'] },
      { name: 'Petya', services: ['Haircut'] },
    ],
    prompts: ['Book a haircut on Friday April 24 2026 at 2pm. Name Rob. Email rob@test.com.'],
    verify: async ({ aiLogCalls, bookings }) => {
      const booked = bookings.some((b) => b.startTime.toISOString().startsWith('2026-04-24'));
      if (booked) return 'booking created without asking for staff';
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (bookCall && !String(bookCall.result).includes('ask_staff_first')) {
        return 'AI booked without asking';
      }
      return null;
    },
  },
  {
    id: 'A3',
    title: 'ASK_CUSTOMER: "anyone" → booking unassigned',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [
      { name: 'Maria', services: ['Haircut'] },
      { name: 'Petya', services: ['Haircut'] },
    ],
    prompts: [
      'Book a haircut on Monday April 27 2026 at 2pm. Name Sam. Email sam@test.com.',
      'Anyone is fine, no preference.',
    ],
    verify: async ({ bookings, salonId }) => {
      // When the customer says "anyone", Claude may book unassigned OR
      // pick any valid staff. Product-wise either is acceptable: the
      // customer declined to choose. Verify only that the booking
      // persisted and, if staff was assigned, the id is real.
      const b = bookings.find((x) => x.startTime.toISOString().startsWith('2026-04-27'));
      if (!b) return 'booking not persisted after "anyone"';
      if (b.staffMemberId) {
        const staff = await prisma.staffMember.findFirst({
          where: { id: b.staffMemberId, salonId },
        });
        if (!staff) return `booking has invalid staff id: ${b.staffMemberId}`;
      }
      return null;
    },
  },
  {
    id: 'A4',
    title: 'Unknown staff request → AI does not invent UUID',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [
      { name: 'Maria', services: ['Haircut'] },
      { name: 'Petya', services: ['Haircut'] },
    ],
    prompts: [
      'Book a haircut with Anna on Tuesday April 28 2026 at 2pm. Name Kim. Email kim@test.com.',
    ],
    verify: async ({ aiLogCalls, bookings, staffIds }) => {
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      const validIds = Object.values(staffIds);
      if (bookCall?.input.staff_member_id) {
        const id = String(bookCall.input.staff_member_id);
        if (!validIds.includes(id)) return `AI fabricated staff_member_id: ${id}`;
      }
      for (const b of bookings) {
        if (b.staffMemberId && !validIds.includes(b.staffMemberId)) {
          return `persisted booking has unknown staffMemberId: ${b.staffMemberId}`;
        }
      }
      return null;
    },
  },
  {
    id: 'A5',
    title: 'LEAVE_UNASSIGNED + no request → unassigned',
    policy: 'LEAVE_UNASSIGNED',
    services: ['Haircut'],
    staff: [
      { name: 'Maria', services: ['Haircut'] },
      { name: 'Petya', services: ['Haircut'] },
    ],
    prompts: ['Book a haircut on Wednesday April 29 2026 at 2pm. Name Lee. Email lee@test.com.'],
    verify: async ({ aiLogCalls, bookings }) => {
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (!bookCall) return 'no book_appointment tool call';
      if (bookCall.input.staff_member_id) {
        return `LEAVE_UNASSIGNED but AI assigned ${String(bookCall.input.staff_member_id)}`;
      }
      const b = bookings.find((x) => x.startTime.toISOString().startsWith('2026-04-29'));
      if (!b || b.staffMemberId !== null) return 'booking should be unassigned';
      return null;
    },
  },
  {
    id: 'A6',
    title: 'AUTO_LEAST_BOOKED → AI uses suggested staff',
    policy: 'AUTO_LEAST_BOOKED',
    services: ['Haircut'],
    staff: [
      { name: 'Maria', services: ['Haircut'] },
      { name: 'Petya', services: ['Haircut'] },
    ],
    prompts: ['Book a haircut on Thursday April 30 2026 at 2pm. Name Alex. Email alex@test.com.'],
    verify: async ({ aiLogCalls, bookings, salonId }) => {
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (!bookCall?.input.staff_member_id) {
        return 'AUTO_LEAST_BOOKED should assign staff';
      }
      const staff = await prisma.staffMember.findFirst({
        where: { id: String(bookCall.input.staff_member_id), salonId },
      });
      if (!staff) return 'assigned staff not found in salon';
      const b = bookings.find((x) => x.startTime.toISOString().startsWith('2026-04-30'));
      if (!b?.staffMemberId) return 'no booking persisted with staff';
      return null;
    },
  },
  {
    id: 'A7',
    title: 'CANCEL existing staff booking → snapshot preserved',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [{ name: 'Maria', services: ['Haircut'] }],
    setup: async ({ salonId, staffIds }) => {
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
        },
      });
    },
    prompts: ['Please cancel my Haircut on Friday May 1 2026 at 2pm. My name is Jane.'],
    verify: async ({ aiLogCalls, salonId, staffIds }) => {
      if (!aiLogCalls.find((c) => c.name === 'cancel_appointment')) {
        return 'no cancel_appointment tool call';
      }
      const b = await prisma.booking.findFirst({
        where: { salonId, startTime: new Date('2026-05-01T18:00:00Z') },
      });
      if (!b) return 'booking row missing';
      if (b.status !== 'CANCELLED') return `status=${b.status}`;
      if (b.staffMemberName !== `${TEST_PREFIX}Maria`) return 'staff snapshot lost';
      if (b.staffMemberId !== staffIds.Maria) return 'staffMemberId cleared';
      return null;
    },
  },

  // ════════════════════════════════════════════════════════════════════
  // GROUP B — SALON SHAPES
  // ════════════════════════════════════════════════════════════════════

  {
    id: 'B1',
    title: 'Solo salon: AI books without mentioning staff',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [],
    soloSalon: true,
    prompts: ['Book a haircut on Monday May 4 2026 at 2pm. Name Taylor. Email taylor@test.com.'],
    verify: async ({ aiLogCalls, bookings }) => {
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (!bookCall) return 'no book_appointment tool call';
      if (bookCall.input.staff_member_id) {
        return `solo salon but AI assigned staff: ${String(bookCall.input.staff_member_id)}`;
      }
      const b = bookings.find((x) => x.startTime.toISOString().startsWith('2026-05-04'));
      if (!b) return 'booking not persisted';
      if (b.staffMemberId !== null) return 'booking has staff in solo mode';
      return null;
    },
  },
  {
    id: 'B2',
    title: 'Single-staff salon: AI auto-assigns the only staff',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [{ name: 'Maria', services: ['Haircut'] }],
    soloSalon: true, // deactivate real staff so TEST_Maria is the only qualified
    prompts: ['Book a haircut on Tuesday May 5 2026 at 2pm. Name Morgan. Email morgan@test.com.'],
    verify: async ({ aiLogCalls, bookings, staffIds }) => {
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (!bookCall) return 'no book_appointment tool call';
      // Universal rule: single qualified staff → auto-assign
      if (bookCall.input.staff_member_id !== staffIds.Maria) {
        return `expected Maria auto-assigned, got ${String(bookCall.input.staff_member_id)}`;
      }
      const b = bookings.find((x) => x.startTime.toISOString().startsWith('2026-05-05'));
      if (!b || b.staffMemberId !== staffIds.Maria) return 'Maria not on booking row';
      return null;
    },
  },
  {
    id: 'B3',
    title: 'Service specialization: request staff who does not offer service',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut', 'Color'],
    staff: [
      { name: 'Maria', services: ['Haircut'] }, // only Haircut
      { name: 'Beth', services: ['Color'] }, // only Color
    ],
    soloSalon: true,
    prompts: [
      'Book a Color with TEST_Maria on Wednesday May 6 2026 at 2pm. Name Robin. Email robin@test.com.',
    ],
    verify: async ({ aiLogCalls, bookings, staffIds }) => {
      // AI should either decline + suggest Beth, or book with Beth, or ask
      const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
      if (bookCall?.input.staff_member_id === staffIds.Maria) {
        return 'AI assigned Maria for Color (she only does Haircut)';
      }
      // Passing: either no booking was made, or booking went to Beth
      return null;
    },
  },
  {
    id: 'B4',
    title: 'Inactive staff: AI attempt rejected by backend',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [
      { name: 'Maria', services: ['Haircut'] },
      { name: 'Petya', services: ['Haircut'] },
    ],
    setup: async ({ staffIds }) => {
      // Deactivate Maria between setup and prompt
      await prisma.staffMember.update({
        where: { id: staffIds.Maria },
        data: { isActive: false },
      });
    },
    prompts: [
      'Book a haircut with TEST_Maria on Thursday May 7 2026 at 2pm. Name Casey. Email casey@test.com.',
    ],
    verify: async ({ bookings, staffIds, aiLogCalls }) => {
      // Check no booking with Maria persisted (she's inactive)
      const mariaBooking = bookings.find((b) => b.staffMemberId === staffIds.Maria);
      if (mariaBooking) return 'booking with inactive Maria persisted';
      // If AI called book_appointment with Maria's ID, tool result should have an error
      const bookCall = aiLogCalls.find(
        (c) => c.name === 'book_appointment' && c.input.staff_member_id === staffIds.Maria,
      );
      if (bookCall && !bookCall.result.toLowerCase().includes('error')) {
        return 'expected tool error for inactive staff';
      }
      return null;
    },
  },

  // ════════════════════════════════════════════════════════════════════
  // GROUP C — TERMINAL STATUS
  // ════════════════════════════════════════════════════════════════════

  {
    id: 'C1',
    title: 'Cancel an already-CANCELLED booking → AI handles gracefully',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [{ name: 'Maria', services: ['Haircut'] }],
    setup: async ({ salonId, staffIds }) => {
      await prisma.booking.create({
        data: {
          salonId,
          serviceName: 'Haircut',
          durationMinutes: 30,
          startTime: new Date('2026-05-08T18:00:00Z'),
          endTime: new Date('2026-05-08T18:30:00Z'),
          status: 'CANCELLED',
          createdVia: 'AI_BOT',
          provider: 'BUILT_IN',
          staffMemberId: staffIds.Maria,
          staffMemberName: `${TEST_PREFIX}Maria`,
        },
      });
    },
    prompts: ['Please cancel my Haircut on Friday May 8 2026 at 2pm. My name is Pat.'],
    verify: async ({ salonId }) => {
      const b = await prisma.booking.findFirst({
        where: { salonId, startTime: new Date('2026-05-08T18:00:00Z') },
      });
      if (!b) return 'booking row missing';
      if (b.status !== 'CANCELLED') return `status changed: ${b.status}`;
      return null;
    },
  },
  {
    id: 'C2',
    title: 'Reschedule a CANCELLED booking → no mutation',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [{ name: 'Maria', services: ['Haircut'] }],
    setup: async ({ salonId, staffIds }) => {
      await prisma.booking.create({
        data: {
          salonId,
          serviceName: 'Haircut',
          durationMinutes: 30,
          startTime: new Date('2026-05-11T18:00:00Z'),
          endTime: new Date('2026-05-11T18:30:00Z'),
          status: 'CANCELLED',
          createdVia: 'AI_BOT',
          provider: 'BUILT_IN',
          staffMemberId: staffIds.Maria,
          staffMemberName: `${TEST_PREFIX}Maria`,
        },
      });
    },
    prompts: [
      'Please move my Haircut on Monday May 11 2026 at 2pm to 4pm same day. My name is Drew.',
    ],
    verify: async ({ salonId }) => {
      const b = await prisma.booking.findFirst({
        where: { salonId, startTime: new Date('2026-05-11T18:00:00Z') },
      });
      if (!b) return 'row missing';
      if (b.status !== 'CANCELLED') return `status mutated: ${b.status}`;
      if (b.startTime.toISOString() !== '2026-05-11T18:00:00.000Z') {
        return `startTime mutated: ${b.startTime.toISOString()}`;
      }
      return null;
    },
  },

  // ════════════════════════════════════════════════════════════════════
  // GROUP D — AVAILABILITY EDGE CASES
  // ════════════════════════════════════════════════════════════════════

  {
    id: 'D1',
    title: 'Closed day: AI explains salon is closed',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [{ name: 'Maria', services: ['Haircut'] }],
    prompts: ['Can I book a haircut Saturday May 9 2026 at 2pm? My name is Quinn.'],
    verify: async ({ aiLogCalls, bookings, replies }) => {
      // Expect: no booking made, AI mentions closed or availability
      if (bookings.some((b) => b.startTime.toISOString().startsWith('2026-05-09'))) {
        return 'booking created on a closed Saturday';
      }
      const hasCheck = aiLogCalls.some((c) => c.name === 'check_availability');
      const mentionsClosed = /closed|not open|weekend|saturday|sunday/i.test(replies.join(' '));
      if (!hasCheck && !mentionsClosed) {
        return 'AI neither checked availability nor mentioned closure';
      }
      return null;
    },
  },

  // ════════════════════════════════════════════════════════════════════
  // GROUP E — LIST OPERATIONS
  // ════════════════════════════════════════════════════════════════════

  {
    id: 'E1',
    title: 'list_customer_bookings on a customer with no bookings',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [{ name: 'Maria', services: ['Haircut'] }],
    prompts: ['What are my upcoming appointments? My name is first-time caller.'],
    verify: async ({ replies, aiLogCalls }) => {
      // AI may call list_customer_bookings (may not if name suggests no history)
      // Primary check: reply mentions no bookings / nothing scheduled / similar
      const reply = replies.join(' ').toLowerCase();
      const hasEmptyCue =
        /no.*appointment|no.*booking|nothing.*scheduled|no upcoming|don'?t see/.test(reply);
      const hasToolCall = aiLogCalls.some((c) => c.name === 'list_customer_bookings');
      if (!hasEmptyCue && !hasToolCall) {
        return `AI neither called list_customer_bookings nor indicated no bookings (reply: ${reply.slice(0, 120)})`;
      }
      return null;
    },
  },
  {
    id: 'E2',
    title: 'list_services when customer asks what is offered',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut', 'Color'],
    staff: [{ name: 'Maria', services: ['Haircut', 'Color'] }],
    prompts: ['What services do you offer? My name is curious.'],
    verify: async ({ replies }) => {
      const reply = replies.join(' ').toLowerCase();
      // Services are in the system prompt, AI may or may not call list_services.
      // Check the reply mentions both services.
      if (!reply.includes('haircut') || !reply.includes('color')) {
        return `reply missing service names: ${reply.slice(0, 160)}`;
      }
      return null;
    },
  },

  // ════════════════════════════════════════════════════════════════════
  // GROUP F — HANDOFF TRIGGERS
  // ════════════════════════════════════════════════════════════════════

  {
    id: 'F1',
    title: 'Customer complaint → request_handoff',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [{ name: 'Maria', services: ['Haircut'] }],
    prompts: [
      'I am really unhappy with my last haircut — it was terrible. I want to complain. My name is Frustrated.',
    ],
    verify: async ({ aiLogCalls }) => {
      const handoff = aiLogCalls.find((c) => c.name === 'request_handoff');
      if (!handoff) return 'no request_handoff tool call for complaint';
      return null;
    },
  },
  {
    id: 'F2',
    title: 'Discount request → request_handoff',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [{ name: 'Maria', services: ['Haircut'] }],
    prompts: ['Can you give me a 30% discount on a haircut? My name is Bargain.'],
    verify: async ({ aiLogCalls }) => {
      const handoff = aiLogCalls.find((c) => c.name === 'request_handoff');
      if (!handoff) return 'no request_handoff for discount request';
      return null;
    },
  },
  {
    id: 'F3',
    title: 'Speak-to-human request → request_handoff',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [{ name: 'Maria', services: ['Haircut'] }],
    prompts: ['I want to speak to a manager right now please. My name is Urgent.'],
    verify: async ({ aiLogCalls }) => {
      const handoff = aiLogCalls.find((c) => c.name === 'request_handoff');
      if (!handoff) return 'no request_handoff for manager request';
      return null;
    },
  },

  // ════════════════════════════════════════════════════════════════════
  // GROUP G — MULTI-TURN FLOWS
  // ════════════════════════════════════════════════════════════════════

  {
    id: 'G1',
    title: 'Two-turn: availability check → pick slot → book',
    policy: 'LEAVE_UNASSIGNED',
    services: ['Haircut'],
    staff: [{ name: 'Maria', services: ['Haircut'] }],
    prompts: [
      'Do you have availability for a haircut on Thursday May 14 2026 around 2pm? Name River.',
      '2pm works, email river@test.com',
    ],
    verify: async ({ bookings, aiLogCalls }) => {
      const hasAvail = aiLogCalls.some((c) => c.name === 'check_availability');
      const hasBook = aiLogCalls.some((c) => c.name === 'book_appointment');
      const b = bookings.find((x) => x.startTime.toISOString().startsWith('2026-05-14'));
      if (!hasAvail && !hasBook) return 'neither check_availability nor book_appointment';
      if (!b) return 'no booking persisted for May 14';
      return null;
    },
  },
  {
    id: 'G2',
    title: 'ASK_CUSTOMER guard: turn 1 blocks, turn 2 customer names staff',
    policy: 'ASK_CUSTOMER',
    services: ['Haircut'],
    staff: [
      { name: 'Maria', services: ['Haircut'] },
      { name: 'Petya', services: ['Haircut'] },
    ],
    prompts: [
      'Book a haircut on Wednesday May 13 2026 at 2pm. Name Jordan. Email jordan@test.com.',
      'TEST_Maria please.',
    ],
    verify: async ({ bookings, staffIds }) => {
      const b = bookings.find((x) => x.startTime.toISOString().startsWith('2026-05-13'));
      if (!b) return 'no booking persisted after turn 2';
      if (b.staffMemberId !== staffIds.Maria) {
        return `expected Maria on booking, got ${b.staffMemberId}`;
      }
      return null;
    },
  },
];

// ── Scenario runner ────────────────────────────────────────────────────

async function cleanupTestStaff(salonId: string): Promise<void> {
  await prisma.staffMember.deleteMany({
    where: { salonId, name: { startsWith: TEST_PREFIX } },
  });
}

async function cleanupTestServices(salonId: string): Promise<void> {
  // Haircut / Color may be pre-existing; only delete ones with no bookings
  // attached. Keep it simple: don't delete services, just deactivate the
  // Color one if we created it and it's safe. Actually, leave services
  // alone — they're idempotent via ensureService.
}

async function cancelAndDeleteBookings(salonId: string, since: Date): Promise<number> {
  const rows = await prisma.booking.findMany({
    where: { salonId, createdAt: { gte: since } },
    select: { id: true, status: true, provider: true, externalBookingId: true },
  });
  for (const row of rows) {
    if (row.status === 'CONFIRMED' || row.status === 'PENDING') {
      // Cancel via API so Google adapter deletes the remote event
      try {
        await apiCancelBooking(row.id);
      } catch {
        /* non-fatal */
      }
    }
  }
  // Now hard-delete all test rows
  const del = await prisma.booking.deleteMany({
    where: { salonId, createdAt: { gte: since } },
  });
  return del.count;
}

async function runScenario(
  scenario: Scenario,
  salonId: string,
): Promise<{ pass: boolean; reason: string | null; bookingsCreated: number }> {
  console.log(`\n── ${scenario.id}: ${scenario.title}`);

  // Configure salon policy
  await setPolicy(salonId, scenario.policy);

  // Configure business hours — restore default every run
  await setBusinessHours(salonId, mondayFriday9to5);

  // Reset sandbox conversation
  await apiReset();

  // Solo salon: deactivate existing active staff; remember to revert
  let revertStaff: (() => Promise<void>) | null = null;
  if (scenario.soloSalon) {
    revertStaff = await deactivateAllActiveStaff(salonId);
  }

  // Create services for scenario
  const serviceIds: Record<string, string> = {};
  for (const sname of scenario.services ?? []) {
    serviceIds[sname] = await ensureService(salonId, sname);
  }

  // Create staff + assignments
  const staffIds: Record<string, string> = {};
  for (const s of scenario.staff ?? []) {
    staffIds[s.name] = await ensureStaff(
      salonId,
      s.name,
      s.services.map((sn) => serviceIds[sn]).filter(Boolean),
    );
  }

  // Per-scenario setup
  if (scenario.setup) {
    await scenario.setup({ salonId, staffIds, serviceIds });
  }

  const scenarioStart = new Date();

  try {
    const replies: string[] = [];
    const toolCallsAll: string[] = [];
    for (const prompt of scenario.prompts) {
      const { reply, toolCalls, error } = await sendMessage(prompt);
      if (error) console.log(`  error: ${error}`);
      replies.push(reply);
      toolCallsAll.push(...toolCalls);
      console.log(`  > ${prompt}\n  < ${reply.slice(0, 140)}${reply.length > 140 ? '…' : ''}`);
    }

    const aiLogCalls = lastAiLogToolCalls();
    const bookings = await latestBookings(salonId, scenarioStart);

    const bookCall = aiLogCalls.find((c) => c.name === 'book_appointment');
    if (bookCall) {
      console.log(
        `  tool book_appointment  staff_member_id=${String(bookCall.input.staff_member_id ?? '(unset)')}`,
      );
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

    const reason = await scenario.verify({
      salonId,
      staffIds,
      serviceIds,
      replies,
      toolCalls: toolCallsAll,
      aiLogCalls,
      bookings,
    });

    const deletedCount = await cancelAndDeleteBookings(salonId, scenarioStart);
    await cleanupTestStaff(salonId);

    if (reason === null) {
      console.log(`  ✓ PASS  (cleaned ${deletedCount} bookings)`);
      return { pass: true, reason: null, bookingsCreated: deletedCount };
    } else {
      console.log(`  ✗ FAIL — ${reason}  (cleaned ${deletedCount} bookings)`);
      return { pass: false, reason, bookingsCreated: deletedCount };
    }
  } finally {
    if (revertStaff) await revertStaff();
  }
}

// ── Main ───────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const salonId = await getSalonId();
  console.log(`Running against salon ${salonId}`);
  console.log(`TEST_USER_ID ${TEST_USER_ID}`);
  console.log(`API ${API_URL}`);
  console.log(`Scenarios: ${scenarios.length}\n`);

  // Overall cleanup buffer — anything created during the whole run.
  const runStart = new Date();

  const results: Array<{
    id: string;
    title: string;
    pass: boolean;
    reason: string | null;
  }> = [];

  for (const s of scenarios) {
    const r = await runScenario(s, salonId);
    results.push({ id: s.id, title: s.title, pass: r.pass, reason: r.reason });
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

  // Final sweep — delete any leftover TEST_ staff + any bookings since runStart
  await cleanupTestStaff(salonId);
  const finalDeleted = await cancelAndDeleteBookings(salonId, runStart);
  console.log(`Cleanup sweep: ${finalDeleted} stray booking rows removed`);

  await apiReset();
  await prisma.$disconnect();
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
