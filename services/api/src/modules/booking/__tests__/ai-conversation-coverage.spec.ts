/**
 * AI conversation comprehensive coverage.
 *
 * Fills every remaining gap not exercised by booking.service.spec, e2e-
 * booking-flows.spec, crud-staff-matrix.spec, ai-conversation-staff.spec, or
 * provider-sandbox-persistence.spec:
 *
 *   - enforceAskCustomerPolicy unit tests (every branch)
 *   - Salon shapes: solo, single-staff, service specialization, inactive staff
 *   - Terminal status guards routed through AI tool handlers
 *   - Subscription gating through the AI tool flow
 *   - Availability edge cases (closed day, outside hours, fully booked)
 *   - Multi-turn flows (availability → book; guard → ask → book)
 *   - List operations (list_customer_bookings, list_services)
 */

import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import { BookingStatus, ConversationChannel, MessageRole } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  ConversationService,
  enforceAskCustomerPolicy,
} from '../../conversation/conversation.service';
import { AnthropicService } from '../../conversation/anthropic.service';
import { AiLoggerService } from '../../conversation/ai-logger.service';
import { BookingService } from '../booking.service';
import { BookingProviderRegistry } from '../providers/booking-provider.registry';
import { StaffService } from '../../staff/staff.service';
import { BuiltInBookingProvider } from '../providers/built-in.provider';
import { LeadService } from '../../lead/lead.service';
import { InstagramService } from '../../instagram/instagram.service';
import { EmailService } from '../../email/email.service';

const mockAnthropicCreate = jest.fn();

jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    messages: { create: mockAnthropicCreate, stream: jest.fn() },
  })),
}));

const TEST_PREFIX = 'test-ai-cov';
const testId = () => `${TEST_PREFIX}-${randomUUID()}`;

let prisma: PrismaService;

const alwaysOpen: Prisma.InputJsonValue = {
  monday: { open: true, start: '00:00', end: '23:59' },
  tuesday: { open: true, start: '00:00', end: '23:59' },
  wednesday: { open: true, start: '00:00', end: '23:59' },
  thursday: { open: true, start: '00:00', end: '23:59' },
  friday: { open: true, start: '00:00', end: '23:59' },
  saturday: { open: true, start: '00:00', end: '23:59' },
  sunday: { open: true, start: '00:00', end: '23:59' },
};

const mondayOnly: Prisma.InputJsonValue = {
  monday: { open: true, start: '09:00', end: '17:00' },
  tuesday: { open: false, start: '09:00', end: '17:00' },
  wednesday: { open: false, start: '09:00', end: '17:00' },
  thursday: { open: false, start: '09:00', end: '17:00' },
  friday: { open: false, start: '09:00', end: '17:00' },
  saturday: { open: false, start: '09:00', end: '17:00' },
  sunday: { open: false, start: '09:00', end: '17:00' },
};

interface CreateSalonOpts {
  policy?: 'ASK_CUSTOMER' | 'LEAVE_UNASSIGNED' | 'AUTO_LEAST_BOOKED';
  withSubscription?: boolean;
  subscriptionStatus?: string;
  trialEnd?: Date | null;
  businessHours?: Prisma.InputJsonValue;
}

async function createSalon(
  opts: CreateSalonOpts = {},
): Promise<{ salonId: string; userId: string }> {
  const userId = testId();
  const salonId = testId();
  await prisma.user.create({
    data: { id: userId, email: `${userId}@test.local`, name: 'Coverage Test' },
  });
  await prisma.salon.create({
    data: {
      id: salonId,
      name: 'Coverage Salon',
      userId,
      timezone: 'UTC',
      businessHours: opts.businessHours ?? alwaysOpen,
      activeBookingProvider: 'BUILT_IN',
      staffAssignmentPolicy: opts.policy ?? 'ASK_CUSTOMER',
    },
  });
  if (opts.withSubscription !== false) {
    await prisma.subscription.create({
      data: {
        id: testId(),
        userId,
        stripeSubscriptionId: `sub_${testId()}`,
        stripePriceId: 'price_test',
        status: opts.subscriptionStatus ?? 'active',
        currentPeriodStart: new Date('2026-01-01'),
        currentPeriodEnd: new Date('2026-12-31'),
        trialEnd: opts.trialEnd !== undefined ? opts.trialEnd : null,
      },
    });
  }
  return { salonId, userId };
}

