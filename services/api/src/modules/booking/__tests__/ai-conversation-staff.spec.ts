/**
 * AI conversation × staff CRUD.
 *
 * End-to-end: customer DM → processInboundMessage → AnthropicService
 * (mocked at SDK level) → tool dispatch → BookingService with staff
 * assertions → real DB.
 *
 * Covers the staff dimension explicitly:
 *  - Create with staff (valid, invalid, inactive, cross-salon)
 *  - Reschedule with staff change
 *  - Cancel staff-assigned booking
 *  - Solo salon (zero staff) — unchanged behavior
 *  - Policy variants surface in the system prompt
 */

import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import { BookingStatus, ConversationChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { ConversationService } from '../../conversation/conversation.service';
import { AnthropicService } from '../../conversation/anthropic.service';
import { AiLoggerService } from '../../conversation/ai-logger.service';
import { BookingService } from '../booking.service';
import { BookingProviderRegistry } from '../providers/booking-provider.registry';
import { StaffService } from '../../staff/staff.service';
import { BuiltInBookingProvider } from '../providers/built-in.provider';
import { LeadService } from '../../lead/lead.service';
import { InstagramService } from '../../instagram/instagram.service';
import { EmailService } from '../../email/email.service';

// Shared Anthropic SDK mock with the e2e file. Because both specs declare
// the same jest.mock, the module cache entries override cleanly per file.
const mockAnthropicCreate = jest.fn();

jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    messages: { create: mockAnthropicCreate, stream: jest.fn() },
  })),
}));

const TEST_PREFIX = 'test-ai-staff';
const testId = () => `${TEST_PREFIX}-${randomUUID()}`;

let prisma: PrismaService;

const alwaysOpen = {
  monday: { open: true, start: '00:00', end: '23:59' },
  tuesday: { open: true, start: '00:00', end: '23:59' },
  wednesday: { open: true, start: '00:00', end: '23:59' },
  thursday: { open: true, start: '00:00', end: '23:59' },
  friday: { open: true, start: '00:00', end: '23:59' },
  saturday: { open: true, start: '00:00', end: '23:59' },
  sunday: { open: true, start: '00:00', end: '23:59' },
} satisfies Prisma.InputJsonValue;

async function createSalon(opts?: {
  policy?: 'ASK_CUSTOMER' | 'LEAVE_UNASSIGNED' | 'AUTO_LEAST_BOOKED';
}): Promise<{ salonId: string; userId: string }> {
  const userId = testId();
  const salonId = testId();
  await prisma.user.create({
    data: { id: userId, email: `${userId}@test.local`, name: 'AI Staff Test' },
  });
  await prisma.salon.create({
    data: {
      id: salonId,
      name: 'AI Staff Salon',
      userId,
      timezone: 'UTC',
      businessHours: alwaysOpen,
      activeBookingProvider: 'BUILT_IN',
      staffAssignmentPolicy: opts?.policy ?? 'ASK_CUSTOMER',
    },
  });
  await prisma.subscription.create({
    data: {
      id: testId(),
      userId,
      stripeSubscriptionId: `sub_${testId()}`,
      stripePriceId: 'price_test',
      status: 'active',
      currentPeriodStart: new Date('2026-01-01'),
      currentPeriodEnd: new Date('2026-12-31'),
    },
  });
  return { salonId, userId };
}

