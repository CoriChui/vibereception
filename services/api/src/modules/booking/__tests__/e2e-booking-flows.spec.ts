/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await */
/**
 * End-to-end booking flow tests.
 *
 * Exercises the FULL pipeline: processInboundMessage → conversation service
 * → AI (mocked at Anthropic SDK level) → tool dispatch → booking service
 * → real DB assertions.
 *
 * Strategy: NestJS TestingModule with real ConversationService,
 * AnthropicService (mocked SDK), BookingService, BuiltInBookingProvider,
 * and PrismaService. External services (Instagram, Email) are stub-mocked.
 */

/* eslint-disable @typescript-eslint/no-unsafe-member-access */

import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import {
  BookingStatus,
  ConversationChannel,
  ConversationStatus,
  MessageRole,
} from '@prisma/client';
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

// ── Mock the Anthropic SDK ─────────────────────────────────────────────
//
// jest.mock hoists to the top of the file. Every `new Anthropic(...)` in
// AnthropicService will get this mock instead of the real HTTP client.

const mockAnthropicCreate = jest.fn();

jest.mock('@anthropic-ai/sdk', () => {
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
      messages: {
        create: mockAnthropicCreate,
        stream: jest.fn(),
      },
    })),
  };
});

// ── Test helpers ───────────────────────────────────────────────────────

const TEST_PREFIX = 'test-e2e';
const testId = () => `${TEST_PREFIX}-${randomUUID()}`;

const createdIds = {
  users: [] as string[],
  salons: [] as string[],
  subscriptions: [] as string[],
  bookings: [] as string[],
  services: [] as string[],
  customers: [] as string[],
};

function trackId(table: keyof typeof createdIds, id: string) {
  createdIds[table].push(id);
  return id;
}

let prisma: PrismaService;

const defaultBusinessHours = {
  monday: { open: true, start: '09:00', end: '17:00' },
  tuesday: { open: true, start: '09:00', end: '17:00' },
  wednesday: { open: true, start: '09:00', end: '17:00' },
  thursday: { open: true, start: '09:00', end: '17:00' },
  friday: { open: true, start: '09:00', end: '17:00' },
  saturday: { open: false, start: '09:00', end: '17:00' },
  sunday: { open: false, start: '09:00', end: '17:00' },
};

async function createTestSalon(opts?: {
  withSubscription?: boolean;
  businessHours?: Prisma.InputJsonValue;
  activeBookingProvider?: 'BUILT_IN' | 'CALENDLY';
  timezone?: string;
}) {
  const userId = trackId('users', testId());
  const salonId = trackId('salons', testId());

  await prisma.user.create({
    data: {
      id: userId,
      email: `${userId}@test.local`,
      name: 'Test User',
    },
  });

  await prisma.salon.create({
    data: {
      id: salonId,
      name: 'Test Salon E2E',
      description: 'A test salon for e2e booking tests',
      tone: 'friendly',
      userId,
      timezone: opts?.timezone ?? 'America/New_York',
      businessHours: opts?.businessHours ?? defaultBusinessHours,
      activeBookingProvider: opts?.activeBookingProvider ?? 'BUILT_IN',
    },
  });

  if (opts?.withSubscription !== false) {
    const subscriptionId = trackId('subscriptions', testId());
    await prisma.subscription.create({
      data: {
        id: subscriptionId,
        userId,
        stripeSubscriptionId: `sub_${subscriptionId}`,
        stripePriceId: 'price_test',
        status: 'active',
        currentPeriodStart: new Date('2026-01-01'),
        currentPeriodEnd: new Date('2026-12-31'),
      },
    });
  }

  return { userId, salonId };
}

async function createTestService(
  salonId: string,
  opts?: { name?: string; price?: number; durationMinutes?: number },
) {
  const serviceId = trackId('services', testId());
  await prisma.salonService.create({
    data: {
      id: serviceId,
      salonId,
      name: opts?.name ?? 'Men haircut',
      price: opts?.price ?? 35.0,
      durationMinutes: opts?.durationMinutes ?? 60,
      isActive: true,
    },
  });
  return serviceId;
}

