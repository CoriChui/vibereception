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
import { DateTime } from 'luxon';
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
import { buildDedupeKey } from '../utils/dedupe.js';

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

  async listAvailability(
    salonId: string,
    range: DateRange,
    serviceId?: string,
    options?: { includeSandbox?: boolean; staffMemberId?: string },
  ): Promise<Slot[]> {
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

    // ── Per-staff narrowing (optional) ──────────────────────────────
    // When staffMemberId is set: bookings by OTHER staff don't block slots
    // for THIS staff (two stylists can hold the same slot). The daily open
    // window is the intersection of salon hours and the staff's weekly
    // availability row; time-off windows exclude any overlapping slot.
    const staffMemberId = options?.staffMemberId;
    const staffAvailability = staffMemberId
      ? await this.prisma.staffAvailability.findMany({ where: { staffMemberId } })
      : [];
    const staffAvailabilityByDow = new Map<number, { open: boolean; start: string; end: string }>();
    for (const row of staffAvailability) {
      staffAvailabilityByDow.set(row.dayOfWeek, {
        open: row.open,
        start: row.startTime,
        end: row.endTime,
      });
    }
    const staffTimeOff = staffMemberId
      ? await this.prisma.staffTimeOff.findMany({
          where: {
            staffMemberId,
            startAt: { lt: range.end },
            endAt: { gt: range.start },
          },
          select: { startAt: true, endAt: true },
        })
      : [];

    // Pull bookings in the range to exclude overlaps. By default only real
    // bookings block slots; when includeSandbox is true (Playground context),
    // sandbox bookings also block so double-booking prevention is testable.
    //
    // When scoped to a specific staff member, we only care about bookings
    // assigned to THAT staff — other stylists' bookings never block this
    // one's slot. Unassigned bookings (staffMemberId = null) still block
    // because they represent a calendar-wide commitment.
    const bookings = await this.prisma.booking.findMany({
      where: {
        salonId,
        deletedAt: null,
        ...(!options?.includeSandbox && { isSandbox: false }),
        status: { in: ['PENDING', 'CONFIRMED'] },
        startTime: { lt: range.end },
        endTime: { gt: range.start },
        ...(staffMemberId && {
          OR: [{ staffMemberId }, { staffMemberId: null }],
        }),
      },
      select: { startTime: true, endTime: true },
    });

    // Business hours are in the salon's local timezone (e.g. "09:00"-"17:00"
    // in America/New_York). We need to convert to UTC for slot computation.
    // Use Intl.DateTimeFormat to get the timezone offset for each day.
    const tz = salon.timezone;
    const toLocalParts = (date: Date) => {
      const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        weekday: 'short',
      });
      const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
      return {
        year: parseInt(parts.year, 10),
        month: parseInt(parts.month, 10),
        day: parseInt(parts.day, 10),
        hour: parseInt(parts.hour === '24' ? '0' : parts.hour, 10),
        minute: parseInt(parts.minute, 10),
        weekday: parts.weekday,
      };
    };

    // Build a UTC Date from a local date string + HH:MM in the salon's tz.
    const localToUtc = (dateInTz: Date, timeStr: string): Date => {
      const local = toLocalParts(dateInTz);
      const [h, m] = timeStr.split(':').map((n) => parseInt(n, 10));
      // Construct an ISO string in the salon's local context, then
      // compute the offset to get UTC. We use a target approach:
      // create a candidate UTC date, check what local time it maps to,
      // then adjust by the difference.
      const candidate = new Date(Date.UTC(local.year, local.month - 1, local.day, h, m, 0, 0));
      const candidateLocal = toLocalParts(candidate);
      const diffMs = (candidateLocal.hour * 60 + candidateLocal.minute - h * 60 - m) * 60_000;
      return new Date(candidate.getTime() - diffMs);
    };

    const LOCAL_DAY_MAP: Record<string, string> = {
      Sun: 'sunday',
      Mon: 'monday',
      Tue: 'tuesday',
      Wed: 'wednesday',
      Thu: 'thursday',
      Fri: 'friday',
      Sat: 'saturday',
    };
    // JS Date.getDay() convention — 0=Sunday through 6=Saturday. Matches
    // the StaffAvailability.dayOfWeek column documentation.
    const WEEKDAY_TO_DOW: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };

    // Helpers for intersecting two HH:MM windows and testing overlap
    // against a set of UTC time-off ranges.
    const maxTime = (a: string, b: string): string => (a > b ? a : b);
    const minTime = (a: string, b: string): string => (a < b ? a : b);

    const slots: Slot[] = [];
    // Iterate day-by-day in the salon's local timezone
    const cursor = new Date(range.start);

    // Advance up to 14 days max to avoid infinite loops
    for (let guard = 0; guard < 14 && cursor < range.end; guard++) {
      const local = toLocalParts(cursor);
      const dayKey = LOCAL_DAY_MAP[local.weekday];
      const dow = WEEKDAY_TO_DOW[local.weekday];
      const day = businessHours[dayKey];

      // Narrow the open window by the staff member's weekly availability
      // when one was requested. Rules:
      //   - staff row with open=false → no slots that day
      //   - staff row with open=true → intersect [start, end] with salon window
      //   - no staff row at all → fall back to salon hours
      let windowStart = day?.start;
      let windowEnd = day?.end;
      let openThisDay = !!day?.open;
      if (staffMemberId && windowStart && windowEnd) {
        const staffDay = staffAvailabilityByDow.get(dow);
        if (staffDay) {
          if (!staffDay.open || !openThisDay) {
            openThisDay = false;
          } else {
            windowStart = maxTime(windowStart, staffDay.start);
            windowEnd = minTime(windowEnd, staffDay.end);
            if (windowStart >= windowEnd) openThisDay = false;
          }
        }
      }

      if (openThisDay && windowStart && windowEnd) {
        const dayStartUtc = localToUtc(cursor, windowStart);
        const dayEndUtc = localToUtc(cursor, windowEnd);

        const slotCursor = new Date(dayStartUtc);
        while (slotCursor.getTime() + slotMinutes * 60_000 <= dayEndUtc.getTime()) {
          const slotStart = new Date(slotCursor);
          const slotEnd = new Date(slotCursor.getTime() + slotMinutes * 60_000);

          if (slotEnd > range.start && slotStart < range.end) {
            const overlaps = bookings.some((b) => b.startTime < slotEnd && b.endTime > slotStart);
            const timeOff = staffTimeOff.some((t) => t.startAt < slotEnd && t.endAt > slotStart);
            if (!overlaps && !timeOff) {
              slots.push({ start: slotStart, end: slotEnd });
            }
          }
          slotCursor.setTime(slotCursor.getTime() + slotMinutes * 60_000);
        }
      }

      // Advance to next day (in salon timezone: add 24h and re-align)
      cursor.setTime(cursor.getTime() + 24 * 60 * 60_000);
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
        deletedAt: null,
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
      rescheduleUrl: b.rescheduleUrl,
      cancelUrl: b.cancelUrl,
      staffMemberId: b.staffMemberId,
      staffMemberName: b.staffMemberName,
    }));
  }

  // ── Create booking (write to local Booking table) ────────────────

  async createBookingOrLink(salonId: string, params: CreateBookingParams): Promise<BookingResult> {
    const endTime = new Date(params.startTime.getTime() + params.durationMinutes * 60_000);

    // ── Business-hours validation ──────────────────────────────────
    // Ensure the requested start time falls within the salon's open hours
    // for that day. Without this, a direct book_appointment call could
    // create bookings outside business hours.
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { businessHours: true, timezone: true },
    });
    if (salon) {
      const businessHours = (salon.businessHours ?? {}) as BusinessHours;
      const tz = salon.timezone;
      const startLocal = DateTime.fromJSDate(params.startTime, { zone: tz });
      const endLocal = DateTime.fromJSDate(endTime, { zone: tz });
      const dayKey = (startLocal.weekdayLong ?? '').toLowerCase(); // "monday", "tuesday", etc.
      const day = businessHours[dayKey];

      if (!day?.open) {
        return {
          type: 'handoff',
          reason: `The salon is closed on ${startLocal.weekdayLong ?? 'that day'}. Please choose a day when the salon is open.`,
        };
      }

      const [openH, openM] = day.start.split(':').map((n) => parseInt(n, 10));
      const [closeH, closeM] = day.end.split(':').map((n) => parseInt(n, 10));
      const openMinutes = openH * 60 + openM;
      const closeMinutes = closeH * 60 + closeM;
      const startMinutes = startLocal.hour * 60 + startLocal.minute;
      const endMinutes = endLocal.hour * 60 + endLocal.minute;

      if (startMinutes < openMinutes || endMinutes > closeMinutes) {
        return {
          type: 'handoff',
          reason: `That time falls outside business hours (${day.start}–${day.end} ${tz}). Please choose a time within business hours.`,
        };
      }
    }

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
          staffMemberId: params.staffMemberId ?? null,
          staffMemberName: params.staffMemberName ?? null,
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

    // Conflict detection: check for overlapping bookings (excluding the one being rescheduled)
    const conflict = await this.prisma.booking.findFirst({
      where: {
        salonId,
        deletedAt: null,
        status: { in: ['PENDING', 'CONFIRMED'] },
        id: { not: booking.id },
        isSandbox: booking.isSandbox,
        startTime: { lt: endTime },
        endTime: { gt: params.newStartTime },
      },
      select: { serviceName: true, startTime: true },
    });
    if (conflict) {
      throw new ConflictException({
        errors: [
          {
            code: ErrorCodes.BOOKING.DOUBLE_BOOKING,
            message: `Conflicts with ${conflict.serviceName} at ${conflict.startTime.toISOString()}`,
          },
        ],
      });
    }

    await this.prisma.booking.update({
      where: { id: booking.id },
      data: {
        startTime: params.newStartTime,
        endTime,
        durationMinutes,
      },
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────

  private async findBooking(salonId: string, ref: BookingRef) {
    if (ref.kind === 'internal') {
      const booking = await this.prisma.booking.findFirst({
        where: { id: ref.id, salonId, deletedAt: null },
      });
      if (!booking) {
        throw new NotFoundException({
          errors: [{ code: ErrorCodes.BOOKING.BOOKING_FAILED, message: 'Booking not found' }],
        });
      }
      return booking;
    }
    const booking = await this.prisma.booking.findFirst({
      where: {
        salonId,
        deletedAt: null,
        provider: ref.provider,
        externalBookingId: ref.externalId,
      },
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
      instagramId: params.customerInstagramId,
    });

    // Try to find an existing customer with the same dedupeKey. Sandbox
    // customers only match against other sandbox rows, and real customers
    // only against real rows, so the two universes never merge.
    if (dedupeKey) {
      const existing = await this.prisma.customer.findFirst({
        where: { salonId, dedupeKey, deletedAt: null, isSandbox: params.isSandbox ?? false },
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
