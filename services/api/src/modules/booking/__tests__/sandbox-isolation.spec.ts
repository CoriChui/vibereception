/**
 * Sandbox isolation tests.
 *
 * Bug repro: the `double_booking_guard` partial unique index did not
 * include `is_sandbox`, so a Playground (sandbox=true) booking against
 * the same (salon, start_time, service, staff) tuple as an existing real
 * (sandbox=false) booking would:
 *   1. Pass the BookingService service-layer conflict check (partitioned
 *      on is_sandbox).
 *   2. POST to the external calendar successfully (phantom event!).
 *   3. Fail at prisma.booking.create with P2002 because the DB guard
 *      wasn't partitioned, so the catch path returned an empty bookingId
 *      — the AI told the customer "confirmed" on a ghost booking.
 *
 * After migration 20260415174424_double_booking_guard_sandbox_isolation
 * the index includes is_sandbox. These tests pin the new behavior end
 * to end against the dev database: sandbox and real bookings can co-exist
 * on the same slot, and real+real same-slot still blocks.
 *
 * Also covers the adapter pre-check: GoogleCalendarBookingProvider now
 * runs a DB lookup BEFORE calling Google so concurrent attempts that
 * slip past the service-layer check can't leak phantom external events.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { BookingService } from '../booking.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { BookingProviderRegistry } from '../providers/booking-provider.registry';
import { StaffService } from '../../staff/staff.service';
import { LeadService } from '../../lead/lead.service';
import { GoogleCalendarBookingProvider } from '../providers/google-calendar.provider';
import type { BookingProvider } from '../providers/booking-provider.interface';
import type { BookingResult, CreateBookingParams } from '../types';

const TEST_PREFIX = 'test-sandbox-iso';
const testId = () => `${TEST_PREFIX}-${randomUUID()}`;

let prisma: PrismaService;

async function createSalon(): Promise<{ userId: string; salonId: string }> {
  const userId = testId();
  const salonId = testId();
  await prisma.user.create({
    data: { id: userId, email: `${userId}@test.local`, name: 'Sandbox Iso' },
  });
  await prisma.salon.create({
    data: {
      id: salonId,
      name: 'Sandbox Iso Salon',
      userId,
      timezone: 'UTC',
      activeBookingProvider: 'BUILT_IN',
      businessHours: {
        monday: { open: true, start: '00:00', end: '23:59' },
        tuesday: { open: true, start: '00:00', end: '23:59' },
        wednesday: { open: true, start: '00:00', end: '23:59' },
        thursday: { open: true, start: '00:00', end: '23:59' },
        friday: { open: true, start: '00:00', end: '23:59' },
        saturday: { open: true, start: '00:00', end: '23:59' },
        sunday: { open: true, start: '00:00', end: '23:59' },
      },
    },
  });
  return { userId, salonId };
}

async function createStaff(salonId: string, name: string) {
  return prisma.staffMember.create({ data: { salonId, name } });
}

// Persisting Built-in mock — writes real rows so we actually exercise the
// DB double-booking guard index.
function makePersistingMock(): BookingProvider {
  return {
    id: 'BUILT_IN',
    displayName: 'Mock Built-in',
    tier: 'api',
    capabilities: {
      canCheckAvailability: true,
      canCreateBooking: true,
      canGenerateLink: false,
      canCancel: true,
      canReschedule: true,
      supportsServices: false,
      supportsStaff: true,
      supportsWebhooks: false,
    },
    getAuthUrl: jest.fn().mockReturnValue(''),
    handleCallback: jest.fn().mockResolvedValue(''),
    disconnect: jest.fn().mockResolvedValue(undefined),
    listAvailability: jest.fn().mockResolvedValue([]),
    listBookings: jest.fn().mockResolvedValue([]),
    createBookingOrLink: jest.fn(async (salonId: string, params: CreateBookingParams) => {
      const endTime = new Date(params.startTime.getTime() + params.durationMinutes * 60_000);
      const booking = await prisma.booking.create({
        data: {
          salonId,
          provider: 'BUILT_IN',
          serviceName: params.serviceName,
          durationMinutes: params.durationMinutes,
          startTime: params.startTime,
          endTime,
          status: 'CONFIRMED',
          createdVia: 'AI_BOT',
          staffMemberId: params.staffMemberId ?? null,
          staffMemberName: params.staffMemberName ?? null,
          isSandbox: params.isSandbox ?? false,
          notes: params.notes ?? null,
        },
      });
      return {
        type: 'booking',
        bookingId: booking.id,
        confirmedAt: booking.createdAt,
        serviceName: booking.serviceName,
        startTime: booking.startTime,
        endTime: booking.endTime,
      } satisfies BookingResult;
    }),
  };
}

describe('Sandbox isolation — double_booking_guard partitioning', () => {
  let moduleRef: TestingModule;
  let service: BookingService;
  let registry: BookingProviderRegistry;
  const mockProvider = makePersistingMock();

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();

    registry = new BookingProviderRegistry(
      null as never,
      {
        get: () => ({
          enabledProviders: ['BUILT_IN', 'CALENDLY', 'GOOGLE_CALENDAR', 'SQUARE', 'APPLE_CALENDAR'],
        }),
      } as never,
    );
    registry.register('BUILT_IN', class {} as never);
    jest.spyOn(registry, 'resolve').mockReturnValue(mockProvider);

    moduleRef = await Test.createTestingModule({
      providers: [
        BookingService,
        { provide: PrismaService, useValue: prisma },
        { provide: BookingProviderRegistry, useValue: registry },
        StaffService,
        LeadService,
      ],
    }).compile();

    service = moduleRef.get(BookingService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: TEST_PREFIX } } });
    await prisma.$disconnect();
    await moduleRef.close();
  });

  // ══════════════════════════════════════════════════════════════════
  // DB-level guard partitioning (post-migration)
  // ══════════════════════════════════════════════════════════════════

  describe('DB guard: is_sandbox partitions the unique index', () => {
    it('allows a sandbox booking that duplicates a real booking (same staff + slot + service)', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Petya');
      const startTime = new Date('2026-04-22T18:00:00Z');

      // Real booking first (direct DB write — bypasses service-layer check
      // to confirm the DB-level guard partitions correctly on its own).
      await prisma.booking.create({
        data: {
          salonId,
          provider: 'BUILT_IN',
          serviceName: 'Haircut',
          durationMinutes: 60,
          startTime,
          endTime: new Date(startTime.getTime() + 60 * 60_000),
          status: 'CONFIRMED',
          createdVia: 'AI_BOT',
          staffMemberId: staff.id,
          staffMemberName: staff.name,
          isSandbox: false,
        },
      });

      // Sandbox booking — same tuple, different is_sandbox. Must succeed.
      await expect(
        prisma.booking.create({
          data: {
            salonId,
            provider: 'BUILT_IN',
            serviceName: 'Haircut',
            durationMinutes: 60,
            startTime,
            endTime: new Date(startTime.getTime() + 60 * 60_000),
            status: 'CONFIRMED',
            createdVia: 'AI_BOT',
            staffMemberId: staff.id,
            staffMemberName: staff.name,
            isSandbox: true,
          },
        }),
      ).resolves.toMatchObject({ isSandbox: true });
    });

    it('still rejects real+real collision on the same (staff, slot, service) tuple', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Petya2');
      const startTime = new Date('2026-04-22T18:00:00Z');

      await prisma.booking.create({
        data: {
          salonId,
          provider: 'BUILT_IN',
          serviceName: 'Haircut',
          durationMinutes: 60,
          startTime,
          endTime: new Date(startTime.getTime() + 60 * 60_000),
          status: 'CONFIRMED',
          createdVia: 'AI_BOT',
          staffMemberId: staff.id,
          staffMemberName: staff.name,
          isSandbox: false,
        },
      });

      await expect(
        prisma.booking.create({
          data: {
            salonId,
            provider: 'BUILT_IN',
            serviceName: 'Haircut',
            durationMinutes: 60,
            startTime,
            endTime: new Date(startTime.getTime() + 60 * 60_000),
            status: 'CONFIRMED',
            createdVia: 'AI_BOT',
            staffMemberId: staff.id,
            staffMemberName: staff.name,
            isSandbox: false,
          },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // Service-layer behavior with the new partitioning
  // ══════════════════════════════════════════════════════════════════

  describe('BookingService: sandbox path coexists with real bookings', () => {
    it('allows a sandbox booking over a real same-staff slot (regression from the original bug)', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Petya3');
      const startTime = new Date('2026-04-22T18:00:00Z');

      // Real booking via service — is_sandbox defaults to false.
      const real = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime,
          durationMinutes: 60,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );
      expect(real.type).toBe('booking');

      // Sandbox booking — same staff + slot. Should succeed, not handoff.
      const sandbox = await service.createBookingOrLink(salonId, {
        serviceName: 'Haircut',
        startTime,
        durationMinutes: 60,
        staffMemberId: staff.id,
        isSandbox: true,
      });
      expect(sandbox.type).toBe('booking');
    });

    it('real+real same-staff slot still blocks at the service layer (never reaches adapter)', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Petya4');
      const startTime = new Date('2026-04-22T18:00:00Z');

      await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime,
          durationMinutes: 60,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );

      const second = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime,
          durationMinutes: 60,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );
      expect(second.type).toBe('handoff');
    });
  });
});

// ══════════════════════════════════════════════════════════════════════
// Adapter pre-check (defense in depth)
// ══════════════════════════════════════════════════════════════════════

describe('GoogleCalendarBookingProvider — guard pre-check', () => {
  it('returns handoff (and does NOT call Google) when a DB collision exists on the same isSandbox bucket', async () => {
    const mockConnection = {
      id: 'conn-1',
      salonId: 'salon-1',
      provider: 'GOOGLE_CALENDAR' as const,
      encryptedAccessToken: 'x:y:z',
      encryptedRefreshToken: null,
      tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      config: { calendarId: 'primary' },
    };

    const bookingCreate = jest.fn();
    const bookingFindFirst = jest.fn().mockResolvedValue({
      serviceName: 'Haircut',
      startTime: new Date('2026-04-22T18:00:00Z'),
      staffMemberName: 'Petya',
    });

    const mockPrisma = {
      booking: { create: bookingCreate, findFirst: bookingFindFirst },
      salon: { findUnique: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
      customer: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      bookingConnection: { findFirst: jest.fn() },
    } as unknown as PrismaService;

    const mockConfig = {
      get: jest.fn().mockReturnValue('0'.repeat(64)),
    } as unknown as ConfigService;

    const mockRegistry = {
      register: jest.fn(),
      resolve: jest.fn(),
      isEnabled: jest.fn().mockReturnValue(true),
    } as unknown as BookingProviderRegistry;

    const provider = new GoogleCalendarBookingProvider(
      mockPrisma,
      mockConfig as never,
      mockRegistry,
    );

    // No auth-plumbing mocks needed: the pre-check short-circuits before
    // any OAuth / token / fetch work.
    void mockConnection;

    const fetchSpy = jest.spyOn(global, 'fetch');

    try {
      const result = await provider.createBookingOrLink('salon-1', {
        serviceName: 'Haircut',
        startTime: new Date('2026-04-22T18:00:00Z'),
        durationMinutes: 60,
        isSandbox: true,
      });

      expect(result.type).toBe('handoff');
      if (result.type === 'handoff') {
        expect(result.reason).toMatch(/Haircut/);
        expect(result.reason).toMatch(/Petya/);
      }
      // Crucial: the pre-check must short-circuit BEFORE any external API call.
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(bookingCreate).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