async function createTestBooking(
  salonId: string,
  opts?: {
    status?: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW';
    startTime?: Date;
    endTime?: Date;
    durationMinutes?: number;
    serviceName?: string;
    isSandbox?: boolean;
    customerId?: string;
  },
) {
  const bookingId = trackId('bookings', testId());
  const start = opts?.startTime ?? new Date('2026-04-10T19:00:00Z');
  const duration = opts?.durationMinutes ?? 60;
  const end = opts?.endTime ?? new Date(start.getTime() + duration * 60_000);

  await prisma.booking.create({
    data: {
      id: bookingId,
      salonId,
      serviceName: opts?.serviceName ?? 'Men haircut',
      durationMinutes: duration,
      startTime: start,
      endTime: end,
      status: opts?.status ?? 'CONFIRMED',
      createdVia: 'AI_BOT',
      isSandbox: opts?.isSandbox ?? false,
      provider: 'BUILT_IN',
      customerId: opts?.customerId ?? null,
    },
  });

  return bookingId;
}

async function createTestCustomer(
  salonId: string,
  opts?: { name?: string; instagramId?: string; isSandbox?: boolean },
) {
  const customerId = trackId('customers', testId());
  await prisma.customer.create({
    data: {
      id: customerId,
      salonId,
      name: opts?.name ?? 'Jane',
      instagramId: opts?.instagramId ?? 'ig-customer-test',
      provider: 'BUILT_IN',
      isSandbox: opts?.isSandbox ?? false,
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
    },
  });
  return customerId;
}

/** Build a mock Anthropic response with a tool_use content block. */
function buildToolUseResponse(
  toolName: string,
  input: Record<string, unknown>,
  toolId = `toolu_${randomUUID()}`,
) {
  return {
    id: `msg_${randomUUID()}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5-20251001',
    content: [{ type: 'tool_use', id: toolId, name: toolName, input }],
    stop_reason: 'tool_use',
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}

/** Build a mock Anthropic text response (final reply). */
function buildTextResponse(text: string) {
  return {
    id: `msg_${randomUUID()}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5-20251001',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 200, output_tokens: 30 },
  };
}