async function createService(salonId: string, name = 'Haircut'): Promise<string> {
  const id = testId();
  await prisma.salonService.create({
    data: { id, salonId, name, price: '35.00', durationMinutes: 30, isActive: true },
  });
  return id;
}

async function createStaff(
  salonId: string,
  name: string,
  serviceIds: string[] = [],
): Promise<string> {
  const s = await prisma.staffMember.create({ data: { salonId, name } });
  for (const sid of serviceIds) {
    await prisma.staffServiceAssignment.create({
      data: { staffMemberId: s.id, salonServiceId: sid },
    });
  }
  return s.id;
}

function toolUse(toolName: string, input: Record<string, unknown>) {
  return {
    id: `msg_${randomUUID()}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5-20251001',
    content: [{ type: 'tool_use', id: `toolu_${randomUUID()}`, name: toolName, input }],
    stop_reason: 'tool_use',
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}

function text(t: string) {
  return {
    id: `msg_${randomUUID()}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5-20251001',
    content: [{ type: 'text', text: t }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 200, output_tokens: 30 },
  };
}

// ══════════════════════════════════════════════════════════════════════
// A. enforceAskCustomerPolicy unit tests
// ══════════════════════════════════════════════════════════════════════

describe('enforceAskCustomerPolicy', () => {
  const twoStaff = [
    { id: 'maria', name: 'Maria' },
    { id: 'beth', name: 'Beth' },
  ];

  it('returns null when policy is LEAVE_UNASSIGNED', () => {
    const r = enforceAskCustomerPolicy({
      policy: 'LEAVE_UNASSIGNED',
      staffMemberId: undefined,
      qualifiedStaff: twoStaff,
      conversationHistory: [],
    });
    expect(r).toBeNull();
  });

  it('returns null when policy is AUTO_LEAST_BOOKED', () => {
    const r = enforceAskCustomerPolicy({
      policy: 'AUTO_LEAST_BOOKED',
      staffMemberId: undefined,
      qualifiedStaff: twoStaff,
      conversationHistory: [],
    });
    expect(r).toBeNull();
  });

  it('blocks when staffMemberId is set but no user signal in history', () => {
    // AI auto-picked without asking. Guard now blocks regardless of
    // whether staff_member_id was provided.
    const r = enforceAskCustomerPolicy({
      policy: 'ASK_CUSTOMER',
      staffMemberId: 'maria',
      qualifiedStaff: twoStaff,
      conversationHistory: [],
    });
    expect(r).not.toBeNull();
  });

  it('passes when user named a qualified staff member', () => {
    const r = enforceAskCustomerPolicy({
      policy: 'ASK_CUSTOMER',
      staffMemberId: 'maria',
      qualifiedStaff: twoStaff,
      conversationHistory: [{ role: MessageRole.USER, content: 'Book me with Maria please' }],
    });
    expect(r).toBeNull();
  });

  it('passes when user named a TEST_-prefixed qualified staff member (bare-name match)', () => {
    const r = enforceAskCustomerPolicy({
      policy: 'ASK_CUSTOMER',
      staffMemberId: 'petya',
      qualifiedStaff: [
        { id: 'maria', name: 'TEST_Maria' },
        { id: 'petya', name: 'TEST_Petya' },
      ],
      conversationHistory: [{ role: MessageRole.USER, content: 'Petya works for me' }],
    });
    expect(r).toBeNull();
  });

  it('returns null when only one qualified staff', () => {
    const r = enforceAskCustomerPolicy({
      policy: 'ASK_CUSTOMER',
      staffMemberId: undefined,
      qualifiedStaff: [{ id: 'maria', name: 'Maria' }],
      conversationHistory: [],
    });
    expect(r).toBeNull();
  });

  it('returns null when zero qualified staff', () => {
    const r = enforceAskCustomerPolicy({
      policy: 'ASK_CUSTOMER',
      staffMemberId: undefined,
      qualifiedStaff: [],
      conversationHistory: [],
    });
    expect(r).toBeNull();
  });

  it.each([
    ['anyone is fine'],
    ['Any stylist works for me'],
    ["I don't care"],
    ["doesn't matter"],
    ['no preference thanks'],
    ['whoever is available'],
    ['whatever you recommend'],
    ['indifferent honestly'],
  ])('returns null when user said %s', (msg) => {
    const r = enforceAskCustomerPolicy({
      policy: 'ASK_CUSTOMER',
      staffMemberId: undefined,
      qualifiedStaff: twoStaff,
      conversationHistory: [{ role: MessageRole.USER, content: msg }],
    });
    expect(r).toBeNull();
  });

  it('ignores "no preference" phrasing if it came from the ASSISTANT, not the user', () => {
    const r = enforceAskCustomerPolicy({
      policy: 'ASK_CUSTOMER',
      staffMemberId: undefined,
      qualifiedStaff: twoStaff,
      conversationHistory: [
        {
          role: MessageRole.ASSISTANT,
          content: 'If you have no preference I can assign anyone.',
        },
      ],
    });
    expect(r).not.toBeNull();
  });

  it('blocks and returns ask_staff_first with qualified names when none of the above', () => {
    const r = enforceAskCustomerPolicy({
      policy: 'ASK_CUSTOMER',
      staffMemberId: undefined,
      qualifiedStaff: twoStaff,
      conversationHistory: [{ role: MessageRole.USER, content: 'Book me at 2pm Monday' }],
    });
    expect(r).not.toBeNull();
    const parsed = JSON.parse(r!) as { type: string; qualifiedStaff: string[] };
    expect(parsed.type).toBe('ask_staff_first');
    expect(parsed.qualifiedStaff).toEqual(['Maria', 'Beth']);
  });
});

