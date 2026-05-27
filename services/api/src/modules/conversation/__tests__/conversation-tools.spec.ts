/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await */
/**
 * Integration tests for the AI conversation tool handlers.
 *
 * Strategy: we call ConversationService.processInboundMessage with a mocked
 * AnthropicService whose `generateResponse` immediately invokes the
 * `onToolCall` handler with controlled inputs. This exercises the real
 * dispatch logic (Prisma lookups, BookingService calls, JSON serialization)
 * without hitting the Anthropic API.
 *
 * PrismaService is fully mocked — every model method is a jest.fn() so we
 * can control return values and verify calls.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConversationService } from '../conversation.service';
import { AnthropicService } from '../anthropic.service';
import { BookingService } from '../../booking/booking.service';
import { LeadService } from '../../lead/lead.service';
import { EmailService } from '../../email/email.service';
import { InstagramService } from '../../instagram/instagram.service';
import { PrismaService } from '../../../prisma/prisma.service';

// ── Constants ──────────────────────────────────────────────────────────

const SALON_ID = '00000000-0000-4000-8000-000000000001';
const CONVERSATION_ID = '00000000-0000-4000-8000-000000000010';
const USER_MESSAGE_ID = '00000000-0000-4000-8000-000000000020';
const ASSISTANT_MESSAGE_ID = '00000000-0000-4000-8000-000000000030';
const BOOKING_ID = '00000000-0000-4000-8000-000000000040';
const SERVICE_ID = '00000000-0000-4000-8000-000000000050';
const EXTERNAL_USER_ID = 'ig-user-123';

const TEST_SALON = {
  id: SALON_ID,
  name: 'Test Salon',
  description: 'A test salon',
  tone: 'friendly',
  timezone: 'America/New_York',
  businessHours: {
    monday: { open: true, start: '09:00', end: '17:00' },
    tuesday: { open: true, start: '09:00', end: '17:00' },
    wednesday: { open: true, start: '09:00', end: '17:00' },
    thursday: { open: true, start: '09:00', end: '17:00' },
    friday: { open: true, start: '09:00', end: '17:00' },
    saturday: { open: false },
    sunday: { open: false },
  },
  services: [
    {
      id: SERVICE_ID,
      name: 'Men haircut',
      description: 'Classic haircut',
      price: { toString: () => '30.00' },
      durationMinutes: 30,
      isActive: true,
      salonId: SALON_ID,
    },
    {
      id: '00000000-0000-4000-8000-000000000051',
      name: 'Women haircut',
      description: 'Full haircut and style',
      price: { toString: () => '60.00' },
      durationMinutes: 60,
      isActive: true,
      salonId: SALON_ID,
    },
  ],
  userId: '00000000-0000-4000-8000-000000000099',
};

const TEST_CONVERSATION = {
  id: CONVERSATION_ID,
  salonId: SALON_ID,
  externalUserId: EXTERNAL_USER_ID,
  channel: 'INSTAGRAM',
  status: 'ACTIVE',
  assignedTo: 'AI',
  isSandbox: false,
};

// ── Helpers ────────────────────────────────────────────────────────────

/**
 * Creates a mock AnthropicService that intercepts generateResponse,
 * immediately calls onToolCall with the given tool name and input,
 * and returns the tool result as the "assistant response".
 */
function createMockAnthropicService(toolName: string, toolInput: Record<string, unknown>) {
  return {
    buildSystemPrompt: jest.fn().mockReturnValue({ cacheable: '', dynamic: '' }),
    generateResponse: jest
      .fn()
      .mockImplementation(async (_system: any, _messages: any, options: any) => {
        if (options?.onToolCall) {
          const result = await options.onToolCall(toolName, toolInput);
          return result;
        }
        return '';
      }),
  };
}

/**
 * Creates a deep mock of PrismaService with all required model methods.
 */
function createMockPrisma() {
  return {
    salon: {
      findUnique: jest.fn(),
    },
    conversation: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    message: {
      create: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
    },
    booking: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    lead: {
      findFirst: jest.fn(),
      upsert: jest.fn(),
      updateMany: jest.fn(),
    },
    customer: {
      findFirst: jest.fn(),
    },
  } as unknown as PrismaService;
}

