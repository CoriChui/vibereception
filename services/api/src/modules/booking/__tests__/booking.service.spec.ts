/* eslint-disable @typescript-eslint/no-unused-vars */
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import { BookingService } from '../booking.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { BookingProviderRegistry } from '../providers/booking-provider.registry';
import { StaffService } from '../../staff/staff.service';
import { LeadService } from '../../lead/lead.service';
import type { BookingProvider } from '../providers/booking-provider.interface';
import type {
  BookingCapabilities,
  BookingResult,
  CreateBookingParams,
  RescheduleParams,
} from '../types';

// ── Test ID prefix for easy cleanup ─────────────────────────────────

const TEST_PREFIX = 'test-bksvc';
const testId = () => `${TEST_PREFIX}-${randomUUID()}`;

// ── Mock provider factories ─────────────────────────────────────────

function createMockProvider(
  overrides: Partial<BookingProvider> & { id: BookingProvider['id'] },
): BookingProvider {
  return {
    displayName: `Mock ${overrides.id}`,
    tier: 'api',
    capabilities: {
      canCheckAvailability: true,
      canCreateBooking: true,
      canGenerateLink: false,
      canCancel: true,
      canReschedule: true,
      supportsServices: true,
      supportsStaff: false,
      supportsWebhooks: false,
    },
    getAuthUrl: jest.fn().mockReturnValue(''),
    handleCallback: jest.fn().mockResolvedValue(''),
    disconnect: jest.fn().mockResolvedValue(undefined),
    listAvailability: jest.fn().mockResolvedValue([]),
    listBookings: jest.fn().mockResolvedValue([]),
    createBookingOrLink: jest.fn().mockResolvedValue({
      type: 'booking',
      bookingId: testId(),
      confirmedAt: new Date(),
      serviceName: 'Test Service',
      startTime: new Date(),
      endTime: new Date(),
    } satisfies BookingResult),
    cancelBooking: jest.fn().mockResolvedValue(undefined),
    rescheduleBooking: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

// ── Test helpers ────────────────────────────────────────────────────

let prisma: PrismaService;

/** IDs accumulated during a test run for cleanup. */
const createdIds = {
  users: [] as string[],
  salons: [] as string[],
  subscriptions: [] as string[],
  bookings: [] as string[],
  services: [] as string[],
  connections: [] as string[],
  customers: [] as string[],
  conversations: [] as string[],
};

function trackId(table: keyof typeof createdIds, id: string) {
  createdIds[table].push(id);
  return id;
}

async function createTestSalon(opts?: {
  withSubscription?: boolean;
  subscriptionStatus?: string;
  trialEnd?: Date | null;
  businessHours?: Prisma.InputJsonValue;
  activeBookingProvider?: 'BUILT_IN' | 'CALENDLY' | 'GOOGLE_CALENDAR' | 'SQUARE' | 'APPLE_CALENDAR';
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

  const defaultBusinessHours = {
    monday: { open: true, start: '09:00', end: '17:00' },
    tuesday: { open: true, start: '09:00', end: '17:00' },
    wednesday: { open: true, start: '09:00', end: '17:00' },
    thursday: { open: true, start: '09:00', end: '17:00' },
    friday: { open: true, start: '09:00', end: '17:00' },
    saturday: { open: false, start: '09:00', end: '17:00' },
    sunday: { open: false, start: '09:00', end: '17:00' },
  };

  await prisma.salon.create({
    data: {
      id: salonId,
      name: 'Test Salon',
      userId,
      timezone: 'UTC',
      businessHours: opts?.businessHours ?? defaultBusinessHours,
      activeBookingProvider: opts?.activeBookingProvider ?? 'BUILT_IN',
    },
  });

  let subscriptionId: string | undefined;
  if (opts?.withSubscription !== false) {
    subscriptionId = trackId('subscriptions', testId());
    await prisma.subscription.create({
      data: {
        id: subscriptionId,
        userId,
        stripeSubscriptionId: `sub_${subscriptionId}`,
        stripePriceId: 'price_test',
        status: opts?.subscriptionStatus ?? 'active',
        currentPeriodStart: new Date('2026-01-01'),
        currentPeriodEnd: new Date('2026-12-31'),
        trialEnd: opts?.trialEnd !== undefined ? opts.trialEnd : null,
      },
    });
  }

  return { userId, salonId, subscriptionId };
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
    provider?: 'BUILT_IN' | 'CALENDLY' | 'GOOGLE_CALENDAR' | 'SQUARE' | 'APPLE_CALENDAR' | null;
  },
) {
  const bookingId = trackId('bookings', testId());
  const start = opts?.startTime ?? new Date('2026-06-15T10:00:00Z');
  const duration = opts?.durationMinutes ?? 60;
  const end = opts?.endTime ?? new Date(start.getTime() + duration * 60_000);

  await prisma.booking.create({
    data: {
      id: bookingId,
      salonId,
      serviceName: opts?.serviceName ?? 'Haircut',
      durationMinutes: duration,
      startTime: start,
      endTime: end,
      status: opts?.status ?? 'CONFIRMED',
      createdVia: 'AI_BOT',
      isSandbox: opts?.isSandbox ?? false,
      provider: opts?.provider ?? 'BUILT_IN',
    },
  });

  return bookingId;
}

async function createTestService(
  salonId: string,
  opts?: {
    name?: string;
    provider?: 'BUILT_IN' | 'CALENDLY' | 'GOOGLE_CALENDAR' | 'SQUARE' | 'APPLE_CALENDAR' | null;
    externalServiceId?: string;
    externalAccountId?: string;
    isActive?: boolean;
  },
) {
  const serviceId = trackId('services', testId());
  await prisma.salonService.create({
    data: {
      id: serviceId,
      salonId,
      name: opts?.name ?? 'Test Service',
      price: 50.0,
      durationMinutes: 60,
      isActive: opts?.isActive ?? true,
      provider: opts?.provider ?? null,
      externalServiceId: opts?.externalServiceId ?? null,
      externalAccountId: opts?.externalAccountId ?? null,
    },
  });
  return serviceId;
}

async function createTestConnection(
  salonId: string,
  opts: {
    provider: 'CALENDLY' | 'GOOGLE_CALENDAR' | 'SQUARE' | 'APPLE_CALENDAR';
    status?: 'ACTIVE' | 'EXPIRED' | 'REVOKED';
    externalAccountId?: string;
  },
) {
  const connectionId = trackId('connections', testId());
  await prisma.bookingConnection.create({
    data: {
      id: connectionId,
      salonId,
      provider: opts.provider,
      status: opts.status ?? 'ACTIVE',
      externalAccountId: opts.externalAccountId ?? `acct-${connectionId}`,
      encryptedAccessToken: 'test-encrypted-token',
    },
  });
  return connectionId;
}

async function cleanupTestData() {
  // Delete in reverse FK order to avoid constraint violations
  if (createdIds.bookings.length) {
    await prisma.booking.deleteMany({ where: { id: { in: createdIds.bookings } } });
  }
  if (createdIds.customers.length) {
    await prisma.customer.deleteMany({ where: { id: { in: createdIds.customers } } });
  }
  if (createdIds.conversations.length) {
    await prisma.conversation.deleteMany({ where: { id: { in: createdIds.conversations } } });
  }
  if (createdIds.services.length) {
    await prisma.salonService.deleteMany({ where: { id: { in: createdIds.services } } });
  }
  if (createdIds.connections.length) {
    await prisma.bookingConnection.deleteMany({ where: { id: { in: createdIds.connections } } });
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

  // Reset
  createdIds.users = [];
  createdIds.salons = [];
  createdIds.subscriptions = [];
  createdIds.bookings = [];
  createdIds.services = [];
  createdIds.connections = [];
  createdIds.customers = [];
  createdIds.conversations = [];
}

// ── Test suite ──────────────────────────────────────────────────────

describe('BookingService (integration)', () => {
  let moduleRef: TestingModule;
  let bookingService: BookingService;
  let registry: BookingProviderRegistry;

  let mockBuiltIn: BookingProvider;
  let mockCalendly: BookingProvider;

  beforeAll(async () => {
    // Real PrismaService connecting to the test database
    prisma = new PrismaService();
    await prisma.$connect();

    // Create mock providers
    mockBuiltIn = createMockProvider({ id: 'BUILT_IN' });
    mockCalendly = createMockProvider({
      id: 'CALENDLY',
      tier: 'api',
      capabilities: {
        canCheckAvailability: true,
        canCreateBooking: true,
        canGenerateLink: true,
        canCancel: true,
        canReschedule: false,
        supportsServices: true,
        supportsStaff: false,
        supportsWebhooks: true,
      },
      createBookingOrLink: jest.fn().mockResolvedValue({
        type: 'booking',
        bookingId: 'test-booking-id',
        confirmedAt: new Date(),
        serviceName: 'Test Service',
        startTime: new Date(),
        endTime: new Date(),
      } satisfies BookingResult),
    });

    // Build the testing module with real Prisma + mock registry
    registry = new BookingProviderRegistry(
      null as never,
      {
        get: () => ({ enabledProviders: ['BUILT_IN', 'CALENDLY'] }),
      } as never,
    );
    // Manually set up the providers map through the register method
    registry.register('BUILT_IN', null as never);
    registry.register('CALENDLY', null as never);

    // Override resolve to return our mocks
    jest.spyOn(registry, 'resolve').mockImplementation((provider) => {
      if (provider === 'BUILT_IN') return mockBuiltIn;
      if (provider === 'CALENDLY') return mockCalendly;
      throw new Error(`No mock for ${provider}`);
    });

    moduleRef = await Test.createTestingModule({
      providers: [
        BookingService,
        { provide: PrismaService, useValue: prisma },
        { provide: BookingProviderRegistry, useValue: registry },
        StaffService,
        LeadService,
      ],
    }).compile();

    bookingService = moduleRef.get(BookingService);
  });

  afterEach(async () => {
    await cleanupTestData();
    jest.clearAllMocks();
  });

  afterAll(async () => {
    // Final safety cleanup — catch anything leaked by a failing test
    await cleanupTestData();
    await prisma.$disconnect();
    await moduleRef.close();
  });

  // ════════════════════════════════════════════════════════════════════
  // 1. Provider switching
  // ════════════════════════════════════════════════════════════════════

  describe('switchProvider', () => {
    it('should switch from BUILT_IN to CALENDLY and deactivate old services', async () => {
      const { salonId } = await createTestSalon();

      // Create services tied to BUILT_IN
      const svc1 = await createTestService(salonId, { provider: 'BUILT_IN', name: 'Haircut' });
      const svc2 = await createTestService(salonId, { provider: 'BUILT_IN', name: 'Color' });

      // Also register CALENDLY in the mock registry so `has` returns true
      // (already done in beforeAll)

      const result = await bookingService.switchProvider(salonId, 'CALENDLY');

      expect(result.activeProvider).toBe('CALENDLY');

      // BUILT_IN services should be deactivated
      const services = await prisma.salonService.findMany({
        where: { id: { in: [svc1, svc2] } },
      });
      expect(services.every((s) => s.isActive === false)).toBe(true);

      // Salon record should reflect the new provider
      const salon = await prisma.salon.findUnique({ where: { id: salonId } });
      expect(salon?.activeBookingProvider).toBe('CALENDLY');
    });

    it('should reactivate services when switching back with matching externalAccountId', async () => {
      const { salonId } = await createTestSalon({ activeBookingProvider: 'CALENDLY' });
      const externalAcct = `acct-${testId()}`;

      // Create a connection for BUILT_IN (won't exist normally, but for switching
      // back to CALENDLY we need a CALENDLY connection)
      // Actually: create CALENDLY services, switch to BUILT_IN, then back to CALENDLY
      // Let's set up the right way:

      // Services originally from CALENDLY
      const svc1 = await createTestService(salonId, {
        provider: 'CALENDLY',
        name: 'Calendly Cut',
        externalAccountId: externalAcct,
        externalServiceId: `ext-svc-${testId()}`,
      });

      // Connection for CALENDLY with matching account
      await createTestConnection(salonId, {
        provider: 'CALENDLY',
        externalAccountId: externalAcct,
      });

      // Switch to BUILT_IN (deactivates CALENDLY services)
      await bookingService.switchProvider(salonId, 'BUILT_IN');

      const deactivated = await prisma.salonService.findUnique({ where: { id: svc1 } });
      expect(deactivated?.isActive).toBe(false);

      // Now we need to re-create the connection since switchProvider revokes it
      // and the unique constraint means we need to delete + recreate.
      // Actually, switchProvider only updateMany to REVOKED, doesn't delete.
      // But bookingConnection.salonId is @unique, so only one row exists.
      // The connection still exists — just status=REVOKED. But the resolve
      // check in switchProvider looks for bookingConnection by salonId (findUnique)
      // and checks if provider matches — it doesn't filter by status.

      // Switch back to CALENDLY — should reactivate services
      // First update the connection back to CALENDLY provider (it was revoked)
      await prisma.bookingConnection.updateMany({
        where: { salonId },
        data: { status: 'ACTIVE', provider: 'CALENDLY' },
      });

      const result = await bookingService.switchProvider(salonId, 'CALENDLY');

      expect(result.activeProvider).toBe('CALENDLY');
      expect(result.reactivatedCount).toBe(1);

      const reactivated = await prisma.salonService.findUnique({ where: { id: svc1 } });
      expect(reactivated?.isActive).toBe(true);
    });

    it('should NOT reactivate services when switching to a different account', async () => {
      const { salonId } = await createTestSalon({ activeBookingProvider: 'CALENDLY' });

      const originalAcct = `acct-original-${testId()}`;
      const differentAcct = `acct-different-${testId()}`;

      // Services from original CALENDLY account
      const svc1 = await createTestService(salonId, {
        provider: 'CALENDLY',
        name: 'Old Calendly Cut',
        externalAccountId: originalAcct,
        externalServiceId: `ext-${testId()}`,
      });

      // Connection now points to a DIFFERENT account
      await createTestConnection(salonId, {
        provider: 'CALENDLY',
        externalAccountId: differentAcct,
      });

      // Switch to BUILT_IN first (deactivates CALENDLY services)
      await bookingService.switchProvider(salonId, 'BUILT_IN');

      const deactivated = await prisma.salonService.findUnique({ where: { id: svc1 } });
      expect(deactivated?.isActive).toBe(false);

      // Restore connection to CALENDLY with the different account
      await prisma.bookingConnection.updateMany({
        where: { salonId },
        data: { status: 'ACTIVE', provider: 'CALENDLY', externalAccountId: differentAcct },
      });

      // Switch back — services should stay deactivated because account differs
      const result = await bookingService.switchProvider(salonId, 'CALENDLY');

      expect(result.activeProvider).toBe('CALENDLY');
      expect(result.reactivatedCount).toBe(0);

      const stillDeactivated = await prisma.salonService.findUnique({ where: { id: svc1 } });
      expect(stillDeactivated?.isActive).toBe(false);
    });

    it('should allow switching to BUILT_IN without business hours', async () => {
      const { salonId } = await createTestSalon({
        activeBookingProvider: 'CALENDLY',
        businessHours: {},
      });

      const result = await bookingService.switchProvider(salonId, 'BUILT_IN');
      expect(result.activeProvider).toBe('BUILT_IN');
    });

    it('should reject switching to an unregistered provider', async () => {
      const { salonId } = await createTestSalon();

      await expect(
        bookingService.switchProvider(salonId, 'GOOGLE_CALENDAR' as never),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // 2. Booking creation
  // ════════════════════════════════════════════════════════════════════

  describe('createBookingOrLink', () => {
    it('should create a booking via Built-in and return type "booking"', async () => {
      const { salonId } = await createTestSalon();
      const startTime = new Date('2026-07-20T10:00:00Z');

      // Make the mock return a proper booking result
      const expectedResult: BookingResult = {
        type: 'booking',
        bookingId: testId(),
        confirmedAt: new Date(),
        serviceName: 'Haircut',
        startTime,
        endTime: new Date(startTime.getTime() + 60 * 60_000),
      };
      (mockBuiltIn.createBookingOrLink as jest.Mock).mockResolvedValueOnce(expectedResult);

      const params: CreateBookingParams = {
        serviceName: 'Haircut',
        durationMinutes: 60,
        startTime,
        customerName: 'Jane Doe',
      };

      const result = await bookingService.createBookingOrLink(salonId, params);

      expect(result.type).toBe('booking');
      if (result.type === 'booking') {
        expect(result.serviceName).toBe('Haircut');
      }
      expect(mockBuiltIn.createBookingOrLink).toHaveBeenCalledWith(salonId, params);
    });

    it('should detect cross-provider conflicts and return "handoff"', async () => {
      const { salonId } = await createTestSalon();

      // Insert an existing booking at 10:00-11:00
      await createTestBooking(salonId, {
        startTime: new Date('2026-07-20T10:00:00Z'),
        endTime: new Date('2026-07-20T11:00:00Z'),
        durationMinutes: 60,
        serviceName: 'Existing Cut',
      });

      // Try to book overlapping time: 10:30-11:30
      const params: CreateBookingParams = {
        serviceName: 'New Cut',
        durationMinutes: 60,
        startTime: new Date('2026-07-20T10:30:00Z'),
        customerName: 'Conflict Customer',
      };

      const result = await bookingService.createBookingOrLink(salonId, params);

      expect(result.type).toBe('handoff');
      if (result.type === 'handoff') {
        expect(result.reason).toContain('conflicts with an existing');
      }
      // The adapter should NOT have been called — conflict caught before dispatch
      expect(mockBuiltIn.createBookingOrLink).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException without active subscription (non-sandbox)', async () => {
      const { salonId } = await createTestSalon({ withSubscription: false });

      const params: CreateBookingParams = {
        serviceName: 'Haircut',
        durationMinutes: 60,
        startTime: new Date('2026-07-20T14:00:00Z'),
      };

      await expect(bookingService.createBookingOrLink(salonId, params)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('should succeed without subscription when isSandbox is true', async () => {
      const { salonId } = await createTestSalon({ withSubscription: false });
      const startTime = new Date('2026-07-20T14:00:00Z');

      const expectedResult: BookingResult = {
        type: 'booking',
        bookingId: testId(),
        confirmedAt: new Date(),
        serviceName: 'Sandbox Cut',
        startTime,
        endTime: new Date(startTime.getTime() + 30 * 60_000),
      };
      (mockBuiltIn.createBookingOrLink as jest.Mock).mockResolvedValueOnce(expectedResult);

      const params: CreateBookingParams = {
        serviceName: 'Sandbox Cut',
        durationMinutes: 30,
        startTime,
        isSandbox: true,
      };

      const result = await bookingService.createBookingOrLink(salonId, params);

      expect(result.type).toBe('booking');
    });

    it('should not conflict with sandbox bookings when creating a real booking', async () => {
      const { salonId } = await createTestSalon();

      // Insert a sandbox booking at 10:00-11:00
      await createTestBooking(salonId, {
        startTime: new Date('2026-07-20T10:00:00Z'),
        endTime: new Date('2026-07-20T11:00:00Z'),
        durationMinutes: 60,
        serviceName: 'Sandbox Booking',
        isSandbox: true,
      });

      const expectedResult: BookingResult = {
        type: 'booking',
        bookingId: testId(),
        confirmedAt: new Date(),
        serviceName: 'Real Booking',
        startTime: new Date('2026-07-20T10:00:00Z'),
        endTime: new Date('2026-07-20T11:00:00Z'),
      };
      (mockBuiltIn.createBookingOrLink as jest.Mock).mockResolvedValueOnce(expectedResult);

      // Real booking at the same time should NOT conflict (sandbox is separate)
      const params: CreateBookingParams = {
        serviceName: 'Real Booking',
        durationMinutes: 60,
        startTime: new Date('2026-07-20T10:00:00Z'),
      };

      const result = await bookingService.createBookingOrLink(salonId, params);

      // No conflict because the existing booking is sandbox and params.isSandbox
      // defaults to false — the conflict query filters by isSandbox matching.
      expect(result.type).toBe('booking');
    });

    it('should throw ForbiddenException when trial subscription has expired', async () => {
      const { salonId } = await createTestSalon({
        subscriptionStatus: 'trialing',
        trialEnd: new Date('2025-01-01'), // expired
      });

      const params: CreateBookingParams = {
        serviceName: 'Haircut',
        durationMinutes: 60,
        startTime: new Date('2026-07-20T14:00:00Z'),
      };

      await expect(bookingService.createBookingOrLink(salonId, params)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // 3. Cancel
  // ════════════════════════════════════════════════════════════════════

  describe('cancelBooking', () => {
    it('should cancel a CONFIRMED booking', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'CONFIRMED' });

      await bookingService.cancelBooking(salonId, { kind: 'internal', id: bookingId });

      // The mock adapter was called (terminal-status guard passed)
      expect(mockBuiltIn.cancelBooking).toHaveBeenCalledWith(salonId, {
        kind: 'internal',
        id: bookingId,
      });
    });

    it('should cancel a PENDING booking', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'PENDING' });

      await bookingService.cancelBooking(salonId, { kind: 'internal', id: bookingId });

      expect(mockBuiltIn.cancelBooking).toHaveBeenCalled();
    });

    it('should throw when cancelling a CANCELLED booking (terminal state)', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'CANCELLED' });

      await expect(
        bookingService.cancelBooking(salonId, { kind: 'internal', id: bookingId }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw when cancelling a COMPLETED booking (terminal state)', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'COMPLETED' });

      await expect(
        bookingService.cancelBooking(salonId, { kind: 'internal', id: bookingId }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw when cancelling a NO_SHOW booking (terminal state)', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'NO_SHOW' });

      await expect(
        bookingService.cancelBooking(salonId, { kind: 'internal', id: bookingId }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw NotFoundException for a booking that does not exist', async () => {
      const { salonId } = await createTestSalon();
      const fakeId = testId();

      await expect(
        bookingService.cancelBooking(salonId, { kind: 'internal', id: fakeId }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException without active subscription', async () => {
      const { salonId } = await createTestSalon({ withSubscription: false });
      const bookingId = await createTestBooking(salonId, { status: 'CONFIRMED' });

      await expect(
        bookingService.cancelBooking(salonId, { kind: 'internal', id: bookingId }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // 4. Reschedule
  // ════════════════════════════════════════════════════════════════════

  describe('rescheduleBooking', () => {
    it('should reschedule a CONFIRMED booking', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, {
        status: 'CONFIRMED',
        startTime: new Date('2026-07-20T10:00:00Z'),
      });

      const newParams: RescheduleParams = {
        newStartTime: new Date('2026-07-20T14:00:00Z'),
        newDurationMinutes: 60,
      };

      await bookingService.rescheduleBooking(
        salonId,
        { kind: 'internal', id: bookingId },
        newParams,
      );

      expect(mockBuiltIn.rescheduleBooking).toHaveBeenCalledWith(
        salonId,
        { kind: 'internal', id: bookingId },
        newParams,
      );
    });

    it('should reschedule a PENDING booking', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'PENDING' });

      const newParams: RescheduleParams = {
        newStartTime: new Date('2026-07-20T16:00:00Z'),
      };

      await bookingService.rescheduleBooking(
        salonId,
        { kind: 'internal', id: bookingId },
        newParams,
      );

      expect(mockBuiltIn.rescheduleBooking).toHaveBeenCalled();
    });

    it('should throw when rescheduling a CANCELLED booking (terminal state)', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'CANCELLED' });

      await expect(
        bookingService.rescheduleBooking(
          salonId,
          { kind: 'internal', id: bookingId },
          { newStartTime: new Date('2026-07-20T16:00:00Z') },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw when rescheduling a COMPLETED booking (terminal state)', async () => {
      const { salonId } = await createTestSalon();
      const bookingId = await createTestBooking(salonId, { status: 'COMPLETED' });

      await expect(
        bookingService.rescheduleBooking(
          salonId,
          { kind: 'internal', id: bookingId },
          { newStartTime: new Date('2026-07-20T16:00:00Z') },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw ForbiddenException without active subscription', async () => {
      const { salonId } = await createTestSalon({ withSubscription: false });
      const bookingId = await createTestBooking(salonId, { status: 'CONFIRMED' });

      await expect(
        bookingService.rescheduleBooking(
          salonId,
          { kind: 'internal', id: bookingId },
          { newStartTime: new Date('2026-07-20T16:00:00Z') },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw NotFoundException for booking from a different salon', async () => {
      const { salonId: salon1 } = await createTestSalon();
      const { salonId: salon2 } = await createTestSalon();
      const bookingId = await createTestBooking(salon1, { status: 'CONFIRMED' });

      // Try to reschedule salon1's booking via salon2
      await expect(
        bookingService.rescheduleBooking(
          salon2,
          { kind: 'internal', id: bookingId },
          { newStartTime: new Date('2026-07-20T16:00:00Z') },
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // 5. Refresh
  // ════════════════════════════════════════════════════════════════════

  describe('refreshBookings', () => {
    it('should return 0 for Built-in (no importHistoricalBookings method)', async () => {
      const { salonId } = await createTestSalon();

      // The mock built-in does not have importHistoricalBookings
      const result = await bookingService.refreshBookings(salonId);

      expect(result).toBe(0);
    });

    it('should return count from provider that has importHistoricalBookings', async () => {
      const { salonId } = await createTestSalon({ activeBookingProvider: 'CALENDLY' });

      // Add importHistoricalBookings to the mock calendly
      const mockCalendlyWithImport = mockCalendly as unknown as Record<string, unknown>;
      mockCalendlyWithImport.importHistoricalBookings = jest.fn().mockResolvedValue(5);

      const result = await bookingService.refreshBookings(salonId);

      expect(result).toBe(5);
      expect(mockCalendlyWithImport.importHistoricalBookings).toHaveBeenCalledWith(salonId);

      // Clean up
      delete mockCalendlyWithImport.importHistoricalBookings;
    });

    it('should handle object return value { bookings: N } from importHistoricalBookings', async () => {
      const { salonId } = await createTestSalon({ activeBookingProvider: 'CALENDLY' });

      // Square-style return
      const mockCalendlyWithImport = mockCalendly as unknown as Record<string, unknown>;
      mockCalendlyWithImport.importHistoricalBookings = jest
        .fn()
        .mockResolvedValue({ customers: 3, bookings: 7 });

      const result = await bookingService.refreshBookings(salonId);

      expect(result).toBe(7);

      // Clean up
      delete mockCalendlyWithImport.importHistoricalBookings;
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // 6. Capabilities + provider resolution
  // ════════════════════════════════════════════════════════════════════

  describe('getCapabilities', () => {
    it('should return capabilities for Built-in provider', async () => {
      const { salonId } = await createTestSalon();

      const caps = await bookingService.getCapabilities(salonId);

      expect(caps).not.toBeNull();
      expect(caps!.provider).toBe('BUILT_IN');
      expect(caps!.canCreateBooking).toBe(true);
    });

    it('should return capabilities for Calendly provider', async () => {
      const { salonId } = await createTestSalon({ activeBookingProvider: 'CALENDLY' });

      const caps = await bookingService.getCapabilities(salonId);

      expect(caps).not.toBeNull();
      expect(caps!.provider).toBe('CALENDLY');
      expect(caps!.tier).toBe('api');
      expect(caps!.canGenerateLink).toBe(true);
      expect(caps!.canCreateBooking).toBe(true);
    });
  });

  describe('getActiveProvider', () => {
    it('should return the active provider for a salon', async () => {
      const { salonId } = await createTestSalon({ activeBookingProvider: 'CALENDLY' });

      const provider = await bookingService.getActiveProvider(salonId);

      expect(provider).toBe('CALENDLY');
    });

    it('should throw NotFoundException for non-existent salon', async () => {
      await expect(bookingService.getActiveProvider(testId())).rejects.toThrow(NotFoundException);
    });
  });

  // ════════════════════════════════════════════════════════════════════
  // Per-staff conflict detection
  // ════════════════════════════════════════════════════════════════════

  // Mock adapters don't persist to Booking, so these tests seed the DB
  // directly and then verify the conflict check runs correctly before
  // dispatch. The real per-persistence e2e is covered in e2e-booking-flows.
  describe('createBookingOrLink — per-staff conflict detection', () => {
    async function seedConflictingBooking(
      salonId: string,
      startTime: Date,
      staffMemberId: string | null,
    ) {
      return prisma.booking.create({
        data: {
          salonId,
          serviceName: 'Haircut',
          durationMinutes: 30,
          startTime,
          endTime: new Date(startTime.getTime() + 30 * 60_000),
          status: 'CONFIRMED',
          createdVia: 'AI_BOT',
          provider: 'BUILT_IN',
          staffMemberId,
          staffMemberName: staffMemberId ? 'Existing' : null,
        },
      });
    }

    it('allows a different staff to book the same slot', async () => {
      const { salonId } = await createTestSalon();
      const staffA = await prisma.staffMember.create({ data: { salonId, name: 'Alice' } });
      const staffB = await prisma.staffMember.create({ data: { salonId, name: 'Beth' } });
      const startTime = new Date('2026-06-01T10:00:00Z');

      await seedConflictingBooking(salonId, startTime, staffA.id);

      const result = await bookingService.createBookingOrLink(
        salonId,
        { serviceName: 'Haircut', startTime, durationMinutes: 30, staffMemberId: staffB.id },
        { skipSubscriptionCheck: true },
      );
      expect(result.type).toBe('booking');
    });

    it('rejects same-staff double-booking as handoff', async () => {
      const { salonId } = await createTestSalon();
      const staff = await prisma.staffMember.create({ data: { salonId, name: 'Carlos' } });
      const startTime = new Date('2026-06-02T10:00:00Z');

      await seedConflictingBooking(salonId, startTime, staff.id);

      const result = await bookingService.createBookingOrLink(
        salonId,
        { serviceName: 'Haircut', startTime, durationMinutes: 30, staffMemberId: staff.id },
        { skipSubscriptionCheck: true },
      );
      expect(result.type).toBe('handoff');
    });

    it('salon-wide conflict still applies when no staff is assigned', async () => {
      const { salonId } = await createTestSalon();
      const startTime = new Date('2026-06-03T10:00:00Z');

      await seedConflictingBooking(salonId, startTime, null);

      const result = await bookingService.createBookingOrLink(
        salonId,
        { serviceName: 'Haircut', startTime, durationMinutes: 30 },
        { skipSubscriptionCheck: true },
      );
      expect(result.type).toBe('handoff');
    });

    it('assigning staff does NOT conflict with a pre-existing unassigned booking', async () => {
      // Because NULL is distinct in UNIQUE indexes and our per-staff scope
      // restricts to matching staffMemberId, an unassigned legacy booking
      // doesn't block a new staff-assigned booking at the same time. This
      // is intentional per the design — salon-wide conflicts only apply
      // to new bookings that are also unassigned.
      const { salonId } = await createTestSalon();
      const staff = await prisma.staffMember.create({ data: { salonId, name: 'Dana' } });
      const startTime = new Date('2026-06-04T10:00:00Z');

      await seedConflictingBooking(salonId, startTime, null);

      const result = await bookingService.createBookingOrLink(
        salonId,
        { serviceName: 'Haircut', startTime, durationMinutes: 30, staffMemberId: staff.id },
        { skipSubscriptionCheck: true },
      );
      expect(result.type).toBe('booking');
    });
  });
});
