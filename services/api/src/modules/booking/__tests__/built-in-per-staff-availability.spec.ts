/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument */
/**
 * Per-staff availability tests for BuiltInBookingProvider.listAvailability.
 *
 * Exercises the intersection math and time-off exclusion against the live
 * dev database. Follows the same pattern as e2e-booking-flows.spec.ts — a
 * lightweight TestingModule with real PrismaService + BookingProviderRegistry.
 */

import { randomUUID } from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { BookingProviderRegistry } from '../providers/booking-provider.registry';
import { BuiltInBookingProvider } from '../providers/built-in.provider';

describe('BuiltInBookingProvider — per-staff availability', () => {
  let prisma: PrismaService;
  let provider: BuiltInBookingProvider;
  let salonId: string;
  let staffId: string;

  // Mon–Fri 09:00–17:00, Sat/Sun closed — in UTC timezone so the maths is
  // trivial and slot boundaries don't depend on DST.
  const SALON_HOURS = {
    monday: { open: true, start: '09:00', end: '17:00' },
    tuesday: { open: true, start: '09:00', end: '17:00' },
    wednesday: { open: true, start: '09:00', end: '17:00' },
    thursday: { open: true, start: '09:00', end: '17:00' },
    friday: { open: true, start: '09:00', end: '17:00' },
    saturday: { open: false, start: '09:00', end: '17:00' },
    sunday: { open: false, start: '09:00', end: '17:00' },
  };

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();

    // Instantiate directly — the provider only needs Prisma + a stub registry.
    // The registry constructor wants ModuleRef + ConfigService; we won't call
    // onModuleInit() so stubs are fine.

    const registry = new BookingProviderRegistry(
      { get: () => undefined } as any,
      { get: () => ({ enabledProviders: ['BUILT_IN'] }) } as any,
    );
    provider = new BuiltInBookingProvider(prisma, registry);

    // Fresh user + salon for the whole suite.
    const user = await prisma.user.create({
      data: {
        email: `per-staff-avail-${randomUUID()}@example.com`,
        name: 'Per-Staff Avail Test',
      },
    });
    const salon = await prisma.salon.create({
      data: {
        name: 'Per-Staff Avail Salon',
        userId: user.id,
        timezone: 'UTC',
        businessHours: SALON_HOURS,
      },
    });
    salonId = salon.id;

    const staff = await prisma.staffMember.create({
      data: { salonId, name: 'Test Stylist' },
    });
    staffId = staff.id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: 'per-staff-avail-' } } });
    await prisma.$disconnect();
  });

  // Use a single Wednesday so day-of-week is stable. 2026-04-15 = Wed (UTC).
  const WED_START = new Date('2026-04-15T00:00:00Z');
  const WED_END = new Date('2026-04-16T00:00:00Z');

  it('without staffMemberId returns full salon-hour slots (baseline)', async () => {
    await prisma.staffAvailability.deleteMany({ where: { staffMemberId: staffId } });
    await prisma.staffTimeOff.deleteMany({ where: { staffMemberId: staffId } });

    const slots = await provider.listAvailability(salonId, {
      start: WED_START,
      end: WED_END,
    });
    // 09:00–17:00 = 8 hours, 30-min slots ⇒ 16 slots.
    expect(slots).toHaveLength(16);
    expect(slots[0].start.toISOString()).toBe('2026-04-15T09:00:00.000Z');
  });

  it('staff Wed 10–14 ∩ salon Wed 9–17 = 10–14 only (8 slots)', async () => {
    await prisma.staffAvailability.deleteMany({ where: { staffMemberId: staffId } });
    await prisma.staffTimeOff.deleteMany({ where: { staffMemberId: staffId } });
    await prisma.staffAvailability.create({
      data: {
        staffMemberId: staffId,
        dayOfWeek: 3, // Wednesday
        open: true,
        startTime: '10:00',
        endTime: '14:00',
      },
    });

    const slots = await provider.listAvailability(
      salonId,
      { start: WED_START, end: WED_END },
      undefined,
      { staffMemberId: staffId },
    );
    // 10:00–14:00 = 4 hours ⇒ 8 × 30-min slots.
    expect(slots).toHaveLength(8);
    expect(slots[0].start.toISOString()).toBe('2026-04-15T10:00:00.000Z');
    expect(slots[slots.length - 1].end.toISOString()).toBe('2026-04-15T14:00:00.000Z');
  });

  it('staff marked closed for the day returns zero slots', async () => {
    await prisma.staffAvailability.deleteMany({ where: { staffMemberId: staffId } });
    await prisma.staffTimeOff.deleteMany({ where: { staffMemberId: staffId } });
    await prisma.staffAvailability.create({
      data: {
        staffMemberId: staffId,
        dayOfWeek: 3,
        open: false,
        startTime: '09:00',
        endTime: '17:00',
      },
    });

    const slots = await provider.listAvailability(
      salonId,
      { start: WED_START, end: WED_END },
      undefined,
      { staffMemberId: staffId },
    );
    expect(slots).toHaveLength(0);
  });

  it('time-off window blocks overlapping slots', async () => {
    await prisma.staffAvailability.deleteMany({ where: { staffMemberId: staffId } });
    await prisma.staffTimeOff.deleteMany({ where: { staffMemberId: staffId } });
    // Full day available; time-off 12:00–14:00 UTC should remove 4 slots.
    await prisma.staffTimeOff.create({
      data: {
        staffMemberId: staffId,
        startAt: new Date('2026-04-15T12:00:00Z'),
        endAt: new Date('2026-04-15T14:00:00Z'),
      },
    });

    const slots = await provider.listAvailability(
      salonId,
      { start: WED_START, end: WED_END },
      undefined,
      { staffMemberId: staffId },
    );
    // 16 salon slots minus 4 blocked = 12.
    expect(slots).toHaveLength(12);
    // None of the slots should overlap 12:00–14:00.
    for (const s of slots) {
      const noon = new Date('2026-04-15T12:00:00Z');
      const two = new Date('2026-04-15T14:00:00Z');
      const overlaps = s.start < two && s.end > noon;
      expect(overlaps).toBe(false);
    }
  });

  it('unassigned call path unchanged — staff availability rows ignored', async () => {
    await prisma.staffAvailability.deleteMany({ where: { staffMemberId: staffId } });
    await prisma.staffAvailability.create({
      data: {
        staffMemberId: staffId,
        dayOfWeek: 3,
        open: false,
        startTime: '09:00',
        endTime: '17:00',
      },
    });
    // Without staffMemberId option, the staff's closed-day rule must not
    // affect the general availability — salon hours still apply.
    const slots = await provider.listAvailability(salonId, {
      start: WED_START,
      end: WED_END,
    });
    expect(slots).toHaveLength(16);
  });
});