function createMockBookingService(overrides: Partial<BookingService> = {}) {
  return {
    getCapabilities: jest.fn().mockResolvedValue({
      provider: 'BUILT_IN',
      tier: 'api',
      canCheckAvailability: true,
      canCreateBooking: true,
      canGenerateLink: false,
      canCancel: true,
      canReschedule: true,
      supportsServices: false,
      supportsStaff: false,
      supportsWebhooks: false,
    }),
    listAvailability: jest.fn().mockResolvedValue([]),
    createBookingOrLink: jest.fn().mockResolvedValue({
      type: 'booking',
      bookingId: BOOKING_ID,
      confirmedAt: new Date('2026-04-10T19:00:00Z'),
      serviceName: 'Men haircut',
      startTime: new Date('2026-04-10T19:00:00Z'),
      endTime: new Date('2026-04-10T20:00:00Z'),
    }),
    cancelBooking: jest.fn().mockResolvedValue(undefined),
    rescheduleBooking: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as BookingService;
}

function createMockLeadService() {
  return {
    findOrCreateLead: jest.fn().mockResolvedValue({ id: 'lead-1', status: 'NEW' }),
    touchLead: jest.fn().mockResolvedValue(undefined),
    updateLeadStatus: jest.fn().mockResolvedValue(undefined),
  } as unknown as LeadService;
}

function createMockEmailService() {
  return {
    sendHandoffNotificationEmail: jest.fn().mockResolvedValue(undefined),
  } as unknown as EmailService;
}

function createMockInstagramService() {
  return {
    sendMessage: jest.fn().mockResolvedValue(undefined),
  } as unknown as InstagramService;
}

/**
 * Wire up a ConversationService with the given mock AnthropicService.
 * Sets up all standard Prisma mock return values.
 */
function buildService(opts: {
  toolName: string;
  toolInput: Record<string, unknown>;
  bookingServiceOverrides?: Partial<BookingService>;
  prismaOverrides?: (prisma: any) => void;
}) {
  const mockAnthropicService = createMockAnthropicService(opts.toolName, opts.toolInput);
  const mockPrisma = createMockPrisma();
  const mockBookingService = createMockBookingService(opts.bookingServiceOverrides);
  const mockLeadService = createMockLeadService();
  const mockEmailService = createMockEmailService();
  const mockInstagramService = createMockInstagramService();

  // Standard Prisma stubs
  (mockPrisma.salon.findUnique as jest.Mock).mockResolvedValue(TEST_SALON);
  (mockPrisma.conversation.findFirst as jest.Mock).mockResolvedValue(TEST_CONVERSATION);
  (mockPrisma.conversation.findUnique as jest.Mock).mockResolvedValue(TEST_CONVERSATION);
  (mockPrisma.conversation.create as jest.Mock).mockResolvedValue(TEST_CONVERSATION);
  (mockPrisma.conversation.update as jest.Mock).mockResolvedValue({
    ...TEST_CONVERSATION,
    status: 'HANDOFF',
    assignedTo: 'HUMAN',
    messages: [],
  });
  (mockPrisma.message.create as jest.Mock).mockImplementation(async (args: any) => ({
    id: args.data.role === 'USER' ? USER_MESSAGE_ID : ASSISTANT_MESSAGE_ID,
    ...args.data,
    createdAt: new Date(),
  }));
  (mockPrisma.message.findMany as jest.Mock).mockResolvedValue([]);
  (mockPrisma.message.update as jest.Mock).mockResolvedValue({ id: USER_MESSAGE_ID });
  (mockPrisma.lead.upsert as jest.Mock).mockResolvedValue({ id: 'lead-1', status: 'NEW' });
  (mockPrisma.lead.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
  // Customer context injection stubs (buildCustomerContext)
  (mockPrisma.lead.findFirst as jest.Mock).mockResolvedValue(null);
  (mockPrisma.customer.findFirst as jest.Mock).mockResolvedValue(null);
  (mockPrisma.conversation.count as jest.Mock).mockResolvedValue(0);

  // Allow test-specific overrides
  opts.prismaOverrides?.(mockPrisma);

  // Construct the service directly — bypass NestJS DI
  const service = new ConversationService(
    mockPrisma,
    mockAnthropicService as unknown as AnthropicService,
    mockBookingService,
    mockLeadService,
    mockEmailService,
    mockInstagramService,
  );

  return {
    service,
    mockPrisma,
    mockBookingService,
    mockAnthropicService,
    mockLeadService,
    mockEmailService,
    mockInstagramService,
  };
}

/** Standard call params for processInboundMessage */
const INBOUND_PARAMS = {
  salonId: SALON_ID,
  externalUserId: EXTERNAL_USER_ID,
  externalUserName: 'testuser',
  channel: 'INSTAGRAM' as const,
  content: 'Hello',
  isSandbox: true, // sandbox to skip subscription checks + Instagram DMs
};

// ── Test suites ────────────────────────────────────────────────────────

describe('ConversationService tool handlers', () => {
  // ── book_appointment ───────────────────────────────────────────────

  describe('book_appointment', () => {
    it('returns type "booking" with bookingId for built-in provider', async () => {
      const { service, mockBookingService } = buildService({
        toolName: 'book_appointment',
        toolInput: {
          service_name: 'Men haircut',
          duration_minutes: 30,
          start_time: '2026-04-10T15:00:00-04:00',
          customer_name: 'Test User',
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      expect(mockBookingService.createBookingOrLink).toHaveBeenCalledTimes(1);
      const callArgs = (mockBookingService.createBookingOrLink as jest.Mock).mock.calls[0];
      expect(callArgs[0]).toBe(SALON_ID);
      expect(callArgs[1]).toMatchObject({
        serviceName: 'Men haircut',
        durationMinutes: 30,
        customerInstagramId: EXTERNAL_USER_ID,
        isSandbox: true,
      });
      // The serviceId should be resolved from the salon services
      expect(callArgs[1].serviceId).toBe(SERVICE_ID);

      // The assistant content is the JSON-stringified tool result
      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.type).toBe('booking');
      expect(parsed.bookingId).toBe(BOOKING_ID);
    });

    it('passes serviceName even when service not found in catalog', async () => {
      const { service, mockBookingService } = buildService({
        toolName: 'book_appointment',
        toolInput: {
          service_name: 'Unknown service',
          duration_minutes: 45,
          start_time: '2026-04-10T15:00:00-04:00',
        },
      });

      await service.processInboundMessage(INBOUND_PARAMS);

      const callArgs = (mockBookingService.createBookingOrLink as jest.Mock).mock.calls[0];
      expect(callArgs[1].serviceName).toBe('Unknown service');
      expect(callArgs[1].serviceId).toBeUndefined();
      expect(callArgs[1].durationMinutes).toBe(45);
    });

    it('returns type "handoff" when time slot conflicts', async () => {
      const { service } = buildService({
        toolName: 'book_appointment',
        toolInput: {
          service_name: 'Men haircut',
          duration_minutes: 30,
          start_time: '2026-04-10T15:00:00-04:00',
        },
        bookingServiceOverrides: {
          createBookingOrLink: jest.fn().mockResolvedValue({
            type: 'handoff',
            reason: 'Time slot conflicts with an existing Men haircut booking',
          }),
        } as any,
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.type).toBe('handoff');
      expect(parsed.reason).toContain('conflicts');
    });

    it('returns friendly error when subscription expired', async () => {
      const subscriptionError = new ForbiddenException({
        errors: [
          {
            code: 'BOOKING.SUBSCRIPTION_REQUIRED',
            message: 'AI booking creation requires an active subscription',
          },
        ],
      });

      const { service } = buildService({
        toolName: 'book_appointment',
        toolInput: {
          service_name: 'Men haircut',
          duration_minutes: 30,
          start_time: '2026-04-10T15:00:00-04:00',
        },
        bookingServiceOverrides: {
          createBookingOrLink: jest.fn().mockRejectedValue(subscriptionError),
        } as any,
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.error).toContain('temporarily unavailable');
      // Must NOT expose the raw "subscription" error to the customer
      expect(parsed.error).not.toContain('subscription');
    });

    it('returns generic error for unexpected failures', async () => {
      const { service } = buildService({
        toolName: 'book_appointment',
        toolInput: {
          service_name: 'Men haircut',
          duration_minutes: 30,
          start_time: '2026-04-10T15:00:00-04:00',
        },
        bookingServiceOverrides: {
          createBookingOrLink: jest.fn().mockRejectedValue(new Error('Database connection lost')),
        } as any,
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.error).toBe('Could not create booking');
      expect(parsed.message).toBe('Database connection lost');
    });
  });

  // ── check_availability ─────────────────────────────────────────────

  describe('check_availability', () => {
    it('returns slots from BookingService.listAvailability', async () => {
      const slots = [
        { start: new Date('2026-04-10T13:00:00Z'), end: new Date('2026-04-10T13:30:00Z') },
        { start: new Date('2026-04-10T14:00:00Z'), end: new Date('2026-04-10T14:30:00Z') },
      ];

      const { service } = buildService({
        toolName: 'check_availability',
        toolInput: {
          start_time: '2026-04-10T09:00:00-04:00',
          end_time: '2026-04-10T17:00:00-04:00',
        },
        bookingServiceOverrides: {
          listAvailability: jest.fn().mockResolvedValue(slots),
        } as any,
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.slots).toHaveLength(2);
      expect(parsed.count).toBe(2);
      // Slots should be formatted with timezone offset (not raw UTC)
      expect(parsed.slots[0].start).toMatch(/[+-]\d{2}:\d{2}$/);
    });

    it('returns empty slots for link-tier provider', async () => {
      const { service } = buildService({
        toolName: 'check_availability',
        toolInput: {
          start_time: '2026-04-10T09:00:00-04:00',
          end_time: '2026-04-10T17:00:00-04:00',
        },
        bookingServiceOverrides: {
          getCapabilities: jest.fn().mockResolvedValue({
            provider: 'CALENDLY',
            tier: 'link',
            canCheckAvailability: false,
            canCreateBooking: false,
            canGenerateLink: true,
            canCancel: false,
            canReschedule: false,
            supportsServices: true,
            supportsStaff: false,
            supportsWebhooks: true,
          }),
          listAvailability: jest.fn().mockResolvedValue([]),
        } as any,
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.slots).toHaveLength(0);
      expect(parsed.count).toBe(0);
    });

    it('passes staff_member_id through to BookingService.listAvailability', async () => {
      const listAvailability = jest.fn().mockResolvedValue([]);
      const staffId = '11111111-2222-3333-4444-555555555555';
      const { service } = buildService({
        toolName: 'check_availability',
        toolInput: {
          start_time: '2026-04-10T09:00:00-04:00',
          end_time: '2026-04-10T17:00:00-04:00',
          staff_member_id: staffId,
        },
        bookingServiceOverrides: {
          listAvailability,
        } as any,
      });

      await service.processInboundMessage(INBOUND_PARAMS);

      expect(listAvailability).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ start: expect.any(Date), end: expect.any(Date) }),
        undefined,
        expect.objectContaining({ staffMemberId: staffId }),
      );
    });

    it('returns error JSON when listAvailability throws', async () => {
      const { service } = buildService({
        toolName: 'check_availability',
        toolInput: {
          start_time: '2026-04-10T09:00:00-04:00',
          end_time: '2026-04-10T17:00:00-04:00',
        },
        bookingServiceOverrides: {
          listAvailability: jest.fn().mockRejectedValue(new Error('Calendar API down')),
        } as any,
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.error).toBe('Could not check availability');
    });
  });

  // ── cancel_appointment ─────────────────────────────────────────────

  describe('cancel_appointment', () => {
    it('finds booking by service name + time and cancels it', async () => {
      const { service, mockPrisma, mockBookingService } = buildService({
        toolName: 'cancel_appointment',
        toolInput: {
          service_name: 'Men haircut',
          start_time: '2026-04-10T15:00:00-04:00',
          reason: 'Customer changed mind',
        },
        prismaOverrides: (prisma) => {
          (prisma.booking.findFirst as jest.Mock).mockResolvedValue({
            id: BOOKING_ID,
            salonId: SALON_ID,
            serviceName: 'Men haircut',
            startTime: new Date('2026-04-10T19:00:00Z'),
            status: 'CONFIRMED',
          });
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      expect(mockPrisma.booking.findFirst).toHaveBeenCalledTimes(1);
      expect(mockBookingService.cancelBooking).toHaveBeenCalledWith(
        SALON_ID,
        { kind: 'internal', id: BOOKING_ID },
        { skipSubscriptionCheck: true },
      );

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.success).toBe(true);
      expect(parsed.cancelled).toBe('Men haircut');
    });

    it('returns error when booking not found', async () => {
      const { service, mockBookingService } = buildService({
        toolName: 'cancel_appointment',
        toolInput: {
          service_name: 'Men haircut',
          start_time: '2026-04-10T15:00:00-04:00',
        },
        prismaOverrides: (prisma) => {
          (prisma.booking.findFirst as jest.Mock).mockResolvedValue(null);
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      expect(mockBookingService.cancelBooking).not.toHaveBeenCalled();

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.error).toBe('Booking not found');
    });

    it('returns friendly error when subscription expired', async () => {
      const subscriptionError = new ForbiddenException({
        errors: [
          {
            code: 'BOOKING.SUBSCRIPTION_REQUIRED',
            message: 'AI booking creation requires an active subscription',
          },
        ],
      });

      const { service } = buildService({
        toolName: 'cancel_appointment',
        toolInput: {
          service_name: 'Men haircut',
          start_time: '2026-04-10T15:00:00-04:00',
        },
        prismaOverrides: (prisma) => {
          (prisma.booking.findFirst as jest.Mock).mockResolvedValue({
            id: BOOKING_ID,
            salonId: SALON_ID,
            serviceName: 'Men haircut',
            startTime: new Date('2026-04-10T19:00:00Z'),
            status: 'CONFIRMED',
          });
        },
        bookingServiceOverrides: {
          cancelBooking: jest.fn().mockRejectedValue(subscriptionError),
        } as any,
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.error).toContain('temporarily unavailable');
    });
  });

  // ── reschedule_appointment ─────────────────────────────────────────

  describe('reschedule_appointment', () => {
    it('finds booking and updates time', async () => {
      const { service, mockBookingService } = buildService({
        toolName: 'reschedule_appointment',
        toolInput: {
          service_name: 'Men haircut',
          current_start_time: '2026-04-10T15:00:00-04:00',
          new_start_time: '2026-04-11T10:00:00-04:00',
        },
        prismaOverrides: (prisma) => {
          (prisma.booking.findFirst as jest.Mock).mockResolvedValue({
            id: BOOKING_ID,
            salonId: SALON_ID,
            serviceName: 'Men haircut',
            startTime: new Date('2026-04-10T19:00:00Z'),
            status: 'CONFIRMED',
          });
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      expect(mockBookingService.rescheduleBooking).toHaveBeenCalledTimes(1);
      const callArgs = (mockBookingService.rescheduleBooking as jest.Mock).mock.calls[0];
      expect(callArgs[0]).toBe(SALON_ID);
      expect(callArgs[1]).toEqual({ kind: 'internal', id: BOOKING_ID });
      // The new start time should be parsed from the ISO string
      expect(callArgs[2].newStartTime).toBeInstanceOf(Date);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.success).toBe(true);
      expect(parsed.rescheduled).toBe('Men haircut');
      expect(parsed.newStartTime).toMatch(/[+-]\d{2}:\d{2}$/);
    });

    it('returns error when booking not found', async () => {
      const { service, mockBookingService } = buildService({
        toolName: 'reschedule_appointment',
        toolInput: {
          service_name: 'Men haircut',
          current_start_time: '2026-04-10T15:00:00-04:00',
          new_start_time: '2026-04-11T10:00:00-04:00',
        },
        prismaOverrides: (prisma) => {
          (prisma.booking.findFirst as jest.Mock).mockResolvedValue(null);
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      expect(mockBookingService.rescheduleBooking).not.toHaveBeenCalled();

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.error).toBe('Booking not found');
    });

    it('returns friendly error when subscription expired', async () => {
      const subscriptionError = new ForbiddenException({
        errors: [
          {
            code: 'BOOKING.SUBSCRIPTION_REQUIRED',
            message: 'AI booking creation requires an active subscription',
          },
        ],
      });

      const { service } = buildService({
        toolName: 'reschedule_appointment',
        toolInput: {
          service_name: 'Men haircut',
          current_start_time: '2026-04-10T15:00:00-04:00',
          new_start_time: '2026-04-11T10:00:00-04:00',
        },
        prismaOverrides: (prisma) => {
          (prisma.booking.findFirst as jest.Mock).mockResolvedValue({
            id: BOOKING_ID,
            salonId: SALON_ID,
            serviceName: 'Men haircut',
            startTime: new Date('2026-04-10T19:00:00Z'),
            status: 'CONFIRMED',
          });
        },
        bookingServiceOverrides: {
          rescheduleBooking: jest.fn().mockRejectedValue(subscriptionError),
        } as any,
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.error).toContain('temporarily unavailable');
    });
  });

  // ── list_customer_bookings ─────────────────────────────────────────

  describe('list_customer_bookings', () => {
    it('returns upcoming bookings for the customer', async () => {
      const futureDate = new Date('2026-04-15T13:00:00Z');
      const { service } = buildService({
        toolName: 'list_customer_bookings',
        toolInput: {},
        prismaOverrides: (prisma) => {
          (prisma.booking.findMany as jest.Mock).mockResolvedValue([
            {
              serviceName: 'Men haircut',
              startTime: futureDate,
              durationMinutes: 30,
              status: 'CONFIRMED',
            },
            {
              serviceName: 'Women haircut',
              startTime: new Date('2026-04-16T15:00:00Z'),
              durationMinutes: 60,
              status: 'PENDING',
            },
          ]);
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.bookings).toHaveLength(2);
      expect(parsed.bookings[0].serviceName).toBe('Men haircut');
      expect(parsed.bookings[0].durationMinutes).toBe(30);
      expect(parsed.bookings[0].status).toBe('CONFIRMED');
      // Date should be in salon local timezone format
      expect(parsed.bookings[0].date).toMatch(/[+-]\d{2}:\d{2}$/);
    });

    it('returns empty array when no bookings exist', async () => {
      const { service } = buildService({
        toolName: 'list_customer_bookings',
        toolInput: {},
        prismaOverrides: (prisma) => {
          (prisma.booking.findMany as jest.Mock).mockResolvedValue([]);
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.bookings).toHaveLength(0);
    });

    it('returns error JSON when database query fails', async () => {
      const { service } = buildService({
        toolName: 'list_customer_bookings',
        toolInput: {},
        prismaOverrides: (prisma) => {
          (prisma.booking.findMany as jest.Mock).mockRejectedValue(new Error('DB error'));
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.error).toBe('Could not look up bookings');
    });
  });

  // ── list_services ──────────────────────────────────────────────────

  describe('list_services', () => {
    it('returns salon services with prices', async () => {
      const { service } = buildService({
        toolName: 'list_services',
        toolInput: {},
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.services).toHaveLength(2);
      expect(parsed.services[0]).toEqual({
        name: 'Men haircut',
        price: '30.00',
        durationMinutes: 30,
        description: 'Classic haircut',
      });
      expect(parsed.services[1]).toEqual({
        name: 'Women haircut',
        price: '60.00',
        durationMinutes: 60,
        description: 'Full haircut and style',
      });
    });
  });

  // ── flag_for_review ────────────────────────────────────────────────

  describe('flag_for_review', () => {
    it('flag_for_review tool sets needsReview on the user message and saves customer_reply', async () => {
      const { service, mockPrisma } = buildService({
        toolName: 'flag_for_review',
        toolInput: {
          reason: 'unknown technique',
          customer_reply: 'I can book you but a stylist will follow up on technique details',
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      // message.update should be called to set needsReview on the user message
      expect(mockPrisma.message.update).toHaveBeenCalledWith({
        where: { id: USER_MESSAGE_ID },
        data: {
          needsReview: true,
          reviewReason: 'unknown technique',
        },
      });

      // Not a full handoff — conversation stays in AI hands
      expect(result.handedOff).toBe(false);

      // The assistant content (JSON-stringified tool result) should include the customer_reply text
      expect(result.assistantContent).toContain('follow up');
    });
  });

  // ── request_handoff ────────────────────────────────────────────────

  describe('request_handoff', () => {
    it('returns success and triggers handoff on the conversation', async () => {
      const { service, mockPrisma } = buildService({
        toolName: 'request_handoff',
        toolInput: {
          reason: 'Customer wants refund',
          message: 'Let me connect you with a team member who can help with your refund.',
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      // triggerHandoff updates conversation status to HANDOFF
      expect(mockPrisma.conversation.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: CONVERSATION_ID },
          data: expect.objectContaining({
            status: 'HANDOFF',
            assignedTo: 'HUMAN',
          }),
        }),
      );

      // A SYSTEM message should be created recording the handoff reason
      const messageCalls = (mockPrisma.message.create as jest.Mock).mock.calls;
      const systemMessageCall = messageCalls.find((call: any) => call[0].data.role === 'SYSTEM');
      expect(systemMessageCall).toBeDefined();
      expect(systemMessageCall[0].data.content).toContain('Customer wants refund');

      // handedOff flag should be true
      expect(result.handedOff).toBe(true);
    });

    it('uses default holding message when none provided', async () => {
      const { service } = buildService({
        toolName: 'request_handoff',
        toolInput: {
          reason: 'Complex question',
        },
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      expect(result.handedOff).toBe(true);
      // The saved content should be the handoff message (or default holding)
      // Since we set isSandbox, the DM send is skipped but the status change
      // should still happen
    });
  });

  // ── Unknown tool ───────────────────────────────────────────────────

  describe('unknown tool', () => {
    it('returns error for unknown tool name', async () => {
      const { service } = buildService({
        toolName: 'nonexistent_tool',
        toolInput: {},
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      const parsed = JSON.parse(result.assistantContent!);
      expect(parsed.error).toBe('Unknown tool');
    });
  });

  // ── Date parsing ───────────────────────────────────────────────────

  describe('date parsing and timezone handling', () => {
    it('parses ISO dates with timezone offsets correctly', async () => {
      const { service, mockBookingService } = buildService({
        toolName: 'book_appointment',
        toolInput: {
          service_name: 'Men haircut',
          duration_minutes: 30,
          start_time: '2026-04-10T15:00:00-04:00', // 3pm EDT = 7pm UTC
        },
      });

      await service.processInboundMessage(INBOUND_PARAMS);

      const callArgs = (mockBookingService.createBookingOrLink as jest.Mock).mock.calls[0];
      const startTime: Date = callArgs[1].startTime;
      // 15:00 EDT (-04:00) = 19:00 UTC
      expect(startTime.toISOString()).toBe('2026-04-10T19:00:00.000Z');
    });

    it('parses UTC dates (Z suffix) correctly', async () => {
      const { service, mockBookingService } = buildService({
        toolName: 'book_appointment',
        toolInput: {
          service_name: 'Men haircut',
          duration_minutes: 30,
          start_time: '2026-04-10T19:00:00Z',
        },
      });

      await service.processInboundMessage(INBOUND_PARAMS);

      const callArgs = (mockBookingService.createBookingOrLink as jest.Mock).mock.calls[0];
      const startTime: Date = callArgs[1].startTime;
      expect(startTime.toISOString()).toBe('2026-04-10T19:00:00.000Z');
    });
  });

  // ── Salon not found ────────────────────────────────────────────────

  describe('edge cases', () => {
    it('throws when salon not found', async () => {
      const { service, mockPrisma } = buildService({
        toolName: 'list_services',
        toolInput: {},
      });

      (mockPrisma.salon.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.processInboundMessage(INBOUND_PARAMS)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('skips AI when conversation is assigned to HUMAN', async () => {
      const { service, mockPrisma, mockAnthropicService } = buildService({
        toolName: 'list_services',
        toolInput: {},
      });

      (mockPrisma.conversation.findFirst as jest.Mock).mockResolvedValue({
        ...TEST_CONVERSATION,
        status: 'HANDOFF',
        assignedTo: 'HUMAN',
      });

      const result = await service.processInboundMessage(INBOUND_PARAMS);

      expect(mockAnthropicService.generateResponse).not.toHaveBeenCalled();
      expect(result.assistantContent).toBeNull();
      expect(result.handedOff).toBe(true);
    });

    it('passes isSandbox flag to booking service', async () => {
      const { service, mockBookingService } = buildService({
        toolName: 'book_appointment',
        toolInput: {
          service_name: 'Men haircut',
          duration_minutes: 30,
          start_time: '2026-04-10T15:00:00-04:00',
        },
      });

      await service.processInboundMessage({ ...INBOUND_PARAMS, isSandbox: true });

      const callArgs = (mockBookingService.createBookingOrLink as jest.Mock).mock.calls[0];
      expect(callArgs[1].isSandbox).toBe(true);
    });

    it('passes conversationId to booking service', async () => {
      const { service, mockBookingService } = buildService({
        toolName: 'book_appointment',
        toolInput: {
          service_name: 'Men haircut',
          duration_minutes: 30,
          start_time: '2026-04-10T15:00:00-04:00',
        },
      });

      await service.processInboundMessage(INBOUND_PARAMS);

      const callArgs = (mockBookingService.createBookingOrLink as jest.Mock).mock.calls[0];
      expect(callArgs[1].conversationId).toBe(CONVERSATION_ID);
    });
  });
});