/** Build a mock Anthropic empty response (e.g. after handoff). */
function buildEmptyResponse() {
  return {
    id: `msg_${randomUUID()}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5-20251001',
    content: [],
    stop_reason: 'end_turn',
    usage: { input_tokens: 200, output_tokens: 0 },
  };
}

async function cleanupTestData() {
  // Delete in reverse FK order. Also clean up implicitly-created rows
  // (conversations, messages, leads, bookings, customers) by salonId.
  for (const salonId of createdIds.salons) {
    await prisma.message.deleteMany({ where: { conversation: { salonId } } });
    await prisma.booking.deleteMany({ where: { salonId } });
    await prisma.customer.deleteMany({ where: { salonId } });
    await prisma.conversation.deleteMany({ where: { salonId } });
    await prisma.lead.deleteMany({ where: { salonId } });
    await prisma.salonService.deleteMany({ where: { salonId } });
  }
  if (createdIds.subscriptions.length) {
    await prisma.subscription.deleteMany({ where: { id: { in: createdIds.subscriptions } } });
  }
  if (createdIds.salons.length) {
    await prisma.salon.deleteMany({ where: { id: { in: createdIds.salons } } });
  }
  if (createdIds.users.length) {
    await prisma.user.deleteMany({ where: { id: { in: createdIds.users } } });
  }

  for (const key of Object.keys(createdIds) as (keyof typeof createdIds)[]) {
    createdIds[key] = [];
  }
}

// ── Test suite ─────────────────────────────────────────────────────────

describe('E2E Booking Flows (full pipeline)', () => {
  let moduleRef: TestingModule;
  let conversationService: ConversationService;
  let bookingService: BookingService;

  beforeAll(async () => {
    // Real PrismaService — connects to the test database
    prisma = new PrismaService();
    await prisma.$connect();

    // Build a ConfigService with the minimal config AnthropicService needs
    const mockConfigService = {
      get: jest.fn().mockImplementation((key: string) => {
        if (key === 'anthropic.apiKey') return 'sk-ant-test-fake-key';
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

    // Stub services that are injected into ConversationService but not under test
    const mockInstagramService = {
      sendMessage: jest.fn().mockResolvedValue(undefined),
    };
    const mockEmailService = {
      sendHandoffNotificationEmail: jest.fn().mockResolvedValue(undefined),
    };

    // Real BookingProviderRegistry + BuiltInBookingProvider
    // We need ModuleRef for the registry — use the NestJS TestingModule
    moduleRef = await Test.createTestingModule({
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: InstagramService, useValue: mockInstagramService },
        { provide: EmailService, useValue: mockEmailService },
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

    // Trigger OnModuleInit so BuiltInBookingProvider registers itself
    await moduleRef.init();

    conversationService = moduleRef.get(ConversationService);
    bookingService = moduleRef.get(BookingService);
  }, 30_000);

  afterEach(async () => {
    await cleanupTestData();
    mockAnthropicCreate.mockReset();
  });

  afterAll(async () => {
    await cleanupTestData();
    await prisma.$disconnect();
    await moduleRef.close();
  }, 15_000);

  // ════════════════════════════════════════════════════════════════════
  // Scenario 1: Customer books a haircut (Built-in provider)
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 1: Book a haircut (Built-in)', () => {
    it('should create a booking row, customer row, and return confirmation text', async () => {
      const { salonId } = await createTestSalon();
      await createTestService(salonId, { name: 'Men haircut', durationMinutes: 60 });

      const externalUserId = `ig-${testId()}`;
      // 3pm EDT = 7pm UTC on a Thursday (open day)
      const bookingTimeIso = '2026-04-10T15:00:00-04:00';

      // First Anthropic call: AI decides to book
      mockAnthropicCreate.mockResolvedValueOnce(
        buildToolUseResponse('book_appointment', {
          service_name: 'Men haircut',
          duration_minutes: 60,
          start_time: bookingTimeIso,
          customer_name: 'Jane',
        }),
      );
      // Second Anthropic call: AI generates confirmation text
      mockAnthropicCreate.mockResolvedValueOnce(
        buildTextResponse('Your haircut is booked for tomorrow at 3pm!'),
      );

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        externalUserName: 'jane_doe',
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book me a men haircut tomorrow at 3pm',
        isSandbox: true,
      });

      // Assert: result contains confirmation text
      expect(result.assistantContent).toBe('Your haircut is booked for tomorrow at 3pm!');
      expect(result.assistantMessageId).toBeTruthy();
      expect(result.conversationId).toBeTruthy();

      // Assert: Booking row exists in DB
      const bookings = await prisma.booking.findMany({
        where: { salonId, deletedAt: null, isSandbox: true },
      });
      expect(bookings.length).toBe(1);
      expect(bookings[0].serviceName).toBe('Men haircut');
      expect(bookings[0].status).toBe(BookingStatus.CONFIRMED);
      expect(bookings[0].provider).toBe('BUILT_IN');
      expect(bookings[0].durationMinutes).toBe(60);
      // 3pm EDT = 7pm UTC
      expect(bookings[0].startTime.toISOString()).toBe('2026-04-10T19:00:00.000Z');

      // Assert: Customer row exists
      const customers = await prisma.customer.findMany({
        where: { salonId, isSandbox: true },
      });
      expect(customers.length).toBe(1);
      expect(customers[0].name).toBe('Jane');
      expect(customers[0].instagramId).toBe(externalUserId);
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 2: Customer cancels a booking
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 2: Cancel a booking', () => {
    it('should change booking status to CANCELLED', async () => {
      const { salonId } = await createTestSalon();
      await createTestService(salonId, { name: 'Men haircut' });

      const externalUserId = `ig-${testId()}`;
      const bookingStart = new Date('2026-04-10T19:00:00Z');
      await createTestBooking(salonId, {
        serviceName: 'Men haircut',
        startTime: bookingStart,
        durationMinutes: 60,
        status: 'CONFIRMED',
        isSandbox: true,
      });

      // AI decides to cancel
      mockAnthropicCreate.mockResolvedValueOnce(
        buildToolUseResponse('cancel_appointment', {
          service_name: 'Men haircut',
          start_time: '2026-04-10T15:00:00-04:00',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(
        buildTextResponse('Your haircut appointment has been cancelled.'),
      );

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'I need to cancel my haircut appointment tomorrow at 3pm',
        isSandbox: true,
      });

      expect(result.assistantContent).toBe('Your haircut appointment has been cancelled.');

      // Assert: Booking status changed to CANCELLED
      const bookings = await prisma.booking.findMany({
        where: { salonId, deletedAt: null, isSandbox: true },
      });
      expect(bookings.length).toBe(1);
      expect(bookings[0].status).toBe(BookingStatus.CANCELLED);
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 3: Customer reschedules a booking
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 3: Reschedule a booking', () => {
    it('should update booking startTime to the new time', async () => {
      const { salonId } = await createTestSalon();
      await createTestService(salonId, { name: 'Men haircut' });

      const externalUserId = `ig-${testId()}`;
      const bookingStart = new Date('2026-04-10T19:00:00Z');
      const bookingId = await createTestBooking(salonId, {
        serviceName: 'Men haircut',
        startTime: bookingStart,
        durationMinutes: 60,
        status: 'CONFIRMED',
        isSandbox: true,
      });

      // AI decides to reschedule
      mockAnthropicCreate.mockResolvedValueOnce(
        buildToolUseResponse('reschedule_appointment', {
          service_name: 'Men haircut',
          current_start_time: '2026-04-10T15:00:00-04:00',
          new_start_time: '2026-04-10T16:00:00-04:00',
        }),
      );
      mockAnthropicCreate.mockResolvedValueOnce(
        buildTextResponse('Your appointment has been moved to 4pm!'),
      );

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Can I move my haircut to 4pm instead?',
        isSandbox: true,
      });

      expect(result.assistantContent).toBe('Your appointment has been moved to 4pm!');

      // Assert: Booking startTime updated (4pm EDT = 8pm UTC)
      const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
      expect(booking?.startTime.toISOString()).toBe('2026-04-10T20:00:00.000Z');
      // endTime should also be updated (4pm + 60min = 5pm EDT = 9pm UTC)
      expect(booking?.endTime.toISOString()).toBe('2026-04-10T21:00:00.000Z');
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 4: Customer asks about their bookings
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 4: List customer bookings', () => {
    it('should return bookings for the customer via tool result', async () => {
      const { salonId } = await createTestSalon();
      await createTestService(salonId, { name: 'Men haircut' });
      await createTestService(salonId, { name: 'Beard trim', durationMinutes: 30, price: 20 });

      const externalUserId = `ig-${testId()}`;
      const customerId = await createTestCustomer(salonId, {
        name: 'Jane',
        instagramId: externalUserId,
        isSandbox: false,
      });

      // Create 2 future bookings for this customer (dates far enough ahead to stay future)
      await createTestBooking(salonId, {
        serviceName: 'Men haircut',
        startTime: new Date('2027-04-15T19:00:00Z'),
        durationMinutes: 60,
        customerId,
      });
      await createTestBooking(salonId, {
        serviceName: 'Beard trim',
        startTime: new Date('2027-04-20T18:00:00Z'),
        durationMinutes: 30,
        customerId,
      });

      // Capture the tool result passed back to Claude
      let toolResultPayload: string | null = null;

      // AI calls list_customer_bookings
      mockAnthropicCreate.mockResolvedValueOnce(buildToolUseResponse('list_customer_bookings', {}));
      // Intercept the second call to capture the tool result in the messages
      mockAnthropicCreate.mockImplementationOnce(async (params: Record<string, unknown>) => {
        const messages = params.messages as Array<Record<string, unknown>>;
        const lastMsg = messages[messages.length - 1];
        if (lastMsg.role === 'user') {
          const content = lastMsg.content as Array<Record<string, unknown>>;
          if (content[0]?.type === 'tool_result') {
            toolResultPayload = content[0].content as string;
          }
        }
        return buildTextResponse(
          'You have 2 upcoming bookings: Men haircut on April 15 and Beard trim on April 20.',
        );
      });

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'What appointments do I have coming up?',
        isSandbox: false,
      });

      expect(result.assistantContent).toContain('2 upcoming bookings');

      // Assert: tool result contained both bookings
      expect(toolResultPayload).toBeTruthy();
      const parsed = JSON.parse(toolResultPayload!);
      expect(parsed.bookings).toHaveLength(2);
      const serviceNames = parsed.bookings.map((b: Record<string, unknown>) => b.serviceName);
      expect(serviceNames).toContain('Men haircut');
      expect(serviceNames).toContain('Beard trim');
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 5: Double-booking prevention
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 5: Double-booking prevention', () => {
    it('should return handoff instead of creating a duplicate booking', async () => {
      const { salonId } = await createTestSalon();
      await createTestService(salonId, { name: 'Men haircut' });

      const externalUserId = `ig-${testId()}`;

      // Pre-existing booking at 3pm EDT (7pm UTC)
      await createTestBooking(salonId, {
        serviceName: 'Men haircut',
        startTime: new Date('2026-04-10T19:00:00Z'),
        durationMinutes: 60,
        isSandbox: true,
      });

      // AI tries to book at the same time
      mockAnthropicCreate.mockResolvedValueOnce(
        buildToolUseResponse('book_appointment', {
          service_name: 'Men haircut',
          duration_minutes: 60,
          start_time: '2026-04-10T15:00:00-04:00',
          customer_name: 'Bob',
        }),
      );
      // After receiving the conflict tool result, AI generates a message
      mockAnthropicCreate.mockResolvedValueOnce(
        buildTextResponse('That time slot is not available. Could we try a different time?'),
      );

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'Book me a men haircut tomorrow at 3pm',
        isSandbox: true,
      });

      expect(result.assistantContent).toContain('not available');

      // Assert: DB still has only 1 booking at that time
      const bookings = await prisma.booking.findMany({
        where: {
          salonId,
          deletedAt: null,
          isSandbox: true,
          startTime: new Date('2026-04-10T19:00:00Z'),
        },
      });
      expect(bookings.length).toBe(1);

      // Verify the tool result passed back to Claude contained a handoff type
      const secondCallArgs = mockAnthropicCreate.mock.calls[1];
      const messages = secondCallArgs[0].messages as Array<Record<string, unknown>>;
      const toolResultMsg = messages[messages.length - 1];
      const toolResultContent = (toolResultMsg.content as Array<Record<string, unknown>>)[0];
      expect(toolResultContent.type).toBe('tool_result');
      const toolResult = JSON.parse(toolResultContent.content as string);
      expect(toolResult.type).toBe('handoff');
      expect(toolResult.reason).toContain('conflicts');
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 6: Handoff flow
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 6: Handoff flow', () => {
    it('should set conversation to HANDOFF, record system message, and use handoff message', async () => {
      const { salonId } = await createTestSalon();
      await createTestService(salonId, { name: 'Men haircut' });

      const externalUserId = `ig-${testId()}`;
      const handoffCustomerMessage =
        'I understand you need help with a refund. Let me connect you with a team member who can assist you.';

      // AI decides to hand off
      mockAnthropicCreate.mockResolvedValueOnce(
        buildToolUseResponse('request_handoff', {
          reason: 'Customer requesting a refund — outside AI capability',
          message: handoffCustomerMessage,
        }),
      );
      // After request_handoff, Claude returns empty content
      mockAnthropicCreate.mockResolvedValueOnce(buildEmptyResponse());

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'I want a refund for my last appointment',
        isSandbox: true,
      });

      // Assert: handedOff flag is true
      expect(result.handedOff).toBe(true);

      // Assert: the saved assistant message uses the handoff message
      const assistantMsg = await prisma.message.findUnique({
        where: { id: result.assistantMessageId! },
      });
      expect(assistantMsg?.content).toBe(handoffCustomerMessage);

      // Assert: Conversation status is HANDOFF
      const conversation = await prisma.conversation.findUnique({
        where: { id: result.conversationId },
      });
      expect(conversation?.status).toBe(ConversationStatus.HANDOFF);

      // Assert: SYSTEM message was recorded
      const systemMessages = await prisma.message.findMany({
        where: {
          conversationId: result.conversationId,
          role: MessageRole.SYSTEM,
        },
      });
      expect(systemMessages.length).toBe(1);
      expect(systemMessages[0].content).toContain('Conversation handed off to staff');
      expect(systemMessages[0].content).toContain('refund');
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 7: Calendly link flow
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 7: Calendly link flow', () => {
    it('should return a scheduling link and NOT create a booking row', async () => {
      const { salonId } = await createTestSalon();
      await createTestService(salonId, { name: 'Men haircut' });

      const externalUserId = `ig-${testId()}`;
      const calendlyUrl = 'https://calendly.com/d/test-booking-link';

      // AI calls book_appointment
      mockAnthropicCreate.mockResolvedValueOnce(
        buildToolUseResponse('book_appointment', {
          service_name: 'Men haircut',
          duration_minutes: 60,
          start_time: '2026-04-10T15:00:00-04:00',
          customer_name: 'Jane',
        }),
      );

      // Spy on BookingService.createBookingOrLink to return a link-type result
      // simulating a Calendly provider response
      jest.spyOn(bookingService, 'createBookingOrLink').mockResolvedValueOnce({
        type: 'link',
        url: calendlyUrl,
      });

      // AI receives the link and tells the customer
      mockAnthropicCreate.mockResolvedValueOnce(
        buildTextResponse(`Here is your booking link: ${calendlyUrl}`),
      );

      const result = await conversationService.processInboundMessage({
        salonId,
        externalUserId,
        channel: ConversationChannel.INSTAGRAM,
        content: 'I want to book a haircut',
        isSandbox: true,
      });

      expect(result.assistantContent).toContain(calendlyUrl);

      // Assert: NO booking row was created (booking happens on Calendly side)
      const bookings = await prisma.booking.findMany({
        where: { salonId, deletedAt: null },
      });
      expect(bookings.length).toBe(0);

      // Verify the tool result passed to Claude was a link type
      const secondCallArgs = mockAnthropicCreate.mock.calls[1];
      const messages = secondCallArgs[0].messages as Array<Record<string, unknown>>;
      const toolResultMsg = messages[messages.length - 1];
      const toolResultContent = (toolResultMsg.content as Array<Record<string, unknown>>)[0];
      const toolResult = JSON.parse(toolResultContent.content as string);
      expect(toolResult.type).toBe('link');
      expect(toolResult.url).toBe(calendlyUrl);

      jest.restoreAllMocks();
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 8: Sandbox isolation
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 8: Sandbox isolation', () => {
    it('sandbox bookings block sandbox availability but NOT real availability', async () => {
      const { salonId } = await createTestSalon({ timezone: 'UTC' });
      await createTestService(salonId, { name: 'Men haircut', durationMinutes: 60 });

      // Create a sandbox booking at 10:00-11:00 on a Thursday
      await createTestBooking(salonId, {
        serviceName: 'Men haircut',
        startTime: new Date('2026-04-09T10:00:00Z'),
        endTime: new Date('2026-04-09T11:00:00Z'),
        durationMinutes: 60,
        isSandbox: true,
      });

      // Check availability WITH sandbox included (Playground context)
      const slotsWithSandbox = await bookingService.listAvailability(
        salonId,
        {
          start: new Date('2026-04-09T09:00:00Z'),
          end: new Date('2026-04-09T12:00:00Z'),
        },
        undefined,
        { includeSandbox: true },
      );

      // The 10:00-11:00 slot should be blocked
      const blockedSlot = slotsWithSandbox.find(
        (s) => s.start.getTime() === new Date('2026-04-09T10:00:00Z').getTime(),
      );
      expect(blockedSlot).toBeUndefined();

      // Check availability WITHOUT sandbox (real customer context)
      const slotsWithoutSandbox = await bookingService.listAvailability(
        salonId,
        {
          start: new Date('2026-04-09T09:00:00Z'),
          end: new Date('2026-04-09T12:00:00Z'),
        },
        undefined,
        { includeSandbox: false },
      );

      // The 10:00-11:00 slot should be available for real bookings
      const availableSlot = slotsWithoutSandbox.find(
        (s) => s.start.getTime() === new Date('2026-04-09T10:00:00Z').getTime(),
      );
      expect(availableSlot).toBeTruthy();
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Scenario 9: Status transition enforcement
  // ════════════════════════════════════════════════════════════════════

  describe('Scenario 9: Status transition enforcement', () => {
    it('should not allow rescheduling a CANCELLED booking', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'CONFIRMED' });

      // Cancel it first
      await bookingService.cancelBooking(salonId, {
        kind: 'internal',
        id: bookingId,
      });

      // Verify cancelled
      const cancelled = await prisma.booking.findUnique({ where: { id: bookingId } });
      expect(cancelled?.status).toBe(BookingStatus.CANCELLED);

      // Try to reschedule — should throw
      await expect(
        bookingService.rescheduleBooking(
          salonId,
          { kind: 'internal', id: bookingId },
          { newStartTime: new Date('2026-04-15T14:00:00Z') },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should not allow cancelling a CANCELLED booking', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'CONFIRMED' });

      await bookingService.cancelBooking(salonId, {
        kind: 'internal',
        id: bookingId,
      });

      // Cancel again — should throw
      await expect(
        bookingService.cancelBooking(salonId, {
          kind: 'internal',
          id: bookingId,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should not allow rescheduling a COMPLETED booking', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'COMPLETED' });

      await expect(
        bookingService.rescheduleBooking(
          salonId,
          { kind: 'internal', id: bookingId },
          { newStartTime: new Date('2026-04-15T14:00:00Z') },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should not allow cancelling a NO_SHOW booking', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'NO_SHOW' });

      await expect(
        bookingService.cancelBooking(salonId, {
          kind: 'internal',
          id: bookingId,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
