import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID } from 'crypto';
import {
  BookingCreatedVia,
  BookingStatus,
  type BookingConnection,
  type Prisma,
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
import { buildDedupeKey } from '../utils/dedupe.js';

/*
 * GoogleCalendarBookingProvider — api-tier adapter.
 *
 * Talks to the Google Calendar v3 REST API directly via fetch (no
 * googleapis SDK to keep deps lean). The salon's primary calendar is
 * used unconditionally — we deliberately skip the calendar picker UI
 * for MVP per the feature 11 HANDOFF pragmatic shortcut. If a salon
 * needs a non-primary calendar later we'll add a picker on top of
 * BookingConnection.config.
 *
 * Historical import (last 12 months) snapshots events into the local
 * Booking table with event.summary as serviceName. We deliberately do
 * NOT run the events through Haiku for filtering — Smart Import handles
 * that for "raw" data sources, but Google events from a salon's calendar
 * are usually all bookings already, so the LLM step is wasted cost for
 * MVP. We can layer it on later if needed.
 *
 * Webhook watch channels are registered after OAuth connect. Google
 * sends push notifications (state: 'exists') to our receiver endpoint
 * whenever calendar events change. Channels expire after 7 days;
 * WatchChannelRenewalService (cron) renews them before expiry.
 */

const GOOGLE_OAUTH_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_OAUTH_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];

interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
  token_type?: string;
  id_token?: string;
}

interface GoogleUserInfo {
  email?: string;
  name?: string;
}

interface GoogleEvent {
  id: string;
  status: string;
  summary?: string;
  description?: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  attendees?: Array<{ email?: string; displayName?: string }>;
  organizer?: { email?: string; displayName?: string };
}

interface GoogleEventsListResponse {
  items?: GoogleEvent[];
  nextPageToken?: string;
}

interface GoogleFreeBusyResponse {
  calendars?: Record<string, { busy?: Array<{ start: string; end: string }> }>;
}

@Injectable()
export class GoogleCalendarBookingProvider implements BookingProvider, OnModuleInit {
  private readonly logger = new Logger(GoogleCalendarBookingProvider.name);

  readonly id: BookingProviderEnum = 'GOOGLE_CALENDAR';
  readonly displayName = 'Google Calendar';
  readonly tier: ProviderTier = 'api';
  readonly capabilities: BookingCapabilities = {
    canCheckAvailability: true,
    canCreateBooking: true,
    canGenerateLink: false,
    canCancel: true,
    canReschedule: true,
    supportsServices: false, // Salon services come from SalonService catalog
    supportsStaff: false,
    supportsWebhooks: true,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly registry: BookingProviderRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register('GOOGLE_CALENDAR', GoogleCalendarBookingProvider);
  }

  // ── Auth ──────────────────────────────────────────────────────────