async function createServiceAndAssignStaff(
  salonId: string,
  serviceName: string,
  staffNames: string[],
): Promise<{ serviceId: string; staffIds: Record<string, string> }> {
  const serviceId = testId();
  await prisma.salonService.create({
    data: {
      id: serviceId,
      salonId,
      name: serviceName,
      price: '35.00',
      durationMinutes: 30,
      isActive: true,
    },
  });
  const staffIds: Record<string, string> = {};
  for (const name of staffNames) {
    const s = await prisma.staffMember.create({ data: { salonId, name } });
    await prisma.staffServiceAssignment.create({
      data: { staffMemberId: s.id, salonServiceId: serviceId },
    });
    staffIds[name] = s.id;
  }
  return { serviceId, staffIds };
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

describe('AI conversation × staff CRUD', () => {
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
          useValue: { sendHandoffNotificationEmail: jest.fn().mockResolvedValue(undefined) },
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
    // Subscriptions have no ON DELETE CASCADE from User; clear them first.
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

  beforeEach(() => {
    mockAnthropicCreate.mockReset();
  });

  // ══════════════════════════════════════════════════════════════════
  // CREATE — with staff
  // ══════════════════════════════════════════════════════════════════

  describe('CREATE with staff', () => {
    it('AI assigns qualified staff → booking created with staff snapshot', async () => {
      const { salonId } = await createSalon();
      const { staffIds } = await createServiceAndAssignStaff(salonId, 'Haircut', ['Maria']);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-10T10:00:00Z',
          customer_name: 'Jane',
          staff_member_id: staffIds.Maria,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked with Maria.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book me with Maria at 10am May 10',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(bookings).toHaveLength(1);
      expect(bookings[0].staffMemberId).toBe(staffIds.Maria);
      expect(bookings[0].staffMemberName).toBe('Maria');
      expect(bookings[0].status).toBe(BookingStatus.CONFIRMED);
    });

    it('AI hallucinates a staff UUID → booking rejected, returns handoff', async () => {
      const { salonId } = await createSalon();
      await createServiceAndAssignStaff(salonId, 'Haircut', ['Maria']);
      const fakeStaffId = randomUUID();

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-11T10:00:00Z',
          staff_member_id: fakeStaffId,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Let me have a team member follow up.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book at 10am May 11',
        isSandbox: true,
      });

      // No booking was created (staff validation failed, error caught + returned as handoff by tool handler)
      const bookings = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(bookings).toHaveLength(0);
    });

    it('AI assigns cross-salon staff → booking rejected', async () => {
      const { salonId: a } = await createSalon();
      const { salonId: b } = await createSalon();
      const { staffIds: alien } = await createServiceAndAssignStaff(b, 'Haircut', ['Alien']);
      await createServiceAndAssignStaff(a, 'Haircut', ['Maria']);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-12T10:00:00Z',
          staff_member_id: alien.Alien,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Let me have a team member follow up.'));

      await conversationService.processInboundMessage({
        salonId: a,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book me at 10am May 12',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId: a, isSandbox: true } });
      expect(bookings).toHaveLength(0);
    });

    it('AI assigns an inactive staff member → booking rejected', async () => {
      const { salonId } = await createSalon();
      const { staffIds } = await createServiceAndAssignStaff(salonId, 'Haircut', ['Ghost']);
      await prisma.staffMember.update({
        where: { id: staffIds.Ghost },
        data: { isActive: false },
      });

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-13T10:00:00Z',
          staff_member_id: staffIds.Ghost,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('A team member will follow up.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book at 10am May 13',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(bookings).toHaveLength(0);
    });

    it('AI does not pass staff_member_id → booking created unassigned', async () => {
      const { salonId } = await createSalon();
      await createServiceAndAssignStaff(salonId, 'Haircut', ['Maria']);

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-14T10:00:00Z',
          customer_name: 'Jane',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book anyone at 10am May 14',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(bookings).toHaveLength(1);
      expect(bookings[0].staffMemberId).toBeNull();
      expect(bookings[0].staffMemberName).toBeNull();
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // CONFLICT — AI-side
  // ══════════════════════════════════════════════════════════════════

  describe('CONFLICT via AI', () => {
    it('two different staff same time → both succeed through AI', async () => {
      const { salonId } = await createSalon();
      const { staffIds } = await createServiceAndAssignStaff(salonId, 'Haircut', ['Alice', 'Beth']);
      const when = '2026-05-20T10:00:00Z';

      // Alice
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: when,
          staff_member_id: staffIds.Alice,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked with Alice.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book me with Alice 10am May 20',
        isSandbox: true,
      });

      // Beth at the same time
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: when,
          staff_member_id: staffIds.Beth,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked with Beth.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}-2`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book me with Beth 10am May 20',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(bookings).toHaveLength(2);
    });

    it('same staff overlapping → second tool call returns handoff', async () => {
      const { salonId } = await createSalon();
      const { staffIds } = await createServiceAndAssignStaff(salonId, 'Haircut', ['Carlos']);
      const when = '2026-05-21T10:00:00Z';

      // First succeeds
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: when,
          staff_member_id: staffIds.Carlos,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book with Carlos 10am May 21',
        isSandbox: true,
      });

      // Second tool call same staff same slot — BookingService returns handoff result
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: when,
          staff_member_id: staffIds.Carlos,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(
        text('Unfortunately that time conflicts. Let a team member follow up.'),
      );

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}-2`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book with Carlos 10am May 21',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(bookings).toHaveLength(1);
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // RESCHEDULE — staff reassignment flow
  // (Tool schema exposes only time; staff reassignment is the
  // dashboard/API path. Verify the AI reschedule tool path
  // preserves the existing staff assignment.)
  // ══════════════════════════════════════════════════════════════════

  describe('RESCHEDULE via AI', () => {
    it('rescheduling via AI preserves the existing staff assignment', async () => {
      const { salonId } = await createSalon();
      const { staffIds } = await createServiceAndAssignStaff(salonId, 'Haircut', ['Dana']);

      // Create initial booking assigned to Dana
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-25T10:00:00Z',
          staff_member_id: staffIds.Dana,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked with Dana.'));
      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book with Dana 10am May 25',
        isSandbox: true,
      });

      // Reschedule via AI
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('reschedule_appointment', {
          service_name: 'Haircut',
          current_start_time: '2026-05-25T10:00:00Z',
          new_start_time: '2026-05-25T14:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Rescheduled.'));
      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Move it to 2pm',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({
        where: { salonId, isSandbox: true },
        orderBy: { createdAt: 'desc' },
      });
      // One CONFIRMED booking at the new time, Dana preserved
      const active = bookings.find((b) => b.status === BookingStatus.CONFIRMED);
      expect(active).toBeDefined();
      expect(active!.startTime.toISOString()).toBe('2026-05-25T14:00:00.000Z');
      expect(active!.staffMemberId).toBe(staffIds.Dana);
      expect(active!.staffMemberName).toBe('Dana');
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // CANCEL — staff-assigned booking
  // ══════════════════════════════════════════════════════════════════

  describe('CANCEL via AI', () => {
    it('cancels a staff-assigned booking and frees the slot', async () => {
      const { salonId } = await createSalon();
      const { staffIds } = await createServiceAndAssignStaff(salonId, 'Haircut', ['Fiona']);
      const slot = '2026-05-26T10:00:00Z';

      // Create with Fiona
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: slot,
          staff_member_id: staffIds.Fiona,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked.'));
      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book with Fiona 10am May 26',
        isSandbox: true,
      });

      // Cancel via AI
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('cancel_appointment', {
          service_name: 'Haircut',
          start_time: slot,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Cancelled.'));
      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Actually cancel it',
        isSandbox: true,
      });

      const cancelled = await prisma.booking.findFirst({
        where: { salonId, isSandbox: true, status: BookingStatus.CANCELLED },
      });
      expect(cancelled).toBeTruthy();
      // Snapshot persists so booking history still shows who it was with
      expect(cancelled!.staffMemberName).toBe('Fiona');

      // Slot is free — same-staff retry succeeds
      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: slot,
          staff_member_id: staffIds.Fiona,
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Rebooked.'));
      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}-2`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book with Fiona 10am May 26',
        isSandbox: true,
      });

      const confirmed = await prisma.booking.findMany({
        where: { salonId, isSandbox: true, status: BookingStatus.CONFIRMED },
      });
      expect(confirmed).toHaveLength(1);
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // SOLO MODE — zero staff
  // ══════════════════════════════════════════════════════════════════

  describe('SOLO mode (no staff)', () => {
    it('system prompt omits staff block entirely when no staff exist', async () => {
      const { salonId } = await createSalon();
      const salon = await prisma.salon.findUnique({
        where: { id: salonId },
        include: {
          services: { where: { isActive: true } },
          staffMembers: {
            where: { isActive: true },
            include: { serviceAssignments: { include: { salonService: true } } },
          },
        },
      });
      expect(salon).toBeTruthy();
      expect(salon!.staffMembers).toHaveLength(0);

      const prompt = anthropicService.buildSystemPrompt(
        {
          name: salon!.name,
          description: salon!.description,
          tone: salon!.tone,
          businessHours: salon!.businessHours,
          timezone: salon!.timezone,
          services: salon!.services.map((s) => ({
            name: s.name,
            description: s.description,
            price: s.price.toString(),
            durationMinutes: s.durationMinutes,
          })),
          staffMembers: [],
          staffAssignmentPolicy: salon!.staffAssignmentPolicy,
        },
        { hasBooking: true, bookingTier: 'api' },
      );
      const flat = prompt.cacheable + '\n' + prompt.dynamic;
      expect(flat).not.toContain('Staff members:');
      expect(flat).not.toContain('Staff assignment rules');
      expect(flat).not.toContain('Staff policy for this salon');
    });

    it('AI books normally (no staff) — unassigned booking persists', async () => {
      const { salonId } = await createSalon();
      await prisma.salonService.create({
        data: {
          id: testId(),
          salonId,
          name: 'Haircut',
          price: '35.00',
          durationMinutes: 30,
          isActive: true,
        },
      });

      mockAnthropicCreate.mockResolvedValueOnce(
        toolUse('book_appointment', {
          service_name: 'Haircut',
          duration_minutes: 30,
          start_time: '2026-05-27T10:00:00Z',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(text('Booked.'));

      await conversationService.processInboundMessage({
        salonId,
        externalUserId: `ig-${testId()}`,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book me 10am May 27',
        isSandbox: true,
      });

      const bookings = await prisma.booking.findMany({ where: { salonId, isSandbox: true } });
      expect(bookings).toHaveLength(1);
      expect(bookings[0].staffMemberId).toBeNull();
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // POLICY — system prompt reflects the configured policy
  // ══════════════════════════════════════════════════════════════════

  describe('POLICY in system prompt', () => {
    function renderPrompt(
      salonId: string,
      staffMembers: Array<{
        id: string;
        name: string;
        role: string | null;
        description: string | null;
        instagramHandle: string | null;
        services: string[];
      }>,
      policy: 'ASK_CUSTOMER' | 'LEAVE_UNASSIGNED' | 'AUTO_LEAST_BOOKED',
      suggestion?: { staffId: string; staffName: string },
    ) {
      return anthropicService.buildSystemPrompt(
        {
          name: 'Policy Test Salon',
          description: null,
          tone: null,
          businessHours: alwaysOpen,
          timezone: 'UTC',
          services: [{ name: 'Haircut', description: null, price: '35.00', durationMinutes: 30 }],
          staffMembers,
          staffAssignmentPolicy: policy,
          staffLeastBookedSuggestion: suggestion ?? null,
        },
        { hasBooking: true, bookingTier: 'api' },
      );
    }

    const twoStaff = [
      {
        id: 'staff-1',
        name: 'Maria',
        role: null,
        description: null,
        instagramHandle: null,
        services: ['Haircut'],
      },
      {
        id: 'staff-2',
        name: 'Anna',
        role: null,
        description: null,
        instagramHandle: null,
        services: ['Haircut'],
      },
    ];

    it('ASK_CUSTOMER: prompt tells AI to ask which staff', async () => {
      const { salonId } = await createSalon({ policy: 'ASK_CUSTOMER' });
      const prompt = renderPrompt(salonId, twoStaff, 'ASK_CUSTOMER');
      expect(prompt.cacheable).toContain('ASK_CUSTOMER');
      expect(prompt.cacheable).toMatch(/ask the customer/i);
    });

    it('LEAVE_UNASSIGNED: prompt tells AI not to ask or assign unless explicit', async () => {
      const { salonId } = await createSalon({ policy: 'LEAVE_UNASSIGNED' });
      const prompt = renderPrompt(salonId, twoStaff, 'LEAVE_UNASSIGNED');
      expect(prompt.cacheable).toContain('LEAVE_UNASSIGNED');
      expect(prompt.cacheable).toMatch(/don't ask|do not ask/i);
    });

    it('AUTO_LEAST_BOOKED: prompt includes the precomputed suggestion', async () => {
      const { salonId } = await createSalon({ policy: 'AUTO_LEAST_BOOKED' });
      const prompt = renderPrompt(salonId, twoStaff, 'AUTO_LEAST_BOOKED', {
        staffId: 'staff-1',
        staffName: 'Maria',
      });
      expect(prompt.cacheable).toContain('AUTO_LEAST_BOOKED');
      expect(prompt.cacheable).toContain('Maria');
      expect(prompt.cacheable).toMatch(/least-booked|must pass|not optional/i);
    });

    it('single-staff persona: prompt uses personal intro instead of policy', async () => {
      const { salonId } = await createSalon({ policy: 'ASK_CUSTOMER' });
      const prompt = renderPrompt(
        salonId,
        [
          {
            id: 'staff-1',
            name: 'Maria',
            role: 'Senior Stylist',
            description: 'Balayage specialist',
            instagramHandle: null,
            services: ['Haircut'],
          },
        ],
        'ASK_CUSTOMER',
      );
      expect(prompt.cacheable).toContain('one stylist: Maria');
      expect(prompt.cacheable).toContain('Balayage specialist');
      expect(prompt.cacheable).not.toContain('ASK_CUSTOMER');
      expect(prompt.cacheable).not.toContain('Staff members:');
    });
  });
});
