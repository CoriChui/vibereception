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
import { decrypt, encrypt } from '../../../common/crypto.js';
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
 * AppleCalendarBookingProvider — CalDAV adapter for iCloud with
 * bidirectional sync.
 *
 * Auth model: HTTP Basic with Apple ID email + an app-specific password
 * (ASP) the user generates at appleid.apple.com → Sign-In and Security
 * → App-Specific Passwords. There is no OAuth flow for iCloud CalDAV;
 * Calendly dropped Apple Calendar support in August 2024 over exactly
 * this UX pain. We accept the friction (40-60% drop-off is expected per
 * HANDOFF.md) because the alternative — bridging through Google
 * Calendar — is slower and less reliable.
 *
 * Sync model:
 *   - connectWithAsp validates credentials via PROPFIND, discovers the
 *     CalDAV principal → calendar-home-set → default calendar URL,
 *     and stores it in BookingConnection.config.calendarUrl.
 *   - createBookingOrLink writes to local Booking table AND pushes the
 *     event to iCloud via CalDAV PUT (best-effort — local write always
 *     succeeds even if CalDAV push fails).
 *   - cancelBooking updates local status AND deletes the event from
 *     iCloud via CalDAV DELETE (best-effort).
 *   - rescheduleBooking updates local row AND re-pushes via CalDAV PUT.
 *   - importHistoricalBookings / pullExternalEvents issues a CalDAV
 *     REPORT to fetch events from the calendar and upserts them into
 *     the local Booking table. Available via POST /api/booking/refresh.
 *   - listAvailability reads from local Booking table (populated by
 *     the pull flow).
 *
 * All CalDAV operations are wrapped in try/catch — failures are logged
 * but never prevent local operations from succeeding.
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
   * `https://caldav.icloud.com/`, discovers the default calendar URL
   * via principal → calendar-home-set → calendar list, and stores
   * everything in BookingConnection.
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

    // Discover the default calendar URL for CalDAV sync.
    // This is best-effort — if discovery fails, we still store the
    // connection (the salon appears as "connected") and retry discovery
    // on the next CalDAV operation.
    let calendarUrl: string | null = null;
    try {
      calendarUrl = await this.discoverCalendarUrl(input.appleId, input.appSpecificPassword);
    } catch (err) {
      this.logger.warn(
        `Calendar URL discovery failed for ${input.appleId}: ${(err as Error).message}`,
      );
    }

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
        config: { caldavBase: ICLOUD_CALDAV_BASE, calendarUrl },
      },
      update: {
        provider: 'APPLE_CALENDAR',
        status: 'ACTIVE',
        externalAccountId: input.appleId,
        externalDisplayName: input.appleId,
        encryptedAccessToken: encryptedAsp,
        encryptedRefreshToken: null,
        tokenExpiresAt: null,
        config: { caldavBase: ICLOUD_CALDAV_BASE, calendarUrl },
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
   * Apple-provider Booking rows (which now include events pulled from
   * iCloud via importHistoricalBookings / refresh).
   */
  async listAvailability(
    salonId: string,
    range: DateRange,
    serviceId?: string,
    _options?: { includeSandbox?: boolean; staffMemberId?: string },
  ): Promise<Slot[]> {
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
        deletedAt: null,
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
        deletedAt: null,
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
      rescheduleUrl: b.rescheduleUrl,
      cancelUrl: b.cancelUrl,
      staffMemberId: b.staffMemberId,
      staffMemberName: b.staffMemberName,
    }));
  }

  // ── Writes ────────────────────────────────────────────────────────

  /**
   * Create a booking: writes to the local Booking table AND pushes the
   * event to iCloud via CalDAV PUT. The CalDAV push is best-effort — if
   * it fails, the local booking still stands and the user sees it in the
   * dashboard. Customer dedup uses the same fuzzy key as every other adapter.
   */
  async createBookingOrLink(salonId: string, params: CreateBookingParams): Promise<BookingResult> {
    // ── Guard pre-check (defense in depth) ───────────────────────────
    // Mirrors the BookingService service-layer check so a race that slips
    // through it can't push an event to iCloud CalDAV before the DB guard
    // fires. See google-calendar.provider.ts for the full rationale.
    const guardCollision = await this.prisma.booking.findFirst({
      where: {
        salonId,
        startTime: params.startTime,
        serviceName: params.serviceName,
        staffMemberId: params.staffMemberId ?? null,
        isSandbox: params.isSandbox ?? false,
        deletedAt: null,
        status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
      },
      select: { serviceName: true, startTime: true, staffMemberName: true },
    });
    if (guardCollision) {
      const staffSuffix = guardCollision.staffMemberName
        ? ` with ${guardCollision.staffMemberName}`
        : '';
      return {
        type: 'handoff',
        reason: `Time slot conflicts with existing ${guardCollision.serviceName} booking${staffSuffix}. Suggest a different time.`,
      };
    }

    const connection = await this.requireConnection(salonId);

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
          isSandbox: params.isSandbox ?? false,
        },
      });

      // Best-effort CalDAV PUT to push the event to iCloud
      try {
        await this.pushEventToIcloud(connection, {
          uid: booking.id,
          summary: params.serviceName,
          dtstart: params.startTime,
          dtend: endTime,
          description: `Booked via VibeReception AI${params.customerName ? ` for ${params.customerName}` : ''}`,
        });
      } catch (err) {
        this.logger.warn(`CalDAV PUT failed for booking ${booking.id}: ${(err as Error).message}`);
      }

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

    // Best-effort CalDAV DELETE to remove the event from iCloud
    try {
      const connection = await this.prisma.bookingConnection.findFirst({
        where: { salonId, provider: 'APPLE_CALENDAR' },
      });
      if (connection) {
        await this.deleteEventFromIcloud(connection, booking.id);
      }
    } catch (err) {
      this.logger.warn(`CalDAV DELETE failed for booking ${booking.id}: ${(err as Error).message}`);
    }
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
      const updated = await this.prisma.booking.update({
        where: { id: booking.id },
        data: { startTime: params.newStartTime, endTime, durationMinutes: duration },
      });

      // Best-effort CalDAV PUT to update the event in iCloud
      try {
        const connection = await this.prisma.bookingConnection.findFirst({
          where: { salonId, provider: 'APPLE_CALENDAR' },
        });
        if (connection) {
          await this.pushEventToIcloud(connection, {
            uid: updated.id,
            summary: updated.serviceName,
            dtstart: updated.startTime,
            dtend: updated.endTime,
            description: 'Rescheduled via VibeReception AI',
          });
        }
      } catch (pushErr) {
        this.logger.warn(
          `CalDAV PUT (reschedule) failed for booking ${booking.id}: ${(pushErr as Error).message}`,
        );
      }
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

  // ── CalDAV sync: pull external events ─────────────────────────────

  /**
   * Pull events from the user's iCloud calendar via CalDAV REPORT and
   * upsert them into the local Booking table. Returns the count of
   * newly created/updated booking rows.
   *
   * This is the read side of bidirectional sync. Events that originated
   * from VibeReception (identified by their UID matching a local booking id)
   * are skipped to avoid duplication. External events are created with
   * `createdVia: PROVIDER_SYNC`.
   *
   * Exposed as `importHistoricalBookings` so the BookingService refresh
   * endpoint (POST /api/booking/refresh) picks it up via duck-typing.
   */
  async importHistoricalBookings(salonId: string): Promise<number> {
    const connection = await this.requireConnection(salonId);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const asp = decrypt(connection.encryptedAccessToken, encryptionKey);
    const appleId = connection.externalAccountId;
    if (!appleId) {
      this.logger.warn(`Apple Calendar connection for salon ${salonId} has no externalAccountId`);
      return 0;
    }

    const calendarUrl = await this.resolveCalendarUrl(connection, appleId, asp);
    if (!calendarUrl) {
      this.logger.warn(`No calendar URL for salon ${salonId} — cannot pull events`);
      return 0;
    }

    const auth = Buffer.from(`${appleId}:${asp}`).toString('base64');

    // Query events from 90 days ago to 90 days in the future
    const rangeStart = new Date(Date.now() - 90 * 24 * 60 * 60_000);
    const rangeEnd = new Date(Date.now() + 90 * 24 * 60 * 60_000);
    const fmtRange = (d: Date) =>
      d
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}/, '');

    const reportBody = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">',
      '  <D:prop>',
      '    <D:getetag/>',
      '    <C:calendar-data/>',
      '  </D:prop>',
      '  <C:filter>',
      '    <C:comp-filter name="VCALENDAR">',
      '      <C:comp-filter name="VEVENT">',
      `        <C:time-range start="${fmtRange(rangeStart)}" end="${fmtRange(rangeEnd)}"/>`,
      '      </C:comp-filter>',
      '    </C:comp-filter>',
      '  </C:filter>',
      '</C:calendar-query>',
    ].join('\r\n');

    let responseText: string;
    try {
      const res = await fetch(calendarUrl, {
        method: 'REPORT',
        headers: {
          Authorization: `Basic ${auth}`,
          Depth: '1',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: reportBody,
      });
      if (res.status !== 207 && !res.ok) {
        this.logger.warn(`CalDAV REPORT returned ${res.status} for salon ${salonId}`);
        return 0;
      }
      responseText = await res.text();
    } catch (err) {
      this.logger.error(`CalDAV REPORT failed for salon ${salonId}: ${(err as Error).message}`);
      return 0;
    }

    // Parse VCALENDAR blocks out of the multi-status XML response
    const events = parseVeventsFromMultiStatus(responseText);

    // Find existing booking IDs for this salon so we can skip VibeReception-originated events
    const existingBookings = await this.prisma.booking.findMany({
      where: { salonId, provider: 'APPLE_CALENDAR' },
      select: { id: true, externalBookingId: true },
    });
    const existingIds = new Set(existingBookings.map((b) => b.id));
    const existingExternalIds = new Set(
      existingBookings.map((b) => b.externalBookingId).filter(Boolean),
    );

    let imported = 0;
    for (const evt of events) {
      // Skip events we pushed to iCloud (UID matches a local booking id)
      if (existingIds.has(evt.uid)) continue;
      // Skip events we already imported (externalBookingId match)
      if (existingExternalIds.has(evt.uid)) continue;

      if (!evt.dtstart || !evt.dtend) continue;

      const durationMs = evt.dtend.getTime() - evt.dtstart.getTime();
      const durationMinutes = Math.round(durationMs / 60_000);
      if (durationMinutes <= 0) continue;

      try {
        await this.prisma.booking.upsert({
          where: {
            // Use the external_booking_idempotency unique constraint
            external_booking_idempotency: {
              salonId,
              provider: 'APPLE_CALENDAR',
              externalBookingId: evt.uid,
            },
          },
          create: {
            salonId,
            provider: 'APPLE_CALENDAR',
            externalBookingId: evt.uid,
            serviceName: evt.summary || 'iCloud Event',
            durationMinutes,
            startTime: evt.dtstart,
            endTime: evt.dtend,
            status: BookingStatus.CONFIRMED,
            createdVia: BookingCreatedVia.PROVIDER_SYNC,
            notes: evt.description ?? null,
          },
          update: {
            serviceName: evt.summary || 'iCloud Event',
            durationMinutes,
            startTime: evt.dtstart,
            endTime: evt.dtend,
            notes: evt.description ?? null,
          },
        });
        imported++;
      } catch (err) {
        // Skip individual events that fail (e.g. unique constraint on double_booking_guard)
        this.logger.debug(`Skipping iCloud event ${evt.uid}: ${(err as Error).message}`);
      }
    }

    this.logger.log(
      `Pulled ${events.length} events from iCloud, imported/updated ${imported} for salon ${salonId}`,
    );
    return imported;
  }

  // ── CalDAV helpers ──────────────────────────────────────────────────

  /**
   * Validate an Apple ID + ASP combination by issuing a PROPFIND
   * against the iCloud CalDAV root. A 207 Multi-Status (or any 2xx)
   * response means the credentials are accepted.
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

  /**
   * Discover the default calendar URL via CalDAV principal discovery:
   *   1. PROPFIND on caldav.icloud.com → current-user-principal
   *   2. PROPFIND on principal → calendar-home-set
   *   3. PROPFIND on calendar-home-set → list calendars, pick default
   *
   * Returns null if discovery fails at any step.
   */
  private async discoverCalendarUrl(appleId: string, asp: string): Promise<string | null> {
    const auth = Buffer.from(`${appleId}:${asp}`).toString('base64');
    const headers = {
      Authorization: `Basic ${auth}`,
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8',
    };

    // Step 1: Get current-user-principal
    const principalRes = await fetch(`${ICLOUD_CALDAV_BASE}/`, {
      method: 'PROPFIND',
      headers,
      body: PROPFIND_PRINCIPAL_BODY,
    });
    if (principalRes.status !== 207) return null;
    const principalXml = await principalRes.text();
    const principalHref = extractHref(principalXml, 'current-user-principal');
    if (!principalHref) return null;

    const principalUrl = principalHref.startsWith('http')
      ? principalHref
      : `${ICLOUD_CALDAV_BASE}${principalHref}`;

    // Step 2: Get calendar-home-set from the principal
    const homeRes = await fetch(principalUrl, {
      method: 'PROPFIND',
      headers,
      body: PROPFIND_CALENDAR_HOME_BODY,
    });
    if (homeRes.status !== 207) return null;
    const homeXml = await homeRes.text();
    const homeHref = extractHref(homeXml, 'calendar-home-set');
    if (!homeHref) return null;

    const homeUrl = homeHref.startsWith('http') ? homeHref : `${ICLOUD_CALDAV_BASE}${homeHref}`;

    // Step 3: List calendars in the home-set, pick the first VEVENT calendar
    const listRes = await fetch(homeUrl, {
      method: 'PROPFIND',
      headers: { ...headers, Depth: '1' },
      body: PROPFIND_CALENDARS_BODY,
    });
    if (listRes.status !== 207) return null;
    const listXml = await listRes.text();
    const calHref = pickDefaultCalendar(listXml);
    if (!calHref) return null;

    const calUrl = calHref.startsWith('http') ? calHref : `${ICLOUD_CALDAV_BASE}${calHref}`;

    this.logger.log(`Discovered iCloud calendar URL: ${calUrl}`);
    return calUrl;
  }

  /**
   * Get or rediscover the calendar URL from a connection. If the stored
   * URL is missing (e.g. discovery failed at connect time), attempts
   * discovery again and persists the result.
   */
  private async resolveCalendarUrl(
    connection: BookingConnection,
    appleId: string,
    asp: string,
  ): Promise<string | null> {
    const config = connection.config as { calendarUrl?: string } | null;
    if (config?.calendarUrl) return config.calendarUrl;

    // Retry discovery
    const calendarUrl = await this.discoverCalendarUrl(appleId, asp);
    if (calendarUrl) {
      await this.prisma.bookingConnection.update({
        where: { id: connection.id },
        data: {
          config: { ...(connection.config as Record<string, unknown> | null), calendarUrl },
        },
      });
    }
    return calendarUrl;
  }

  /**
   * Push an event to iCloud via CalDAV PUT. The event URL uses the
   * booking's UUID as filename so re-puts (reschedule) overwrite the
   * same resource.
   */
  private async pushEventToIcloud(
    connection: BookingConnection,
    event: { uid: string; summary: string; dtstart: Date; dtend: Date; description?: string },
  ): Promise<void> {
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const asp = decrypt(connection.encryptedAccessToken, encryptionKey);
    const appleId = connection.externalAccountId;
    if (!appleId) return;

    const calendarUrl = await this.resolveCalendarUrl(connection, appleId, asp);
    if (!calendarUrl) return;

    const auth = Buffer.from(`${appleId}:${asp}`).toString('base64');
    const icsBody = buildIcsEvent(event);
    const eventUrl = `${calendarUrl}${event.uid}.ics`;

    const res = await fetch(eventUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'text/calendar; charset=utf-8',
      },
      body: icsBody,
    });

    if (res.status >= 200 && res.status < 300) {
      this.logger.debug(`CalDAV PUT succeeded for ${event.uid}`);
    } else {
      this.logger.warn(`CalDAV PUT returned ${res.status} for ${event.uid}`);
    }
  }

  /**
   * Delete an event from iCloud via CalDAV DELETE.
   */
  private async deleteEventFromIcloud(
    connection: BookingConnection,
    bookingId: string,
  ): Promise<void> {
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const asp = decrypt(connection.encryptedAccessToken, encryptionKey);
    const appleId = connection.externalAccountId;
    if (!appleId) return;

    const calendarUrl = await this.resolveCalendarUrl(connection, appleId, asp);
    if (!calendarUrl) return;

    const auth = Buffer.from(`${appleId}:${asp}`).toString('base64');
    const eventUrl = `${calendarUrl}${bookingId}.ics`;

    const res = await fetch(eventUrl, {
      method: 'DELETE',
      headers: { Authorization: `Basic ${auth}` },
    });

    if (res.status >= 200 && res.status < 300) {
      this.logger.debug(`CalDAV DELETE succeeded for ${bookingId}`);
    } else if (res.status === 404) {
      // Event already gone — not an error
      this.logger.debug(`CalDAV DELETE: event ${bookingId} not found (already removed)`);
    } else {
      this.logger.warn(`CalDAV DELETE returned ${res.status} for ${bookingId}`);
    }
  }

  // ── Internal helpers ──────────────────────────────────────────────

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
      const existing = await this.prisma.customer.findFirst({
        where: { salonId, dedupeKey, deletedAt: null },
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
        provider: 'APPLE_CALENDAR',
        dedupeKey,
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      },
    });
    return { id: created.id };
  }
}