  getAuthUrl(salonId: string): string {
    const clientId = this.config.get('googleCalendar.clientId', { infer: true });
    const redirectUri = this.config.get('googleCalendar.redirectUri', { infer: true });
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    if (!clientId || !redirectUri) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.PROVIDER_NOT_CONFIGURED,
            message: 'Google Calendar OAuth credentials are not configured',
          },
        ],
      });
    }
    const state = this.buildState(salonId, encryptionKey);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      access_type: 'offline',
      include_granted_scopes: 'true',
      prompt: 'consent', // force refresh_token issuance even on re-auth
      scope: GOOGLE_CALENDAR_SCOPES.join(' '),
      state,
    });
    return `${GOOGLE_OAUTH_AUTHORIZE}?${params.toString()}`;
  }

  async handleCallback(code: string, state: string): Promise<string> {
    const clientId = this.config.get('googleCalendar.clientId', { infer: true });
    const clientSecret = this.config.get('googleCalendar.clientSecret', { infer: true });
    const redirectUri = this.config.get('googleCalendar.redirectUri', { infer: true });
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const salonId = this.verifyState(state, encryptionKey);

    const tokenRes = await fetch(GOOGLE_OAUTH_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        code,
      }).toString(),
    });
    if (!tokenRes.ok) {
      this.logger.error(`Google token exchange failed: ${await tokenRes.text()}`);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.TOKEN_EXCHANGE_FAILED,
            message: 'Google Calendar token exchange failed',
          },
        ],
      });
    }
    const tokenData = (await tokenRes.json()) as GoogleTokenResponse;
    if (!tokenData.refresh_token) {
      // This happens when the user previously consented and Google declines
      // to re-issue a refresh token. We force prompt=consent above to
      // mitigate but log loudly if it still happens.
      this.logger.warn(
        `Google Calendar callback for salon ${salonId} returned no refresh_token — token refresh will not work`,
      );
    }

    const userInfo = await this.fetchUserInfo(tokenData.access_token);

    const encryptedAccessToken = encrypt(tokenData.access_token, encryptionKey);
    const encryptedRefreshToken = tokenData.refresh_token
      ? encrypt(tokenData.refresh_token, encryptionKey)
      : null;
    const tokenExpiresAt = new Date(Date.now() + tokenData.expires_in * 1000);

    await this.prisma.bookingConnection.upsert({
      where: { salonId },
      create: {
        salonId,
        provider: 'GOOGLE_CALENDAR',
        status: 'ACTIVE',
        externalAccountId: userInfo.email ?? 'unknown',
        externalDisplayName: userInfo.name ?? userInfo.email ?? null,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
        // primaryCalendarId stays "primary" (Google's reserved alias) — we
        // never resolve it to a real calendar ID for MVP.
        config: { calendarId: 'primary' },
      },
      update: {
        provider: 'GOOGLE_CALENDAR',
        status: 'ACTIVE',
        externalAccountId: userInfo.email ?? 'unknown',
        externalDisplayName: userInfo.name ?? userInfo.email ?? null,
        encryptedAccessToken,
        ...(encryptedRefreshToken ? { encryptedRefreshToken } : {}),
        tokenExpiresAt,
        config: { calendarId: 'primary' },
      },
    });

    // Backfill user email if still set to the synthesized Instagram address.
    // Instagram OAuth doesn't provide email, so users who signed up via IG
    // get ig_<id>@instagram.local. Now that they've connected Google, we
    // have their real email — update it so notifications (handoff, password
    // reset) reach them.
    if (userInfo.email) {
      const salon = await this.prisma.salon.findUnique({
        where: { id: salonId },
        select: { userId: true },
      });
      if (salon) {
        const user = await this.prisma.user.findUnique({
          where: { id: salon.userId },
          select: { email: true },
        });
        if (user?.email.endsWith('@instagram.local')) {
          try {
            await this.prisma.user.update({
              where: { id: salon.userId },
              data: { email: userInfo.email },
            });
            this.logger.log(
              `Updated user email from ${user.email} to ${userInfo.email} (Google Calendar OAuth)`,
            );
          } catch {
            // Non-fatal: email may already belong to another user (unique constraint)
          }
        }
      }
    }

    // Fire-and-forget historical import — runs synchronously here for the
    // MVP. For larger calendars we'd push this to ImportJobRunner with a
    // GOOGLE_CALENDAR_API source; for now we cap at 12 months and let it
    // block the callback until done.
    try {
      const imported = await this.importHistoricalBookings(salonId, 365);
      this.logger.log(`Google Calendar historical import: ${imported} events for salon ${salonId}`);
    } catch (err) {
      this.logger.warn(`Historical import failed for salon ${salonId}: ${(err as Error).message}`);
    }

    // Register a watch channel for real-time push notifications. Non-fatal
    // — if this fails the OAuth connect itself still succeeds; the salon
    // just won't receive real-time calendar updates until they re-connect.
    await this.registerWatchChannel(salonId).catch((err) => {
      this.logger.warn(
        `Google Calendar watch channel registration failed for salon ${salonId}: ${(err as Error).message} — continuing without real-time sync`,
      );
    });

    return salonId;
  }

  async disconnect(salonId: string): Promise<void> {
    // Best-effort: tear down the watch channel on Google's side before
    // wiping the connection row. If this fails we still proceed — a stale
    // channel is harmless because Google will stop delivering once the
    // token is revoked or the channel expires naturally.
    const existing = await this.prisma.bookingConnection.findFirst({
      where: { salonId, provider: 'GOOGLE_CALENDAR' },
    });
    if (existing) {
      const cfg = (existing.config ?? {}) as {
        watchChannelId?: string;
        watchResourceId?: string;
      };
      if (cfg.watchChannelId && cfg.watchResourceId) {
        const encryptionKey = this.config.get('encryptionKey', { infer: true });
        try {
          const accessToken = decrypt(existing.encryptedAccessToken, encryptionKey);
          await fetch(`${GOOGLE_CALENDAR_API}/channels/stop`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              id: cfg.watchChannelId,
              resourceId: cfg.watchResourceId,
            }),
          });
        } catch (err) {
          this.logger.warn(
            `Google Calendar watch channel teardown failed for salon ${salonId}: ${(err as Error).message}`,
          );
        }
      }
    }

    await this.prisma.bookingConnection.deleteMany({
      where: { salonId, provider: 'GOOGLE_CALENDAR' },
    });
    await this.prisma.salon.update({
      where: { id: salonId },
      data: { activeBookingProvider: 'BUILT_IN' },
    });
  }

  async refreshTokenIfNeeded(salonId: string): Promise<void> {
    const connection = await this.requireConnection(salonId);
    await this.refreshIfExpiring(connection);
  }

  // ── Reads ─────────────────────────────────────────────────────────

  /**
   * Returns FREE slots inside `range`, computed by inverting Google's
   * /freebusy "busy" windows against the salon's businessHours.
   * Slot duration defaults to 30 minutes (or the requested service's
   * duration when serviceId is provided).
   */
  async listAvailability(
    salonId: string,
    range: DateRange,
    serviceId?: string,
    _options?: { includeSandbox?: boolean; staffMemberId?: string },
  ): Promise<Slot[]> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
    const calendarId = this.getCalendarId(fresh);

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

    // Pull busy windows for the requested range
    const freeBusyRes = await fetch(`${GOOGLE_CALENDAR_API}/freeBusy`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        timeMin: range.start.toISOString(),
        timeMax: range.end.toISOString(),
        timeZone: salon.timezone,
        items: [{ id: calendarId }],
      }),
    });
    if (!freeBusyRes.ok) {
      this.logger.warn(`Google freeBusy failed: ${await freeBusyRes.text()}`);
      return [];
    }
    const freeBusyData = (await freeBusyRes.json()) as GoogleFreeBusyResponse;
    const busy = freeBusyData.calendars?.[calendarId]?.busy ?? [];
    const busyWindows = busy.map((b) => ({
      start: new Date(b.start),
      end: new Date(b.end),
    }));

    return computeFreeSlots({
      range,
      slotMinutes,
      businessHours: (salon.businessHours ?? {}) as BusinessHoursMap,
      busyWindows,
      timezone: salon.timezone,
    });
  }

  async listBookings(salonId: string, range: DateRange): Promise<BookingRecord[]> {
    const rows = await this.prisma.booking.findMany({
      where: {
        salonId,
        deletedAt: null,
        provider: 'GOOGLE_CALENDAR',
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

  // ── Writes (api-tier — direct events.insert) ─────────────────────

  async createBookingOrLink(salonId: string, params: CreateBookingParams): Promise<BookingResult> {
    // ── Guard pre-check (defense in depth) ───────────────────────────
    // BookingService runs a service-layer conflict check BEFORE dispatching
    // to us, but concurrent attempts can race past it and the DB-level
    // `double_booking_guard` partial unique index (see migration) would
    // otherwise only trip AFTER we've already POSTed the event to Google.
    // That leaked a phantom Google Calendar event on P2002. Running the
    // check before the OAuth + fetch dance keeps the external calendar
    // clean and avoids unnecessary token decryption.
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
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
    const calendarId = this.getCalendarId(fresh);

    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { timezone: true },
    });
    const timezone = salon?.timezone ?? 'UTC';

    const endTime = new Date(params.startTime.getTime() + params.durationMinutes * 60_000);

    const eventBody: Record<string, unknown> = {
      summary: params.serviceName,
      description: this.buildEventDescription(params),
      start: { dateTime: toLocalIso(params.startTime, timezone), timeZone: timezone },
      end: { dateTime: toLocalIso(endTime, timezone), timeZone: timezone },
    };
    if (params.customerEmail) {
      eventBody.attendees = [
        { email: params.customerEmail, displayName: params.customerName ?? undefined },
      ];
    }

    const insertRes = await fetch(
      `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(eventBody),
      },
    );
    if (!insertRes.ok) {
      const errorText = await insertRes.text();
      this.logger.error(`Google events.insert failed: ${errorText}`);
      return { type: 'handoff', reason: 'Could not create Google Calendar event' };
    }
    const created = (await insertRes.json()) as GoogleEvent;

    // Mirror into local Booking table
    const customer = await this.upsertCustomer(salonId, params);
    let localBookingId = '';
    try {
      const localBooking = await this.prisma.booking.create({
        data: {
          salonId,
          customerId: customer?.id ?? null,
          provider: 'GOOGLE_CALENDAR',
          externalBookingId: created.id,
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
      localBookingId = localBooking.id;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'P2002') {
        // Already mirrored — fetch the existing row.
        const existing = await this.prisma.booking.findFirst({
          where: {
            salonId,
            deletedAt: null,
            provider: 'GOOGLE_CALENDAR',
            externalBookingId: created.id,
          },
        });
        if (existing) localBookingId = existing.id;
      } else {
        throw err;
      }
    }

    return {
      type: 'booking',
      bookingId: localBookingId,
      confirmedAt: new Date(),
      serviceName: params.serviceName,
      startTime: params.startTime,
      endTime,
    };
  }

  async cancelBooking(salonId: string, ref: BookingRef): Promise<void> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
    const calendarId = this.getCalendarId(fresh);

    const booking = await this.findBooking(salonId, ref);
    if (!booking.externalBookingId) {
      throw new BadRequestException({
        errors: [{ code: ErrorCodes.BOOKING.CANCEL_FAILED, message: 'Missing external event id' }],
      });
    }

    const res = await fetch(
      `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(booking.externalBookingId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    if (!res.ok && res.status !== 404 && res.status !== 410) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.CANCEL_FAILED,
            message: `Google Calendar cancel failed: ${res.status}`,
          },
        ],
      });
    }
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
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
    const calendarId = this.getCalendarId(fresh);

    const booking = await this.findBooking(salonId, ref);
    if (!booking.externalBookingId) {
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.BOOKING.RESCHEDULE_FAILED, message: 'Missing external event id' },
        ],
      });
    }

    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { timezone: true },
    });
    const timezone = salon?.timezone ?? 'UTC';
    const duration = params.newDurationMinutes ?? booking.durationMinutes;
    const endTime = new Date(params.newStartTime.getTime() + duration * 60_000);

    const res = await fetch(
      `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(booking.externalBookingId)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          start: { dateTime: toLocalIso(params.newStartTime, timezone), timeZone: timezone },
          end: { dateTime: toLocalIso(endTime, timezone), timeZone: timezone },
        }),
      },
    );
    if (!res.ok) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.RESCHEDULE_FAILED,
            message: `Google Calendar reschedule failed: ${res.status}`,
          },
        ],
      });
    }

    try {
      await this.prisma.booking.update({
        where: { id: booking.id },
        data: { startTime: params.newStartTime, endTime, durationMinutes: duration },
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'P2002') {
        throw new ConflictException({
          errors: [{ code: ErrorCodes.BOOKING.DOUBLE_BOOKING, message: 'Slot already booked' }],
        });
      }
      throw err;
    }
  }

  // ── Historical import (no LLM, snapshot-only) ────────────────────

  /**
   * Pull the last `daysBack` days of events from the user's primary
   * calendar and snapshot them into the local Booking table. Per
   * HANDOFF.md pragmatic shortcut, we deliberately skip running these
   * through the Haiku extractor — event.summary is used directly as
   * serviceName. Cancelled events are skipped. All-day events are
   * skipped (no dateTime, just date).
   */
  async importHistoricalBookings(salonId: string, daysBack = 365): Promise<number> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
    const calendarId = this.getCalendarId(fresh);

    const timeMin = new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000).toISOString();
    let imported = 0;
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        timeMin,
        singleEvents: 'true',
        showDeleted: 'false',
        maxResults: '250',
        orderBy: 'startTime',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const url = `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!res.ok) {
        this.logger.warn(`Google events.list failed: ${await res.text()}`);
        break;
      }
      const data = (await res.json()) as GoogleEventsListResponse;
      for (const event of data.items ?? []) {
        if (event.status === 'cancelled') continue;
        // Skip events with "Canceled:" prefix (Calendly adds this when it cancels
        // a Google Calendar event — the Google event status stays 'confirmed')
        if (event.summary?.startsWith('Canceled:')) continue;
        if (!event.start.dateTime || !event.end.dateTime) continue; // skip all-day
        const startTime = new Date(event.start.dateTime);
        const endTime = new Date(event.end.dateTime);
        if (Number.isNaN(startTime.getTime()) || Number.isNaN(endTime.getTime())) continue;
        const durationMinutes = Math.max(
          1,
          Math.round((endTime.getTime() - startTime.getTime()) / 60_000),
        );
        const summary = event.summary?.trim() || 'Untitled event';
        try {
          await this.prisma.booking.upsert({
            where: {
              external_booking_idempotency: {
                salonId,
                provider: 'GOOGLE_CALENDAR',
                externalBookingId: event.id,
              },
            },
            create: {
              salonId,
              provider: 'GOOGLE_CALENDAR',
              externalBookingId: event.id,
              serviceName: summary,
              durationMinutes,
              startTime,
              endTime,
              status: BookingStatus.CONFIRMED,
              createdVia: BookingCreatedVia.IMPORTED,
              notes: event.description ?? null,
            },
            update: {
              serviceName: summary,
              startTime,
              endTime,
              durationMinutes,
              notes: event.description ?? null,
            },
          });
          imported += 1;
        } catch (err) {
          this.logger.warn(`Google import skip ${event.id}: ${(err as Error).message}`);
        }
      }
      pageToken = data.nextPageToken;
    } while (pageToken);

    return imported;
  }

  // ── Watch channel (push notifications) ──────────────────────────

  /**
   * Register a Google Calendar watch channel so Google sends push
   * notifications to our webhook endpoint whenever events change on
   * the user's primary calendar. The channel ID and resource ID are
   * persisted in BookingConnection.config for teardown and renewal.
   *
   * Channels expire after 7 days. A renewal cron job is required to
   * call this method periodically for active connections whose channel
   * is near expiry.
   *
   * TODO: Implement a scheduled task (e.g. NestJS @Cron or ImportJobRunner
   * style polling) that iterates GOOGLE_CALENDAR connections where
   * config.watchExpiration < now() + 1 day and re-registers the channel.
   */
  /**
   * Register (or re-register) a Google Calendar watch channel for the
   * given salon. Resolves the access token internally and refreshes it
   * if needed, so callers only need the salonId.
   *
   * Called at OAuth-connect time and by WatchChannelRenewalService (cron)
   * to renew channels before their 7-day TTL expires.
   */
  async registerWatchChannel(salonId: string): Promise<void> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);

    const frontendUrl = this.config.get('frontendUrl', { infer: true });
    // Same origin as the OAuth callback — in dev this is the ngrok static
    // domain; in prod it's the public API host. Reuses FRONTEND_URL for
    // consistency with Calendly's webhook registration pattern.
    const webhookUrl = `${frontendUrl}/api/booking/webhooks/google`;

    const channelId = randomUUID();
    const expiration = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days

    const watchRes = await fetch(`${GOOGLE_CALENDAR_API}/calendars/primary/events/watch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id: channelId,
        type: 'web_hook',
        address: webhookUrl,
        expiration: expiration.toString(),
      }),
    });

    if (!watchRes.ok) {
      const body = await watchRes.text();
      throw new Error(`Google Calendar events.watch returned ${watchRes.status}: ${body}`);
    }

    const watchData = (await watchRes.json()) as {
      id: string;
      resourceId: string;
      expiration: string;
    };

    // Persist channel metadata in the connection's config JSON for
    // later teardown (disconnect) and renewal (cron).
    const existingConfig = (fresh.config as Record<string, unknown> | null) ?? {};
    await this.prisma.bookingConnection.update({
      where: { id: fresh.id },
      data: {
        config: {
          ...existingConfig,
          watchChannelId: watchData.id,
          watchResourceId: watchData.resourceId,
          watchExpiration: parseInt(watchData.expiration, 10),
        },
      },
    });

    this.logger.log(
      `Registered Google Calendar watch channel for salon ${salonId}: channelId=${watchData.id}, expires=${new Date(parseInt(watchData.expiration, 10)).toISOString()}`,
    );
  }

  /**
   * Handle a Google Calendar push notification. Called by the webhook
   * receiver endpoint when Google delivers a channel notification with
   * state='exists' (i.e. events have changed).
   *
   * Looks up the BookingConnection by the channel ID stored in config,
   * fetches recently-updated events, and upserts them into the local
   * Booking table. Cancelled events are marked as CANCELLED.
   *
   * WebhookLog audit trail follows the same pattern as Calendly.
   */
  async handlePushNotification(channelId: string, resourceId: string): Promise<void> {
    // ── Audit log: record receipt ────────────────────────────────────
    let webhookLogId: string | null = null;
    try {
      const log = await this.prisma.webhookLog.create({
        data: {
          provider: 'GOOGLE_CALENDAR',
          event: 'push_notification',
          externalBookingId: null,
          salonId: null,
          status: 'received',
          payload: { channelId, resourceId } as unknown as Prisma.InputJsonValue,
        },
      });
      webhookLogId = log.id;
    } catch (logErr) {
      this.logger.warn(`Failed to create Google webhook audit log: ${(logErr as Error).message}`);
    }

    // Find the connection that registered this channel. Prisma's JSON
    // path filter lets us query inside the config column directly.
    const connection = await this.prisma.bookingConnection.findFirst({
      where: {
        provider: 'GOOGLE_CALENDAR',
        config: { path: ['watchChannelId'], equals: channelId },
      },
    });
    if (!connection) {
      this.logger.warn(
        `Google push notification for unknown channelId ${channelId} — no matching BookingConnection`,
      );
      return;
    }

    // Back-fill salonId on the audit log now that we resolved it.
    if (webhookLogId) {
      try {
        await this.prisma.webhookLog.update({
          where: { id: webhookLogId },
          data: { salonId: connection.salonId },
        });
      } catch (logErr) {
        this.logger.warn(
          `Failed to update Google webhook audit log salonId: ${(logErr as Error).message}`,
        );
      }
    }

    // Log a warning if the watch channel is near expiry (< 1 day remaining).
    const cfg = (connection.config ?? {}) as { watchExpiration?: number };
    if (cfg.watchExpiration) {
      const remainingMs = cfg.watchExpiration - Date.now();
      if (remainingMs < 24 * 60 * 60 * 1000) {
        this.logger.warn(
          `Google Calendar watch channel for salon ${connection.salonId} expires in ${Math.round(remainingMs / 3600_000)}h — renewal needed`,
        );
      }
    }

    try {
      // Refresh token if needed, then fetch events updated in the last hour
      // (safe overlap window — Google may batch notifications).
      const fresh = await this.refreshIfExpiring(connection);
      const encryptionKey = this.config.get('encryptionKey', { infer: true });
      const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
      const calendarId = this.getCalendarId(fresh);

      const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const params = new URLSearchParams({
        updatedMin: since,
        singleEvents: 'true',
        showDeleted: 'true', // include cancelled events so we can mark them
        maxResults: '250',
        orderBy: 'updated',
      });
      const url = `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`;
      const eventsRes = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!eventsRes.ok) {
        throw new Error(`Google events.list failed: ${await eventsRes.text()}`);
      }
      const data = (await eventsRes.json()) as GoogleEventsListResponse;

      let synced = 0;
      for (const event of data.items ?? []) {
        // Skip all-day events (no dateTime, just date)
        if (!event.start?.dateTime || !event.end?.dateTime) continue;

        const startTime = new Date(event.start.dateTime);
        const endTime = new Date(event.end.dateTime);
        if (Number.isNaN(startTime.getTime()) || Number.isNaN(endTime.getTime())) continue;
        const durationMinutes = Math.max(
          1,
          Math.round((endTime.getTime() - startTime.getTime()) / 60_000),
        );
        const summary = event.summary?.trim() || 'Untitled event';

        try {
          if (event.status === 'cancelled') {
            // Mark existing booking as cancelled if we have it
            const existing = await this.prisma.booking.findUnique({
              where: {
                external_booking_idempotency: {
                  salonId: connection.salonId,
                  provider: 'GOOGLE_CALENDAR',
                  externalBookingId: event.id,
                },
              },
            });
            if (existing && existing.status !== BookingStatus.CANCELLED) {
              await this.prisma.booking.update({
                where: { id: existing.id },
                data: { status: BookingStatus.CANCELLED },
              });
              this.logger.log(`Google push: cancelled booking ${existing.id} (event ${event.id})`);
            }
          } else {
            // Upsert: create or update the event in the local Booking table
            await this.prisma.booking.upsert({
              where: {
                external_booking_idempotency: {
                  salonId: connection.salonId,
                  provider: 'GOOGLE_CALENDAR',
                  externalBookingId: event.id,
                },
              },
              create: {
                salonId: connection.salonId,
                provider: 'GOOGLE_CALENDAR',
                externalBookingId: event.id,
                serviceName: summary,
                durationMinutes,
                startTime,
                endTime,
                status: BookingStatus.CONFIRMED,
                createdVia: BookingCreatedVia.PROVIDER_SYNC,
                notes: event.description ?? null,
              },
              update: {
                serviceName: summary,
                startTime,
                endTime,
                durationMinutes,
                status: BookingStatus.CONFIRMED,
                notes: event.description ?? null,
              },
            });
          }
          synced += 1;
        } catch (err) {
          this.logger.warn(`Google push sync skip ${event.id}: ${(err as Error).message}`);
        }
      }

      this.logger.log(
        `Google push notification processed for salon ${connection.salonId}: ${synced} events synced`,
      );

      // ── Audit log: mark processed ───────────────────────────────────
      if (webhookLogId) {
        try {
          await this.prisma.webhookLog.update({
            where: { id: webhookLogId },
            data: { status: 'processed' },
          });
        } catch (logErr) {
          this.logger.warn(
            `Failed to update Google webhook audit log to processed: ${(logErr as Error).message}`,
          );
        }
      }
    } catch (err) {
      // ── Audit log: mark failed ──────────────────────────────────────
      if (webhookLogId) {
        try {
          await this.prisma.webhookLog.update({
            where: { id: webhookLogId },
            data: {
              status: 'failed',
              error: (err as Error).message,
            },
          });
        } catch (logErr) {
          this.logger.warn(
            `Failed to update Google webhook audit log to failed: ${(logErr as Error).message}`,
          );
        }
      }
      this.logger.error(
        `Google push notification processing failed for salon ${connection.salonId}: ${(err as Error).message}`,
      );
      throw err;
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────

  private buildState(salonId: string, encryptionKey: string): string {
    const timestamp = Date.now().toString();
    const hmac = createHmac('sha256', encryptionKey)
      .update(`${salonId}:${timestamp}`)
      .digest('hex');
    return `${salonId}:${timestamp}:${hmac}`;
  }

  private verifyState(state: string, encryptionKey: string): string {
    const parts = state.split(':');
    if (parts.length !== 3) {
      throw new BadRequestException({
        errors: [{ code: ErrorCodes.BOOKING.INVALID_STATE, message: 'Invalid OAuth state' }],
      });
    }
    const [salonId, timestamp, receivedHmac] = parts;
    const expectedHmac = createHmac('sha256', encryptionKey)
      .update(`${salonId}:${timestamp}`)
      .digest('hex');
    if (receivedHmac !== expectedHmac) {
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.BOOKING.INVALID_STATE, message: 'Invalid OAuth state signature' },
        ],
      });
    }
    const tenMinutes = 10 * 60 * 1000;
    if (Date.now() - parseInt(timestamp, 10) > tenMinutes) {
      throw new BadRequestException({
        errors: [{ code: ErrorCodes.BOOKING.INVALID_STATE, message: 'OAuth state has expired' }],
      });
    }
    return salonId;
  }

  private async fetchUserInfo(accessToken: string): Promise<GoogleUserInfo> {
    try {
      const res = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return {};
      return (await res.json()) as GoogleUserInfo;
    } catch (err) {
      this.logger.warn(`Google userinfo fetch failed: ${(err as Error).message}`);
      return {};
    }
  }

  private async requireConnection(salonId: string): Promise<BookingConnection> {
    const connection = await this.prisma.bookingConnection.findFirst({
      where: { salonId, provider: 'GOOGLE_CALENDAR' },
    });
    if (!connection) {
      throw new NotFoundException({
        errors: [
          {
            code: ErrorCodes.BOOKING.CONNECTION_NOT_FOUND,
            message: 'Google Calendar not connected',
          },
        ],
      });
    }
    return connection;
  }

  private async refreshIfExpiring(connection: BookingConnection): Promise<BookingConnection> {
    const fiveMinutesFromNow = new Date(Date.now() + 5 * 60 * 1000);
    if (connection.tokenExpiresAt && connection.tokenExpiresAt > fiveMinutesFromNow) {
      return connection;
    }
    if (!connection.encryptedRefreshToken) {
      this.logger.warn(`Google connection ${connection.id} has no refresh token`);
      return connection;
    }
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const clientId = this.config.get('googleCalendar.clientId', { infer: true });
    const clientSecret = this.config.get('googleCalendar.clientSecret', { infer: true });
    const refreshToken = decrypt(connection.encryptedRefreshToken, encryptionKey);

    const tokenRes = await fetch(GOOGLE_OAUTH_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
      }).toString(),
    });
    if (!tokenRes.ok) {
      this.logger.error(`Google token refresh failed: ${await tokenRes.text()}`);
      return connection;
    }
    const tokenData = (await tokenRes.json()) as GoogleTokenResponse;
    return this.prisma.bookingConnection.update({
      where: { id: connection.id },
      data: {
        encryptedAccessToken: encrypt(tokenData.access_token, encryptionKey),
        tokenExpiresAt: new Date(Date.now() + tokenData.expires_in * 1000),
      },
    });
  }

  private getCalendarId(connection: BookingConnection): string {
    const cfg = (connection.config ?? {}) as { calendarId?: string };
    return cfg.calendarId ?? 'primary';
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

  private buildEventDescription(params: CreateBookingParams): string {
    const lines: string[] = [];
    if (params.customerName) lines.push(`Customer: ${params.customerName}`);
    if (params.customerPhone) lines.push(`Phone: ${params.customerPhone}`);
    if (params.customerEmail) lines.push(`Email: ${params.customerEmail}`);
    if (params.notes) lines.push('', params.notes);
    lines.push('', 'Booked via VibeReception AI');
    return lines.join('\n');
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
        provider: 'GOOGLE_CALENDAR',
        dedupeKey,
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      },
    });
    return { id: created.id };
  }
}

// ── Free/Busy → free-slot computation (timezone-aware) ──────────────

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

/**
 * Convert a UTC Date to a local ISO-8601 datetime string WITHOUT an offset
 * suffix (e.g. "2026-04-09T14:30:00"). Google Calendar API ignores the
 * `timeZone` field when `dateTime` already contains a timezone indicator
 * (Z or +HH:MM), so we must strip it to let the separate `timeZone`
 * parameter take effect.
 */
function toLocalIso(d: Date, tz: string): string {
  return d.toLocaleString('sv-SE', { timeZone: tz }).replace(' ', 'T');
}