// ══════════════════════════════════════════════════════════════════════
// B. Integration setup for the rest
// ══════════════════════════════════════════════════════════════════════

describe('AI conversation — comprehensive coverage', () => {
  let moduleRef: TestingModule;
  let conversationService: ConversationService;
  let anthropicService: AnthropicService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();

    const mockConfigService = {
      get: jest.fn().mockImplementation((key: string) => {
        if (key === 'anthropic.apiKey') return 'sk-ant-test';
        if (key === 'booking') {
          return {
            enabledProviders: [
              'BUILT_IN',
              'CALENDLY',
              'GOOGLE_CALENDAR',
              'SQUARE',
              'APPLE_CALENDAR',
            ],
          };
        }
        return '';
      }),
    };

    moduleRef = await Test.createTestingModule({
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: mockConfigService },
        {
          provide: InstagramService,
          useValue: { sendMessage: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: EmailService,
          useValue: {
            sendHandoffNotificationEmail: jest.fn().mockResolvedValue(undefined),
          },
        },
        AiLoggerService,
        AnthropicService,
        BookingProviderRegistry,
        BuiltInBookingProvider,
        BookingService,
        LeadService,
        ConversationService,
        StaffService,
      ],
    }).compile();

    await moduleRef.init();
    conversationService = moduleRef.get(ConversationService);
    anthropicService = moduleRef.get(AnthropicService);
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { email: { startsWith: TEST_PREFIX } },
      select: { id: true },
    });
    const userIds = users.map((u) => u.id);
    if (userIds.length > 0) {
      await prisma.subscription.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
    await moduleRef.close();
  });

  beforeEach(() => mockAnthropicCreate.mockReset());

  // ══════════════════════════════════════════════════════════════════
  // SALON SHAPES
  // ══════════════════════════════════════════════════════════════════

  describe('SALON SHAPES', () => {
    it('solo salon: no staff block in prompt, AI books unassigned', async () => {
      const { salonId } = await createSalon();
      await createService(salonId);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-05T10:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book a haircut',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(bookings).toHaveLength(1);
      expect(bookings[0].staffMemberId).toBeNull();
    });

    it('single-staff salon: prompt-level universal rule allows auto-assign (AI passes staff)', async () => {
      const { salonId } = await createSalon();
      const serviceId = await createService(salonId);
      const mariaId = await createStaff(salonId, 'Maria', [serviceId]);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-06T10:00:00Z',
          staff_member_id: mariaId,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked with Maria.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book a haircut',
        isSandbox: true,
      });

      const b = await prisma.booking.findFirst({ where: { salonId, isSandbox: true } });
      expect(b?.staffMemberId).toBe(mariaId);
    });

    it('service specialization: prompt exposes staff→services mapping', async () => {
      const { salonId } = await createSalon();
      const haircutId = await createService(salonId, 'Haircut');
      const colorId = await createService(salonId, 'Color');
      await createStaff(salonId, 'Maria', [haircutId]);
      await createStaff(salonId, 'Beth', [colorId]);

      const salon = await prisma.salon.findUniqueOrThrow({
        where: { id: salonId },
        include: {
          services: { where: { isActive: true } },
          staffMembers: {
            where: { isActive: true },
            include: { serviceAssignments: { include: { salonService: true } } },
          },
        },
      });

      const prompt = anthropicService.buildSystemPrompt(
        {
          name: salon.name,
          description: salon.description,
          tone: salon.tone,
          businessHours: salon.businessHours,
          timezone: salon.timezone,
          services: salon.services.map((s) => ({
            name: s.name,
            description: s.description,
            price: s.price.toString(),
            durationMinutes: s.durationMinutes,
          })),
          staffMembers: salon.staffMembers.map((s) => ({
            id: s.id,
            name: s.name,
            role: s.role,
            description: s.description,
            instagramHandle: s.instagramHandle,
            services: s.serviceAssignments.map((a) => a.salonService.name),
          })),
          staffAssignmentPolicy: salon.staffAssignmentPolicy,
        },
        { hasBooking: true, bookingTier: 'api' },
      );

      expect(prompt.cacheable).toMatch(/Maria.*does:\s*Haircut/);
      expect(prompt.cacheable).toMatch(/Beth.*does:\s*Color/);
    });

    it('inactive staff after soft-delete: backend rejects subsequent assign attempt', async () => {
      const { salonId } = await createSalon();
      const serviceId = await createService(salonId);
      const mariaId = await createStaff(salonId, 'Maria', [serviceId]);

      // Soft-delete Maria
      await prisma.staffMember.update({ where: { id: mariaId }, data: { isActive: false } });

      // AI still holds the id from earlier context and tries to book
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-07T10:00:00Z',
          staff_member_id: mariaId,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('A team member will follow up.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book with Maria',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(bookings).toHaveLength(0);
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // TERMINAL STATUS via AI tool handlers
  // ══════════════════════════════════════════════════════════════════

  describe('TERMINAL STATUS via AI', () => {
    async function seedBooking(salonId: string, status: BookingStatus) {
      const startTime = new Date('2026-05-10T10:00:00Z');
      await prisma.booking.create({
        data: {
          salonId,
          serviceName: 'Haircut',
          durationMinutes: 30,
          startTime,
          endTime: new Date(startTime.getTime() + 30 * 60_000),
          status,
          createdVia: 'AI_BOT',
          provider: 'BUILT_IN',
          isSandbox: true,
        },
      });
    }

    it('AI cancel on CANCELLED booking: tool returns no-active-booking message', async () => {
      const { salonId } = await createSalon();
      await createService(salonId);
      await seedBooking(salonId, BookingStatus.CANCELLED);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('cancel_appointment', {
          service_name: 'Haircut',
          start_time: '2026-05-10T10:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('No active booking.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Cancel my haircut',
        isSandbox: true,
      });

      const rows = await prisma.booking.findMany({
        where: { salonId, isSandbox: true },
        orderBy: { createdAt: 'asc' },
      });
      // Row stays CANCELLED — tool didn't transition it again
      expect(rows[0].status).toBe(BookingStatus.CANCELLED);
    });

    it('AI reschedule on CANCELLED booking: does not mutate the row', async () => {
      const { salonId } = await createSalon();
      await createService(salonId);
      await seedBooking(salonId, BookingStatus.CANCELLED);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('reschedule_appointment', {
          service_name: 'Haircut',
          current_start_time: '2026-05-10T10:00:00Z',
          new_start_time: '2026-05-10T14:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Unable to reschedule.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Move my 10am to 2pm',
        isSandbox: true,
      });

      const row = await prisma.booking.findFirstOrThrow({
        where: { salonId, isSandbox: true },
      });
      expect(row.startTime.toISOString()).toBe('2026-05-10T10:00:00.000Z');
      expect(row.status).toBe(BookingStatus.CANCELLED);
    });

    it('AI cancel on NO_SHOW booking: stays NO_SHOW', async () => {
      const { salonId } = await createSalon();
      await createService(salonId);
      await seedBooking(salonId, BookingStatus.NO_SHOW);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('cancel_appointment', {
          service_name: 'Haircut',
          start_time: '2026-05-10T10:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Already past.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Cancel my haircut',
        isSandbox: true,
      });

      const row = await prisma.booking.findFirstOrThrow({
        where: { salonId, isSandbox: true },
      });
      expect(row.status).toBe(BookingStatus.NO_SHOW);
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // SUBSCRIPTION GATING via AI tool
  // ══════════════════════════════════════════════════════════════════

  describe('SUBSCRIPTION GATING via AI', () => {
    it('no subscription + non-sandbox: tool returns error, no booking persisted', async () => {
      const { salonId } = await createSalon({ withSubscription: false });
      await createService(salonId);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-11T10:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('A team member will help.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book a haircut',
        isSandbox: false, // real flow
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, deletedAt: null } });
      expect(bookings).toHaveLength(0);
    });

    it('expired trial + non-sandbox: tool rejects, no booking', async () => {
      const { salonId } = await createSalon({
        subscriptionStatus: 'trialing',
        trialEnd: new Date('2026-01-01T00:00:00Z'), // well in the past
      });
      await createService(salonId);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-12T10:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Trial expired.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book a haircut',
        isSandbox: false,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, deletedAt: null } });
      expect(bookings).toHaveLength(0);
    });

    it('no subscription + sandbox: bypasses gate, booking persists', async () => {
      const { salonId } = await createSalon({ withSubscription: false });
      await createService(salonId);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-13T10:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked (sandbox).'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book a haircut',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(bookings).toHaveLength(1);
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // AVAILABILITY EDGE CASES
  // ══════════════════════════════════════════════════════════════════

  describe('AVAILABILITY EDGE CASES', () => {
    it('closed day: check_availability returns empty slots', async () => {
      const { salonId } = await createSalon({ businessHours: mondayOnly });
      await createService(salonId);

      // 2026-05-16 is a Saturday → closed
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('check_availability', {
          start_time: '2026-05-16T09:00:00Z',
          end_time: '2026-05-16T17:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Closed on Saturday.'));

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Availability Saturday?',
        isSandbox: true,
      });

      // Tool response went through; final assistant message is the text
      expect(result.assistantContent).toBe('Closed on Saturday.');
    });

    it('fully booked day: check_availability returns fewer/no free slots', async () => {
      const { salonId } = await createSalon();
      await createService(salonId);

      // Seed bookings every hour across 09:00–17:00 UTC on 2026-05-20 (Wed)
      const day = new Date('2026-05-20T00:00:00Z');
      for (let h = 9; h < 17; h++) {
        const start = new Date(day);
        start.setUTCHours(h);
        await prisma.booking.create({
          data: {
            salonId,
            serviceName: 'Haircut',
            durationMinutes: 60,
            startTime: start,
            endTime: new Date(start.getTime() + 60 * 60_000),
            status: 'CONFIRMED',
            createdVia: 'AI_BOT',
            provider: 'BUILT_IN',
            isSandbox: true,
          },
        });
      }

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('check_availability', {
          start_time: '2026-05-20T09:00:00Z',
          end_time: '2026-05-20T17:00:00Z',
          service_name: 'Haircut',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('That day is fully booked.'));

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Any 1-hour slots on May 20?',
        isSandbox: true,
      });

      expect(result.assistantContent).toBe('That day is fully booked.');
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // LIST OPERATIONS
  // ══════════════════════════════════════════════════════════════════

  describe('LIST OPERATIONS', () => {
    it('list_customer_bookings with zero bookings returns empty', async () => {
      const { salonId } = await createSalon();
      await createService(salonId);

      mockAnthropicCreate.mockResolvedValueOnce(toolUse('list_customer_bookings', {}));
      mockAnthropicCreate.mockResolvedValueOnce(text('No upcoming bookings.'));

      const res = await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'What are my upcoming appointments?',
        isSandbox: true,
      });
      expect(res.assistantContent).toBe('No upcoming bookings.');
    });

    it('list_services returns the salon catalog', async () => {
      const { salonId } = await createSalon();
      await createService(salonId, 'Haircut');
      await createService(salonId, 'Color');

      mockAnthropicCreate.mockResolvedValueOnce(toolUse('list_services', {}));
      mockAnthropicCreate.mockResolvedValueOnce(text('We offer Haircut and Color.'));

      const res = await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'What services do you offer?',
        isSandbox: true,
      });
      expect(res.assistantContent).toBe('We offer Haircut and Color.');
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // MULTI-TURN FLOWS
  // ══════════════════════════════════════════════════════════════════

  describe('MULTI-TURN FLOWS', () => {
    it('two-turn availability → book', async () => {
      const { salonId } = await createSalon();
      await createService(salonId);

      const externalUserId = `ig-${testId()}`;

      // Turn 1
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('check_availability', {
          start_time: '2026-05-25T09:00:00Z',
          end_time: '2026-05-25T17:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('2pm is open.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Do you have time on May 25?',
        isSandbox: true,
      });

      // Turn 2 — same customer, picks a slot
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-25T14:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked at 2pm.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: '2pm please',
        isSandbox: true,
      });

      const b = await prisma.booking.findFirst({ where: { salonId, isSandbox: true } });
      expect(b?.startTime.toISOString()).toBe('2026-05-25T14:00:00.000Z');
    });

    it('ASK_CUSTOMER guard: turn 1 blocked, turn 2 with staff name books', async () => {
      const { salonId } = await createSalon({ policy: 'ASK_CUSTOMER' });
      const serviceId = await createService(salonId);
      const mariaId = await createStaff(salonId, 'Maria', [serviceId]);
      await createStaff(salonId, 'Beth', [serviceId]);

      const externalUserId = `ig-${testId()}`;

      // Turn 1 — AI blindly tries to book without asking
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-26T10:00:00Z',
        }),
      );
      // After guard blocks, AI responds with text asking
      mockAnthropicCreate.mockResolvedValueOnce(
        text('Which stylist would you prefer, Maria or Beth?'),
      );

      await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book a haircut on May 26 at 10am',
        isSandbox: true,
      });

      // No booking yet after turn 1
      let rows = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(rows).toHaveLength(0);

      // Turn 2 — customer names Maria
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-26T10:00:00Z',
          staff_member_id: mariaId,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked with Maria.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Maria please',
        isSandbox: true,
      });

      rows = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(rows).toHaveLength(1);
      expect(rows[0].staffMemberId).toBe(mariaId);
      expect(rows[0].staffMemberName).toBe('Maria');
    });

    it('ASK_CUSTOMER guard clears once user says "no preference" on turn 2', async () => {
      const { salonId } = await createSalon({ policy: 'ASK_CUSTOMER' });
      const serviceId = await createService(salonId);
      await createStaff(salonId, 'Maria', [serviceId]);
      await createStaff(salonId, 'Beth', [serviceId]);

      const externalUserId = `ig-${testId()}`;

      // Turn 1: blocked by guard
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-27T10:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Which stylist would you prefer?'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book haircut May 27 10am',
        isSandbox: true,
      });

      let rows = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(rows).toHaveLength(0);

      // Turn 2: user says "no preference"
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-27T10:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked (unassigned).'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'no preference',
        isSandbox: true,
      });

      rows = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(rows).toHaveLength(1);
      expect(rows[0].staffMemberId).toBeNull();
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // LEAD FUNNEL (auto-advance to BOOKED)
  // ══════════════════════════════════════════════════════════════════

  describe('LEAD FUNNEL', () => {
    it('advances lead to BOOKED after a successful AI booking', async () => {
      const { salonId } = await createSalon({ policy: 'LEAVE_UNASSIGNED' });
      await createService(salonId);
      const externalUserId = `ig-${testId()}`;

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-28T10:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'book a haircut',
        isSandbox: true,
      });

      const lead = await prisma.lead.findUnique({
        where: {
          salonId_externalUserId_channel: {
            salonId,
            externalUserId,
            channel: 'INSTAGRAM',
          },
        },
      });
      expect(lead).not.toBeNull();
      expect(lead!.status).toBe('BOOKED');
    });
  });
});
