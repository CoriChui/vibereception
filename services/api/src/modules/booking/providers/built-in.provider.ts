import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import {
  BookingCreatedVia,
  BookingStatus,
  type BookingProvider as BookingProviderEnum,
} from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { BookingProvider } from './booking-provider.interface.js';
import { BookingProviderRegistry } from './booking-provider.registry.js';
import type {
  BookingCapabilities,
  BookingRecord,
  BookingRef,
  BookingResult,
  CreateBookingParams,
  DateRange,
  ProviderTier,
  RescheduleParams,
  Slot,
} from '../types.js';

/*
 * BuiltInBookingProvider — our own scheduler, backed by the local Booking table.
 *
 * This is the default provider (salon.activeBookingProvider = BUILT_IN on new
 * salons). It has no external auth — the connection "exists" as soon as the
 * salon is created. All reads and writes go directly to the Booking table.
 *
 * Availability is computed from salon.businessHours minus existing bookings
 * in the requested range. Double-booking is prevented at the DB level via the
 * unique(salonId, startTime, serviceName) constraint; we catch that and surface
 * it as a ConflictException with BOOKING.DOUBLE_BOOKING error code.
 *
 * All times are stored as UTC in Prisma and rendered in the salon's timezone
 * in the UI. The adapter itself does not convert — callers provide UTC.
 */

type BusinessHours = Record<string, { open: boolean; start: string; end: string }>;

const DAY_OF_WEEK_KEYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

@Injectable()
export class BuiltInBookingProvider implements BookingProvider, OnModuleInit {
  private readonly logger = new Logger(BuiltInBookingProvider.name);

  readonly id: BookingProviderEnum = 'BUILT_IN';
  readonly displayName = 'Built-in scheduler';
  readonly tier: ProviderTier = 'api';
  readonly capabilities: BookingCapabilities = {
    canCheckAvailability: true,
    canCreateBooking: true,
    canGenerateLink: false,
    canCancel: true,
    canReschedule: true,
    supportsServices: true,
    supportsStaff: false,
    supportsWebhooks: false,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: BookingProviderRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register('BUILT_IN', BuiltInBookingProvider);
  }

  // ── Auth (no-op for built-in) ─────────────────────────────────────

