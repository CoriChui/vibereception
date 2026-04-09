import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BookingCreatedVia,
  BookingStatus,
  type BookingConnection,
  type BookingProvider as BookingProviderEnum,
} from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { encrypt } from '../../../common/crypto.js';
import type { AppConfig } from '../../../config/configuration.js';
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
 * AppleCalendarBookingProvider — minimal CalDAV adapter for iCloud.
 *
 * Auth model: HTTP Basic with Apple ID email + an app-specific password
 * (ASP) the user generates at appleid.apple.com → Sign-In and Security
 * → App-Specific Passwords. There is no OAuth flow for iCloud CalDAV;
 * Calendly dropped Apple Calendar support in August 2024 over exactly
 * this UX pain. We accept the friction (40-60% drop-off is expected per
 * HANDOFF.md) because the alternative — bridging through Google
 * Calendar — is slower and less reliable.
 *
 * MVP scope per HANDOFF.md pragmatic shortcut:
 *   - ASP credentials are validated against caldav.icloud.com via a
 *     single PROPFIND request, then stored encrypted in
 *     BookingConnection.encryptedAccessToken (the ASP) +
 *     externalAccountId (the Apple ID).
 *   - listAvailability / listBookings operate on the local Booking
 *     table only — no live CalDAV REPORT calls.
 *   - createBookingOrLink mirrors into the local Booking table and
 *     returns success. The actual CalDAV PUT to push the event into
 *     the user's iCloud calendar is left as a follow-up — adding it
 *     requires DAV principal discovery + calendar-home-set lookup +
 *     XML response parsing, which is more code than the MVP justifies.
 *   - 15-minute polling sync of externally-created events is also
 *     deferred to a follow-up.
 *
 * The salon can use Apple Calendar as their "active provider" today
 * to surface a connected status and gather their ASP up-front; the
 * full two-way sync layers on top later without changing the data
 * model or auth flow.
 */

const ICLOUD_CALDAV_BASE = 'https://caldav.icloud.com';

@Injectable()
export class AppleCalendarBookingProvider implements BookingProvider, OnModuleInit {
  private readonly logger = new Logger(AppleCalendarBookingProvider.name);

  readonly id: BookingProviderEnum = 'APPLE_CALENDAR';
  readonly displayName = 'Apple Calendar';
  readonly tier: ProviderTier = 'api';
  readonly capabilities: BookingCapabilities = {
    canCheckAvailability: true,
    canCreateBooking: true,
    canGenerateLink: false,
    canCancel: true,
    canReschedule: true,
    supportsServices: false,
    supportsStaff: false,
    supportsWebhooks: false,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly registry: BookingProviderRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register('APPLE_CALENDAR', AppleCalendarBookingProvider);
  }

  // ── Auth (no OAuth — ASP-based) ──────────────────────────────────

  /**
   * Apple Calendar has no OAuth flow. The frontend collects the Apple ID
   * email + app-specific password directly via a form (Task 13). This
   * method exists to satisfy the BookingProvider interface; the controller
   * routes Apple connect requests through `connectWithAsp` instead of
   * the generic OAuth callback.
   */
  getAuthUrl(_salonId: string): string {
    return '';
  }

