/* eslint-disable @typescript-eslint/no-unused-vars */
/**
 * CRUD × staff matrix tests.
 *
 * Exercises every booking CRUD action through BookingService twice:
 * once WITH a staffMemberId assigned, once WITHOUT. Verifies the
 * per-staff conflict scope works in both directions (different staff
 * can share a slot; same staff cannot; unassigned bookings fall back
 * to salon-wide conflict).
 *
 * Runs against the live dev database using a BuiltInBookingProvider
 * mock so create / reschedule / cancel actually persist (the standalone
 * mock provider in booking.service.spec returns fake responses that
 * never touch the DB).
 */

import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { BookingService } from '../booking.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { BookingProviderRegistry } from '../providers/booking-provider.registry';
import { StaffService } from '../../staff/staff.service';
import { LeadService } from '../../lead/lead.service';
import type { BookingProvider } from '../providers/booking-provider.interface';
import type { CreateBookingParams, BookingResult } from '../types';

const TEST_PREFIX = 'test-crud-staff';
const testId = () => `${TEST_PREFIX}-${randomUUID()}`;

let prisma: PrismaService;

async function createSalon(): Promise<{ userId: string; salonId: string }> {
  const userId = testId();
  const salonId = testId();
  await prisma.user.create({
    data: { id: userId, email: `${userId}@test.local`, name: 'CRUD Test' },
  });
  await prisma.salon.create({
    data: {
      id: salonId,
      name: 'CRUD Test Salon',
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

async function createStaff(salonId: string, name = 'Staff One') {
  return prisma.staffMember.create({ data: { salonId, name } });
}

// Persisting Built-in mock — writes real Booking rows so the per-staff
// conflict index and reschedule/cancel paths can be exercised end-to-end.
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
    cancelBooking: jest.fn(async (_salonId: string, ref) => {
      if (ref.kind === 'internal') {
        await prisma.booking.update({
          where: { id: ref.id },
          data: { status: 'CANCELLED' },
        });
      }
    }),
    rescheduleBooking: jest.fn(async (_salonId: string, ref, params) => {
      if (ref.kind === 'internal') {
        const duration = params.newDurationMinutes;
        const current = await prisma.booking.findUnique({ where: { id: ref.id } });
        if (!current) return;
        const effectiveDuration = duration ?? current.durationMinutes;
        const endTime = new Date(params.newStartTime.getTime() + effectiveDuration * 60_000);
        await prisma.booking.update({
          where: { id: ref.id },
          data: {
            startTime: params.newStartTime,
            endTime,
            ...(duration !== undefined && { durationMinutes: duration }),
          },
        });
      }
    }),
  };
}

describe('CRUD × staff matrix', () => {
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
  // CREATE
  // ══════════════════════════════════════════════════════════════════

  describe('CREATE', () => {
    it('[no-staff] creates a booking without staff assignment', async () => {
      const { salonId } = await createSalon();
      const result = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-01T10:00:00Z'),
          durationMinutes: 30,
        },
        { skipSubscriptionCheck: true },
      );

      expect(result.type).toBe('booking');
      const row = await prisma.booking.findFirst({ where: { salonId } });
      expect(row?.staffMemberId).toBeNull();
      expect(row?.staffMemberName).toBeNull();
    });

    it('[with-staff] creates a booking and snapshots the staff name', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Maria');
      const result = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-02T10:00:00Z'),
          durationMinutes: 30,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );

      expect(result.type).toBe('booking');
      const row = await prisma.booking.findFirst({ where: { salonId } });
      expect(row?.staffMemberId).toBe(staff.id);
      expect(row?.staffMemberName).toBe('Maria');
    });

    it('[with-staff] rejects cross-salon staff', async () => {
      const { salonId: a } = await createSalon();
      const { salonId: b } = await createSalon();
      const alien = await createStaff(b, 'Alien');
      await expect(
        service.createBookingOrLink(
          a,
          {
            serviceName: 'Haircut',
            startTime: new Date('2026-07-03T10:00:00Z'),
            durationMinutes: 30,
            staffMemberId: alien.id,
          },
          { skipSubscriptionCheck: true },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('[with-staff] rejects inactive staff', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Inactive');
      await prisma.staffMember.update({ where: { id: staff.id }, data: { isActive: false } });
      await expect(
        service.createBookingOrLink(
          salonId,
          {
            serviceName: 'Haircut',
            startTime: new Date('2026-07-04T10:00:00Z'),
            durationMinutes: 30,
            staffMemberId: staff.id,
          },
          { skipSubscriptionCheck: true },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // CONFLICT (create)
  // ══════════════════════════════════════════════════════════════════

  describe('CONFLICT detection', () => {
    it('[no-staff] salon-wide: two unassigned bookings overlap → second is handoff', async () => {
      const { salonId } = await createSalon();
      const startTime = new Date('2026-07-05T10:00:00Z');
      await service.createBookingOrLink(
        salonId,
        { serviceName: 'Haircut', startTime, durationMinutes: 30 },
        { skipSubscriptionCheck: true },
      );
      const second = await service.createBookingOrLink(
        salonId,
        { serviceName: 'Haircut', startTime, durationMinutes: 30 },
        { skipSubscriptionCheck: true },
      );
      expect(second.type).toBe('handoff');
    });

    it('[with-staff] two different staff at the same time → both succeed', async () => {
      const { salonId } = await createSalon();
      const a = await createStaff(salonId, 'Alice');
      const b = await createStaff(salonId, 'Beth');
      const startTime = new Date('2026-07-06T10:00:00Z');

      const r1 = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime,
          durationMinutes: 30,
          staffMemberId: a.id,
        },
        { skipSubscriptionCheck: true },
      );
      const r2 = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime,
          durationMinutes: 30,
          staffMemberId: b.id,
        },
        { skipSubscriptionCheck: true },
      );
      expect(r1.type).toBe('booking');
      expect(r2.type).toBe('booking');
    });

    it('[with-staff] same staff, overlapping time → second is handoff', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Carlos');
      const startTime = new Date('2026-07-07T10:00:00Z');

      await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime,
          durationMinutes: 30,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );
      const second = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime,
          durationMinutes: 30,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );
      expect(second.type).toBe('handoff');
    });

    it('[with-staff] existing unassigned booking does NOT block new staff-assigned booking', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Dana');
      const startTime = new Date('2026-07-08T10:00:00Z');

      await service.createBookingOrLink(
        salonId,
        { serviceName: 'Haircut', startTime, durationMinutes: 30 },
        { skipSubscriptionCheck: true },
      );
      const second = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime,
          durationMinutes: 30,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );
      expect(second.type).toBe('booking');
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // RESCHEDULE (update)
  // ══════════════════════════════════════════════════════════════════

  describe('RESCHEDULE', () => {
    it('[no-staff] reschedules time only', async () => {
      const { salonId } = await createSalon();
      const created = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-10T10:00:00Z'),
          durationMinutes: 30,
        },
        { skipSubscriptionCheck: true },
      );
      if (created.type !== 'booking') throw new Error('expected booking');

      await service.rescheduleBooking(
        salonId,
        { kind: 'internal', id: created.bookingId },
        { newStartTime: new Date('2026-07-10T14:00:00Z') },
        { skipSubscriptionCheck: true },
      );

      const row = await prisma.booking.findUnique({ where: { id: created.bookingId } });
      expect(row?.startTime.toISOString()).toBe('2026-07-10T14:00:00.000Z');
    });

    it('[with-staff] reassigns staff during reschedule', async () => {
      const { salonId } = await createSalon();
      const alice = await createStaff(salonId, 'Alice');
      const beth = await createStaff(salonId, 'Beth');
      const created = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-11T10:00:00Z'),
          durationMinutes: 30,
          staffMemberId: alice.id,
        },
        { skipSubscriptionCheck: true },
      );
      if (created.type !== 'booking') throw new Error('expected booking');

      await service.rescheduleBooking(
        salonId,
        { kind: 'internal', id: created.bookingId },
        {
          newStartTime: new Date('2026-07-11T14:00:00Z'),
          staffMemberId: beth.id,
        },
        { skipSubscriptionCheck: true },
      );

      const row = await prisma.booking.findUnique({ where: { id: created.bookingId } });
      expect(row?.staffMemberId).toBe(beth.id);
      expect(row?.staffMemberName).toBe('Beth');
    });

    it('[with-staff] reschedule to a slot held by SAME staff → ConflictException', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Erika');
      // Block 10:00 for this staff
      await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-12T10:00:00Z'),
          durationMinutes: 30,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );
      // Create a second booking for this staff at a different time
      const later = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-12T14:00:00Z'),
          durationMinutes: 30,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );
      if (later.type !== 'booking') throw new Error('expected booking');

      await expect(
        service.rescheduleBooking(
          salonId,
          { kind: 'internal', id: later.bookingId },
          { newStartTime: new Date('2026-07-12T10:00:00Z') },
          { skipSubscriptionCheck: true },
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('[with-staff] reschedule to a slot held by DIFFERENT staff → succeeds', async () => {
      const { salonId } = await createSalon();
      const a = await createStaff(salonId, 'Alice');
      const b = await createStaff(salonId, 'Beth');
      // Alice holds 10:00
      await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-13T10:00:00Z'),
          durationMinutes: 30,
          staffMemberId: a.id,
        },
        { skipSubscriptionCheck: true },
      );
      // Beth at 14:00
      const bBooking = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-13T14:00:00Z'),
          durationMinutes: 30,
          staffMemberId: b.id,
        },
        { skipSubscriptionCheck: true },
      );
      if (bBooking.type !== 'booking') throw new Error('expected booking');

      // Move Beth to 10:00 — different staff, not a conflict
      await expect(
        service.rescheduleBooking(
          salonId,
          { kind: 'internal', id: bBooking.bookingId },
          { newStartTime: new Date('2026-07-13T10:00:00Z') },
          { skipSubscriptionCheck: true },
        ),
      ).resolves.toBeUndefined();
    });

    it('[staff-unassign] passing staffMemberId: null clears assignment', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Fiona');
      const created = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-14T10:00:00Z'),
          durationMinutes: 30,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );
      if (created.type !== 'booking') throw new Error('expected booking');

      await service.rescheduleBooking(
        salonId,
        { kind: 'internal', id: created.bookingId },
        {
          newStartTime: new Date('2026-07-14T11:00:00Z'),
          staffMemberId: null,
        },
        { skipSubscriptionCheck: true },
      );

      const row = await prisma.booking.findUnique({ where: { id: created.bookingId } });
      expect(row?.staffMemberId).toBeNull();
      expect(row?.staffMemberName).toBeNull();
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // CANCEL (delete)
  // ══════════════════════════════════════════════════════════════════

  describe('CANCEL', () => {
    it('[no-staff] cancels an unassigned booking', async () => {
      const { salonId } = await createSalon();
      const created = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-20T10:00:00Z'),
          durationMinutes: 30,
        },
        { skipSubscriptionCheck: true },
      );
      if (created.type !== 'booking') throw new Error('expected booking');

      await service.cancelBooking(
        salonId,
        { kind: 'internal', id: created.bookingId },
        { skipSubscriptionCheck: true },
      );
      const row = await prisma.booking.findUnique({ where: { id: created.bookingId } });
      expect(row?.status).toBe('CANCELLED');
    });

    it('[with-staff] cancels a staff-assigned booking and frees the slot', async () => {
      const { salonId } = await createSalon();
      const staff = await createStaff(salonId, 'Gina');
      const startTime = new Date('2026-07-21T10:00:00Z');

      const created = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime,
          durationMinutes: 30,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );
      if (created.type !== 'booking') throw new Error('expected booking');

      // Cancel
      await service.cancelBooking(
        salonId,
        { kind: 'internal', id: created.bookingId },
        { skipSubscriptionCheck: true },
      );

      // Slot should be free for the same staff — cancelled booking is excluded
      // from the conflict query (status NOT IN PENDING|CONFIRMED).
      const retry = await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime,
          durationMinutes: 30,
          staffMemberId: staff.id,
        },
        { skipSubscriptionCheck: true },
      );
      expect(retry.type).toBe('booking');
    });
  });

  // ══════════════════════════════════════════════════════════════════
  // READ (history filter)
  // ══════════════════════════════════════════════════════════════════

  describe('READ', () => {
    it('[filter by staffMemberId] history narrows to the requested staff', async () => {
      const { salonId } = await createSalon();
      const a = await createStaff(salonId, 'Alice');
      const b = await createStaff(salonId, 'Beth');

      await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-30T10:00:00Z'),
          durationMinutes: 30,
          staffMemberId: a.id,
        },
        { skipSubscriptionCheck: true },
      );
      await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-30T14:00:00Z'),
          durationMinutes: 30,
          staffMemberId: b.id,
        },
        { skipSubscriptionCheck: true },
      );
      await service.createBookingOrLink(
        salonId,
        {
          serviceName: 'Haircut',
          startTime: new Date('2026-07-30T16:00:00Z'),
          durationMinutes: 30,
        },
        { skipSubscriptionCheck: true },
      );

      const filteredA = await service.getHistory(salonId, { staffMemberId: a.id });
      expect(filteredA.total).toBe(1);
      expect(filteredA.bookings[0].staffMemberId).toBe(a.id);

      const all = await service.getHistory(salonId, {});
      expect(all.total).toBe(3);
    });
  });
});