  getAuthUrl(_salonId: string): string {
    // Built-in has no external OAuth — onboarding sets activeBookingProvider
    // to BUILT_IN directly, no connection row needed.
    return '';
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async handleCallback(_code: string, _state: string): Promise<string> {
    // No-op — the connection is implicit in Salon.activeBookingProvider.
    return '';
  }

  disconnect(salonId: string): Promise<void> {
    // "Disconnecting" built-in means switching to a different provider.
    // That's the user's responsibility via the Settings Booking panel.
    // We just log and return so the BookingController doesn't throw.
    this.logger.log(`Built-in provider disconnect requested for salon ${salonId} (no-op)`);
    return Promise.resolve();
  }

  // ── Availability (computed from business hours − existing bookings) ──

  async listAvailability(salonId: string, range: DateRange, serviceId?: string): Promise<Slot[]> {
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { businessHours: true, timezone: true },
    });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }

    const businessHours = (salon.businessHours ?? {}) as BusinessHours;

    // Default slot duration when no service is specified — 30 minutes is a
    // sensible default for a salon's "general availability" query.
    let slotMinutes = 30;
    if (serviceId) {
      const service = await this.prisma.salonService.findUnique({
        where: { id: serviceId },
        select: { durationMinutes: true },
      });
      if (service) slotMinutes = service.durationMinutes;
    }

    // Pull every real (non-sandbox) booking in the range so we can exclude
    // overlaps. Sandbox bookings don't block real slots — they're meant to
    // test the AI in isolation.
    const bookings = await this.prisma.booking.findMany({
      where: {
        salonId,
        isSandbox: false,
        status: { in: ['PENDING', 'CONFIRMED'] },
        startTime: { lt: range.end },
        endTime: { gt: range.start },
      },
      select: { startTime: true, endTime: true },
    });

    const slots: Slot[] = [];
    const cursor = new Date(range.start);
    cursor.setUTCMinutes(0, 0, 0);

    while (cursor < range.end) {
      const dayKey = DAY_OF_WEEK_KEYS[cursor.getUTCDay()];
      const day = businessHours[dayKey];
      if (day?.open) {
        const [openHour, openMin] = day.start.split(':').map((n) => parseInt(n, 10));
        const [closeHour, closeMin] = day.end.split(':').map((n) => parseInt(n, 10));

        const dayStart = new Date(cursor);
        dayStart.setUTCHours(openHour, openMin, 0, 0);
        const dayEnd = new Date(cursor);
        dayEnd.setUTCHours(closeHour, closeMin, 0, 0);

        const slotCursor = new Date(dayStart);
        while (slotCursor.getTime() + slotMinutes * 60_000 <= dayEnd.getTime()) {
          const slotStart = new Date(slotCursor);
          const slotEnd = new Date(slotCursor.getTime() + slotMinutes * 60_000);

          // Skip slots outside the requested range
          if (slotEnd > range.start && slotStart < range.end) {
            // Skip if overlaps any existing booking
            const overlaps = bookings.some((b) => b.startTime < slotEnd && b.endTime > slotStart);
            if (!overlaps) {
              slots.push({ start: slotStart, end: slotEnd });
            }
          }
          slotCursor.setUTCMinutes(slotCursor.getUTCMinutes() + slotMinutes);
        }
      }

      // Next day
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      cursor.setUTCHours(0, 0, 0, 0);
    }

    return slots;
  }

  // ── Bookings list (local Booking table) ──────────────────────────

  async listBookings(salonId: string, range: DateRange): Promise<BookingRecord[]> {
    // Sandbox bookings ARE included in the calendar so salon owners see the
    // effect of their Playground sessions. The row carries an `isSandbox`
    // flag the frontend uses to render a small marker on the card.
    // Note: listAvailability() still excludes sandbox rows so Playground
    // bookings don't block real slot computation — the AI's availability
    // view must only see real blockers.
    const rows = await this.prisma.booking.findMany({
      where: {
        salonId,
        startTime: { lt: range.end },
        endTime: { gt: range.start },
      },
      include: { customer: true },
      orderBy: { startTime: 'asc' },
    });
    return rows.map((b) => ({
      id: b.id,
      externalBookingId: b.externalBookingId,
      serviceName: b.serviceName,
      durationMinutes: b.durationMinutes,
      startTime: b.startTime,
      endTime: b.endTime,
      status: b.status,
      customerName: b.customer?.name ?? null,
      customerPhone: b.customer?.phone ?? null,
      customerEmail: b.customer?.email ?? null,
      notes: b.notes,
      isSandbox: b.isSandbox,
      provider: b.provider,
      createdVia: b.createdVia,
    }));
  }

  // ── Create booking (write to local Booking table) ────────────────

  async createBookingOrLink(salonId: string, params: CreateBookingParams): Promise<BookingResult> {
    const endTime = new Date(params.startTime.getTime() + params.durationMinutes * 60_000);

    // Upsert the customer record so we deduplicate across repeated bookings.
    // Sandbox bookings create sandbox customers so they stay out of the real
    // customers list too.
    const customer = await this.upsertCustomer(salonId, params);

    try {
      const booking = await this.prisma.booking.create({
        data: {
          salonId,
          customerId: customer?.id ?? null,
          provider: 'BUILT_IN',
          serviceId: params.serviceId ?? null,
          serviceName: params.serviceName,
          durationMinutes: params.durationMinutes,
          startTime: params.startTime,
          endTime,
          status: BookingStatus.CONFIRMED,
          createdVia: BookingCreatedVia.AI_BOT,
          notes: params.notes ?? null,
          conversationId: params.conversationId ?? null,
          isSandbox: params.isSandbox ?? false,
        },
      });
      return {
        type: 'booking',
        bookingId: booking.id,
        confirmedAt: booking.createdAt,
        serviceName: booking.serviceName,
        startTime: booking.startTime,
        endTime: booking.endTime,
      };
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'P2002') {
        throw new ConflictException({
          errors: [
            {
              code: ErrorCodes.BOOKING.DOUBLE_BOOKING,
              message: 'That slot is already booked',
            },
          ],
        });
      }
      throw err;
    }
  }

  // ── Cancel / reschedule ──────────────────────────────────────────

  async cancelBooking(salonId: string, ref: BookingRef): Promise<void> {
    const booking = await this.findBooking(salonId, ref);
    await this.prisma.booking.update({
      where: { id: booking.id },
      data: { status: BookingStatus.CANCELLED },
    });
  }

  async rescheduleBooking(
    salonId: string,
    ref: BookingRef,
    params: RescheduleParams,
  ): Promise<void> {
    const booking = await this.findBooking(salonId, ref);
    const durationMinutes = params.newDurationMinutes ?? booking.durationMinutes;
    const endTime = new Date(params.newStartTime.getTime() + durationMinutes * 60_000);
    try {
      await this.prisma.booking.update({
        where: { id: booking.id },
        data: {
          startTime: params.newStartTime,
          endTime,
          durationMinutes,
        },
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'P2002') {
        throw new ConflictException({
          errors: [
            {
              code: ErrorCodes.BOOKING.DOUBLE_BOOKING,
              message: 'That slot is already booked',
            },
          ],
        });
      }
      throw err;
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────

  private async findBooking(salonId: string, ref: BookingRef) {
    if (ref.kind === 'internal') {
      const booking = await this.prisma.booking.findFirst({
        where: { id: ref.id, salonId },
      });
      if (!booking) {
        throw new NotFoundException({
          errors: [{ code: ErrorCodes.BOOKING.BOOKING_FAILED, message: 'Booking not found' }],
        });
      }
      return booking;
    }
    const booking = await this.prisma.booking.findFirst({
      where: { salonId, provider: ref.provider, externalBookingId: ref.externalId },
    });
    if (!booking) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.BOOKING.BOOKING_FAILED, message: 'Booking not found' }],
      });
    }
    return booking;
  }

  /**
   * Deduplicate customers on (salonId, fuzzy key).
   * Returns null if we have no identifying info at all.
   */
  private async upsertCustomer(
    salonId: string,
    params: CreateBookingParams,
  ): Promise<{ id: string } | null> {
    if (
      !params.customerName &&
      !params.customerPhone &&
      !params.customerEmail &&
      !params.customerInstagramId
    ) {
      return null;
    }

    const dedupeKey = buildDedupeKey({
      name: params.customerName,
      phone: params.customerPhone,
      email: params.customerEmail,
    });

    // Try to find an existing customer with the same dedupeKey. Sandbox
    // customers only match against other sandbox rows, and real customers
    // only against real rows, so the two universes never merge.
    if (dedupeKey) {
      const existing = await this.prisma.customer.findFirst({
        where: { salonId, dedupeKey, isSandbox: params.isSandbox ?? false },
      });
      if (existing) {
        await this.prisma.customer.update({
          where: { id: existing.id },
          data: { lastSeenAt: new Date() },
        });
        return { id: existing.id };
      }
    }

    const created = await this.prisma.customer.create({
      data: {
        salonId,
        name: params.customerName ?? null,
        phone: params.customerPhone ?? null,
        email: params.customerEmail ?? null,
        instagramId: params.customerInstagramId ?? null,
        provider: 'BUILT_IN',
        dedupeKey,
        isSandbox: params.isSandbox ?? false,
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      },
    });
    return { id: created.id };
  }
}

/** Fuzzy dedupe key: lower(name trimmed) + last 4 of phone digits + email domain. */
function buildDedupeKey(input: { name?: string; phone?: string; email?: string }): string | null {
  const name = input.name?.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
  const phoneDigits = (input.phone ?? '').replace(/\D/g, '');
  const lastFour = phoneDigits.slice(-4);
  const emailDomain = input.email?.split('@')[1]?.toLowerCase() ?? '';
  const parts = [name, lastFour, emailDomain].filter(Boolean);
  return parts.length > 0 ? parts.join('|') : null;
}