  handleCallback(_code: string, _state: string): Promise<string> {
    return Promise.reject(
      new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.UNSUPPORTED_CAPABILITY,
            message: 'Apple Calendar uses ASP auth — call /api/booking/apple/connect instead',
          },
        ],
      }),
    );
  }

  /**
   * Connect a salon to iCloud CalDAV using an Apple ID + app-specific
   * password. Validates the credentials by issuing a PROPFIND against
   * `https://caldav.icloud.com/` — a 207 Multi-Status response means the
   * ASP is valid. Any other status means the user mistyped the password
   * or hasn't generated an ASP for the right Apple ID.
   */
  async connectWithAsp(input: {
    salonId: string;
    appleId: string;
    appSpecificPassword: string;
  }): Promise<void> {
    if (!input.appleId || !input.appSpecificPassword) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.ASP_AUTH_FAILED,
            message: 'Apple ID and app-specific password are both required',
          },
        ],
      });
    }

    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const ok = await this.validateAsp(input.appleId, input.appSpecificPassword);
    if (!ok) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.ASP_AUTH_FAILED,
            message: 'Could not validate Apple ID + app-specific password against iCloud',
          },
        ],
      });
    }

    const encryptedAsp = encrypt(input.appSpecificPassword, encryptionKey);

    await this.prisma.bookingConnection.upsert({
      where: { salonId: input.salonId },
      create: {
        salonId: input.salonId,
        provider: 'APPLE_CALENDAR',
        status: 'ACTIVE',
        externalAccountId: input.appleId,
        externalDisplayName: input.appleId,
        encryptedAccessToken: encryptedAsp,
        encryptedRefreshToken: null,
        tokenExpiresAt: null,
        config: { caldavBase: ICLOUD_CALDAV_BASE },
      },
      update: {
        provider: 'APPLE_CALENDAR',
        status: 'ACTIVE',
        externalAccountId: input.appleId,
        externalDisplayName: input.appleId,
        encryptedAccessToken: encryptedAsp,
        encryptedRefreshToken: null,
        tokenExpiresAt: null,
        config: { caldavBase: ICLOUD_CALDAV_BASE },
      },
    });

    await this.prisma.salon.update({
      where: { id: input.salonId },
      data: { activeBookingProvider: 'APPLE_CALENDAR' },
    });
  }

  async disconnect(salonId: string): Promise<void> {
    await this.prisma.bookingConnection.deleteMany({
      where: { salonId, provider: 'APPLE_CALENDAR' },
    });
    await this.prisma.salon.update({
      where: { id: salonId },
      data: { activeBookingProvider: 'BUILT_IN' },
    });
  }

  // ── Reads ─────────────────────────────────────────────────────────

  /**
   * Compute free slots from salon.businessHours minus existing local
   * Apple-provider Booking rows. We deliberately do NOT issue a CalDAV
   * REPORT here — that's part of the deferred polling sync — so the
   * dashboard reflects only what the AI has booked through us.
   */
  async listAvailability(salonId: string, range: DateRange, serviceId?: string): Promise<Slot[]> {
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { businessHours: true, timezone: true },
    });
    if (!salon) return [];

    let slotMinutes = 30;
    if (serviceId) {
      const service = await this.prisma.salonService.findUnique({
        where: { id: serviceId },
        select: { durationMinutes: true },
      });
      if (service) slotMinutes = service.durationMinutes;
    }

    const bookings = await this.prisma.booking.findMany({
      where: {
        salonId,
        provider: 'APPLE_CALENDAR',
        status: { in: ['PENDING', 'CONFIRMED'] },
        startTime: { lt: range.end },
        endTime: { gt: range.start },
      },
      select: { startTime: true, endTime: true },
    });

    return computeFreeSlots({
      range,
      slotMinutes,
      businessHours: (salon.businessHours ?? {}) as BusinessHoursMap,
      busyWindows: bookings.map((b) => ({ start: b.startTime, end: b.endTime })),
      timezone: salon.timezone,
    });
  }

  async listBookings(salonId: string, range: DateRange): Promise<BookingRecord[]> {
    const rows = await this.prisma.booking.findMany({
      where: {
        salonId,
        provider: 'APPLE_CALENDAR',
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

  // ── Writes ────────────────────────────────────────────────────────

  /**
   * Create a booking. For MVP this only writes to the local Booking
   * table — pushing the event to the user's actual iCloud calendar via
   * CalDAV PUT is deferred. Customer dedup uses the same fuzzy key as
   * every other adapter.
   */
  async createBookingOrLink(salonId: string, params: CreateBookingParams): Promise<BookingResult> {
    await this.requireConnection(salonId);

    const customer = await this.upsertCustomer(salonId, params);
    const endTime = new Date(params.startTime.getTime() + params.durationMinutes * 60_000);

    try {
      const booking = await this.prisma.booking.create({
        data: {
          salonId,
          customerId: customer?.id ?? null,
          provider: 'APPLE_CALENDAR',
          serviceId: params.serviceId ?? null,
          serviceName: params.serviceName,
          durationMinutes: params.durationMinutes,
          startTime: params.startTime,
          endTime,
          status: BookingStatus.CONFIRMED,
          createdVia: BookingCreatedVia.AI_BOT,
          notes: params.notes ?? null,
          conversationId: params.conversationId ?? null,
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
            { code: ErrorCodes.BOOKING.DOUBLE_BOOKING, message: 'That slot is already booked' },
          ],
        });
      }
      throw err;
    }
  }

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
    const duration = params.newDurationMinutes ?? booking.durationMinutes;
    const endTime = new Date(params.newStartTime.getTime() + duration * 60_000);
    try {
      await this.prisma.booking.update({
        where: { id: booking.id },
        data: { startTime: params.newStartTime, endTime, durationMinutes: duration },
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'P2002') {
        throw new ConflictException({
          errors: [
            { code: ErrorCodes.BOOKING.DOUBLE_BOOKING, message: 'That slot is already booked' },
          ],
        });
      }
      throw err;
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────

  /**
   * Validate an Apple ID + ASP combination by issuing a PROPFIND
   * against the iCloud CalDAV root. A 207 Multi-Status (or any 2xx)
   * response means the credentials are accepted. We deliberately
   * issue a single short request and don't try to discover the
   * principal or calendar home — that's part of the deferred sync
   * work and not needed just to validate auth.
   */
  private async validateAsp(appleId: string, asp: string): Promise<boolean> {
    const auth = Buffer.from(`${appleId}:${asp}`).toString('base64');
    try {
      const res = await fetch(`${ICLOUD_CALDAV_BASE}/`, {
        method: 'PROPFIND',
        headers: {
          Authorization: `Basic ${auth}`,
          Depth: '0',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: PROPFIND_PRINCIPAL_BODY,
      });
      // 207 Multi-Status = success. 401 = bad credentials. 403 = ASP missing
      // CalDAV scope. Anything else = treat as failure.
      if (res.status === 207 || (res.status >= 200 && res.status < 300)) {
        return true;
      }
      this.logger.warn(`Apple CalDAV PROPFIND returned ${res.status}`);
      return false;
    } catch (err) {
      this.logger.error(`Apple CalDAV validation error: ${(err as Error).message}`);
      return false;
    }
  }

  private async requireConnection(salonId: string): Promise<BookingConnection> {
    const connection = await this.prisma.bookingConnection.findFirst({
      where: { salonId, provider: 'APPLE_CALENDAR' },
    });
    if (!connection) {
      throw new NotFoundException({
        errors: [
          {
            code: ErrorCodes.BOOKING.CONNECTION_NOT_FOUND,
            message: 'Apple Calendar not connected',
          },
        ],
      });
    }
    return connection;
  }

  private async findBooking(salonId: string, ref: BookingRef) {
    if (ref.kind === 'internal') {
      const booking = await this.prisma.booking.findFirst({ where: { id: ref.id, salonId } });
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
    if (dedupeKey) {
      const existing = await this.prisma.customer.findFirst({ where: { salonId, dedupeKey } });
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
        provider: 'APPLE_CALENDAR',
        dedupeKey,
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      },
    });
    return { id: created.id };
  }
}

// ── PROPFIND XML payload (current-user-principal) ────────────────

const PROPFIND_PRINCIPAL_BODY = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:">
  <prop>
    <current-user-principal />
  </prop>
</propfind>`;

// ── Free-slot computation (timezone-aware) ──────────────────────────

type BusinessHoursMap = Record<string, { open: boolean; start: string; end: string }>;

const LOCAL_DAY_MAP: Record<string, string> = {
  Sun: 'sunday',
  Mon: 'monday',
  Tue: 'tuesday',
  Wed: 'wednesday',
  Thu: 'thursday',
  Fri: 'friday',
  Sat: 'saturday',
};

function computeFreeSlots(input: {
  range: DateRange;
  slotMinutes: number;
  businessHours: BusinessHoursMap;
  busyWindows: Array<{ start: Date; end: Date }>;
  timezone: string;
}): Slot[] {
  const tz = input.timezone;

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

  const localToUtc = (dateInTz: Date, timeStr: string): Date => {
    const local = toLocalParts(dateInTz);
    const [h, m] = timeStr.split(':').map((n) => parseInt(n, 10));
    const candidate = new Date(Date.UTC(local.year, local.month - 1, local.day, h, m, 0, 0));
    const candidateLocal = toLocalParts(candidate);
    const diffMs = (candidateLocal.hour * 60 + candidateLocal.minute - h * 60 - m) * 60_000;
    return new Date(candidate.getTime() - diffMs);
  };

  const slots: Slot[] = [];
  const cursor = new Date(input.range.start);

  for (let guard = 0; guard < 14 && cursor < input.range.end; guard++) {
    const local = toLocalParts(cursor);
    const dayKey = LOCAL_DAY_MAP[local.weekday];
    const day = input.businessHours[dayKey];
    if (day?.open) {
      const dayStartUtc = localToUtc(cursor, day.start);
      const dayEndUtc = localToUtc(cursor, day.end);

      const slotCursor = new Date(dayStartUtc);
      while (slotCursor.getTime() + input.slotMinutes * 60_000 <= dayEndUtc.getTime()) {
        const slotStart = new Date(slotCursor);
        const slotEnd = new Date(slotCursor.getTime() + input.slotMinutes * 60_000);
        if (slotEnd > input.range.start && slotStart < input.range.end) {
          const overlaps = input.busyWindows.some((b) => b.start < slotEnd && b.end > slotStart);
          if (!overlaps) {
            slots.push({ start: slotStart, end: slotEnd });
          }
        }
        slotCursor.setTime(slotCursor.getTime() + input.slotMinutes * 60_000);
      }
    }

    // Advance to next day (in salon timezone: add 24h and re-align)
    cursor.setTime(cursor.getTime() + 24 * 60 * 60_000);
  }
  return slots;
}

/** Shared dedupe key — must stay byte-identical to utils/dedupe.ts buildDedupeKey. */
function buildDedupeKey(input: {
  name?: string;
  phone?: string;
  email?: string;
  instagramId?: string;
}): string | null {
  const name = input.name?.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
  const phoneDigits = (input.phone ?? '').replace(/\D/g, '');
  const lastFour = phoneDigits.slice(-4);
  const emailDomain = input.email?.split('@')[1]?.toLowerCase() ?? '';
  const ig = input.instagramId?.toLowerCase() ?? '';
  const parts = [name, lastFour, emailDomain, ig].filter(Boolean);
  return parts.length > 0 ? parts.join('|') : null;
}