// ── CalDAV XML payloads ────────────────────────────────────────────

const PROPFIND_PRINCIPAL_BODY = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:">
  <prop>
    <current-user-principal />
  </prop>
</propfind>`;

const PROPFIND_CALENDAR_HOME_BODY = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <prop>
    <C:calendar-home-set />
  </prop>
</propfind>`;

const PROPFIND_CALENDARS_BODY = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">
  <prop>
    <resourcetype />
    <displayname />
    <C:supported-calendar-component-set />
  </prop>
</propfind>`;

// ── ICS event builder ─────────────────────────────────────────────

function buildIcsEvent(params: {
  uid: string;
  summary: string;
  dtstart: Date;
  dtend: Date;
  description?: string;
}): string {
  const formatDt = (d: Date) =>
    d
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}/, '');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//VibeReception//EN',
    'BEGIN:VEVENT',
    `UID:${params.uid}`,
    `DTSTAMP:${formatDt(new Date())}`,
    `DTSTART:${formatDt(params.dtstart)}`,
    `DTEND:${formatDt(params.dtend)}`,
    `SUMMARY:${params.summary}`,
    params.description ? `DESCRIPTION:${params.description}` : '',
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .filter(Boolean)
    .join('\r\n');
}

// ── CalDAV XML response parsing helpers ───────────────────────────

/**
 * Extract the first href inside a named element from a WebDAV
 * multi-status XML response. Handles both DAV: namespaced and
 * CalDAV namespaced elements.
 *
 * Example: extractHref(xml, 'current-user-principal') finds
 * `<current-user-principal><href>/123/principal/</href></current-user-principal>`
 */
function extractHref(xml: string, elementName: string): string | null {
  // Match with or without namespace prefix (D:, d:, etc.)
  const patterns = [
    new RegExp(`<[^>]*${elementName}[^>]*>\\s*<[^>]*href[^>]*>([^<]+)<`, 'i'),
    new RegExp(`<[^>]*${elementName}[^>]*>[\\s\\S]*?<[^>]*href[^>]*>([^<]+)<`, 'i'),
  ];
  for (const re of patterns) {
    const match = xml.match(re);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

/**
 * Pick the default calendar from a PROPFIND listing of calendars.
 * Prefers the first calendar that supports VEVENT and has a non-empty
 * displayname. Falls back to the first calendar found.
 */
function pickDefaultCalendar(xml: string): string | null {
  // Split into response blocks
  const responseBlocks = xml.split(/<\/?\w*:?response>/i).filter((b) => b.includes('<'));

  let fallbackHref: string | null = null;

  for (const block of responseBlocks) {
    // Check if this is a calendar resource (contains <calendar/> in resourcetype)
    const isCalendar = /<[^>]*calendar\s*\/?\s*>/i.test(block);
    if (!isCalendar) continue;

    // Extract href
    const hrefMatch = block.match(/<[^>]*href[^>]*>([^<]+)</i);
    if (!hrefMatch?.[1]) continue;
    const href = hrefMatch[1].trim();

    // Check if it supports VEVENT
    const supportsVevent = /VEVENT/i.test(block);

    if (supportsVevent) return href;
    if (!fallbackHref) fallbackHref = href;
  }

  return fallbackHref;
}

/** Parsed VEVENT data from a CalDAV REPORT response. */
type ParsedVevent = {
  uid: string;
  summary: string;
  dtstart: Date | null;
  dtend: Date | null;
  description: string | null;
};

/**
 * Parse VCALENDAR/VEVENT data out of a CalDAV multi-status XML response.
 * The calendar-data element contains raw ICS text. We extract the VEVENT
 * properties we care about via simple line-based parsing.
 */
function parseVeventsFromMultiStatus(xml: string): ParsedVevent[] {
  const events: ParsedVevent[] = [];

  // Extract all calendar-data content blocks
  const calDataRegex = /<[^>]*calendar-data[^>]*>([\s\S]*?)<\/[^>]*calendar-data>/gi;
  let calMatch: RegExpExecArray | null;
  while ((calMatch = calDataRegex.exec(xml)) !== null) {
    const icsText = calMatch[1]
      // Unescape XML entities
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");

    // Handle folded lines (RFC 5545: lines starting with space/tab are continuations)
    const unfoldedIcs = icsText.replace(/\r?\n[ \t]/g, '');

    const lines = unfoldedIcs.split(/\r?\n/);
    let inVevent = false;
    let uid = '';
    let summary = '';
    let dtstart = '';
    let dtend = '';
    let description = '';

    for (const line of lines) {
      if (line.startsWith('BEGIN:VEVENT')) {
        inVevent = true;
        uid = '';
        summary = '';
        dtstart = '';
        dtend = '';
        description = '';
        continue;
      }
      if (line.startsWith('END:VEVENT')) {
        if (uid) {
          events.push({
            uid,
            summary,
            dtstart: parseIcsDt(dtstart),
            dtend: parseIcsDt(dtend),
            description: description || null,
          });
        }
        inVevent = false;
        continue;
      }
      if (!inVevent) continue;

      // Handle properties with parameters (e.g. DTSTART;TZID=America/New_York:20260409T090000)
      if (line.startsWith('UID:') || line.startsWith('UID;')) {
        uid = line.slice(line.indexOf(':') + 1).trim();
      } else if (line.startsWith('SUMMARY:') || line.startsWith('SUMMARY;')) {
        summary = line.slice(line.indexOf(':') + 1).trim();
      } else if (line.startsWith('DTSTART:') || line.startsWith('DTSTART;')) {
        dtstart = line.slice(line.indexOf(':') + 1).trim();
      } else if (line.startsWith('DTEND:') || line.startsWith('DTEND;')) {
        dtend = line.slice(line.indexOf(':') + 1).trim();
      } else if (line.startsWith('DESCRIPTION:') || line.startsWith('DESCRIPTION;')) {
        description = line.slice(line.indexOf(':') + 1).trim();
      }
    }
  }

  return events;
}

/**
 * Parse an iCalendar date-time string into a JS Date.
 * Handles formats:
 *   - 20260409T090000Z       (UTC)
 *   - 20260409T090000        (floating, treated as UTC)
 *   - 20260409               (all-day, midnight UTC)
 */
function parseIcsDt(value: string): Date | null {
  if (!value) return null;
  const clean = value.replace('Z', '');
  if (clean.length >= 15) {
    // YYYYMMDDTHHmmss
    const y = parseInt(clean.slice(0, 4), 10);
    const mo = parseInt(clean.slice(4, 6), 10) - 1;
    const d = parseInt(clean.slice(6, 8), 10);
    const h = parseInt(clean.slice(9, 11), 10);
    const mi = parseInt(clean.slice(11, 13), 10);
    const s = parseInt(clean.slice(13, 15), 10);
    return new Date(Date.UTC(y, mo, d, h, mi, s));
  }
  if (clean.length >= 8) {
    // YYYYMMDD (all-day)
    const y = parseInt(clean.slice(0, 4), 10);
    const mo = parseInt(clean.slice(4, 6), 10) - 1;
    const d = parseInt(clean.slice(6, 8), 10);
    return new Date(Date.UTC(y, mo, d, 0, 0, 0));
  }
  return null;
}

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
