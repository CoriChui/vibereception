import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import type {
  BookingConnection,
  BookingProvider as BookingProviderEnum,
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
  BookingResult,
  CreateBookingParams,
  DateRange,
  ProviderTier,
  Slot,
} from '../types.js';

/*
 * CalendlyBookingProvider — link-tier adapter.
 *
 * Calendly does not expose a "create booking" API for third-party apps.
 * Instead we create a single-use scheduling link via /scheduling_links and
 * hand it off to the customer in the DM. The customer clicks through and
 * books on Calendly's own UI; Calendly notifies the salon via its normal
 * confirmation email flow. A webhook subscription (future work) syncs the
 * confirmed event back into our Booking table.
 *
 * The old CalendlyModule stays wired up for backward compatibility during
 * the migration window. This adapter reads the same underlying connection
 * data via the new booking_connections table (populated from
 * calendly_connections by the 20260408085258_add_booking_foundation migration).
 */

interface CalendlyTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  created_at: number;
}

interface CalendlyUserResponse {
  resource: {
    uri: string;
    name: string;
    current_organization: string;
  };
}

interface CalendlyBusyTimesResponse {
  collection: Array<{
    type: string;
    start_time: string;
    end_time: string;
  }>;
}

interface CalendlyScheduledEventsResponse {
  collection: Array<{
    uri: string;
    name: string;
    status: string;
    start_time: string;
    end_time: string;
    event_memberships?: Array<{ user_email?: string; user_name?: string }>;
  }>;
  pagination?: { next_page?: string };
}

interface CalendlySchedulingLinkResponse {
  resource: {
    booking_url: string;
  };
}

@Injectable()
export class CalendlyBookingProvider implements BookingProvider, OnModuleInit {
  private readonly logger = new Logger(CalendlyBookingProvider.name);

  readonly id: BookingProviderEnum = 'CALENDLY';
  readonly displayName = 'Calendly';
  readonly tier: ProviderTier = 'link';
  readonly capabilities: BookingCapabilities = {
    canCheckAvailability: true,
    canCreateBooking: false, // Calendly doesn't let third parties create bookings
    canGenerateLink: true,
    canCancel: false,
    canReschedule: false,
    supportsServices: true, // Event types act as services
    supportsStaff: false,
    supportsWebhooks: true,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly registry: BookingProviderRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register('CALENDLY', CalendlyBookingProvider);
  }

  // ── Auth ──────────────────────────────────────────────────────────

  getAuthUrl(salonId: string): string {
    const clientId = this.config.get('calendly.clientId', { infer: true });
    const redirectUri = this.config.get('calendly.redirectUri', { infer: true });
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const state = this.buildState(salonId, encryptionKey);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      state,
    });
    return `https://auth.calendly.com/oauth/authorize?${params.toString()}`;
  }

  async handleCallback(code: string, state: string): Promise<void> {
    const clientId = this.config.get('calendly.clientId', { infer: true });
    const clientSecret = this.config.get('calendly.clientSecret', { infer: true });
    const redirectUri = this.config.get('calendly.redirectUri', { infer: true });
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const salonId = this.verifyState(state, encryptionKey);

    const tokenRes = await fetch('https://auth.calendly.com/oauth/token', {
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
      this.logger.error(`Calendly token exchange failed: ${await tokenRes.text()}`);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.TOKEN_EXCHANGE_FAILED,
            message: 'Calendly token exchange failed',
          },
        ],
      });
    }
    const tokenData = (await tokenRes.json()) as CalendlyTokenResponse;

    const userRes = await fetch('https://api.calendly.com/users/me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!userRes.ok) {
      throw new BadRequestException({
        errors: [{ code: ErrorCodes.BOOKING.OAUTH_FAILED, message: 'Calendly /me failed' }],
      });
    }
    const userData = (await userRes.json()) as CalendlyUserResponse;
    const calendlyUserUri = userData.resource.uri;
    const calendlyUserId = calendlyUserUri.split('/').pop() ?? calendlyUserUri;
    const orgUri = userData.resource.current_organization;
    const calendlyOrgId = orgUri.split('/').pop() ?? orgUri;

    const encryptedAccessToken = encrypt(tokenData.access_token, encryptionKey);
    const encryptedRefreshToken = encrypt(tokenData.refresh_token, encryptionKey);
    const tokenExpiresAt = new Date((tokenData.created_at + tokenData.expires_in) * 1000);

    await this.prisma.bookingConnection.upsert({
      where: { salonId },
      create: {
        salonId,
        provider: 'CALENDLY',
        status: 'ACTIVE',
        externalAccountId: calendlyUserId,
        externalDisplayName: userData.resource.name,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
        config: { calendlyOrganizationId: calendlyOrgId },
      },
      update: {
        provider: 'CALENDLY',
        status: 'ACTIVE',
        externalAccountId: calendlyUserId,
        externalDisplayName: userData.resource.name,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
        config: { calendlyOrganizationId: calendlyOrgId },
      },
    });
    await this.prisma.salon.update({
      where: { id: salonId },
      data: { activeBookingProvider: 'CALENDLY' },
    });
  }

  async disconnect(salonId: string): Promise<void> {
    await this.prisma.bookingConnection.deleteMany({
      where: { salonId, provider: 'CALENDLY' },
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
   * Calendly "availability" is actually "busy times" — we query
   * /user_busy_times for the range and let the BookingService / AI invert it
   * into free slots against the salon's business hours. For now we return
   * an empty list if there are no busy slots and let the built-in slot
   * computation on the frontend handle the display.
   *
   * Link-tier providers are mostly hand-off: the AI sends the booking link
   * and the customer books on Calendly's UI, so perfect availability
   * introspection isn't critical.
   */
  async listAvailability(salonId: string, range: DateRange, _serviceId?: string): Promise<Slot[]> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
    const userUri = `https://api.calendly.com/users/${fresh.externalAccountId}`;
    const params = new URLSearchParams({
      user: userUri,
      start_time: range.start.toISOString(),
      end_time: range.end.toISOString(),
    });
    const res = await fetch(`https://api.calendly.com/user_busy_times?${params.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      this.logger.warn(`Calendly availability check failed: ${await res.text()}`);
      return [];
    }
    // We return the INVERSE — the BookingService converts busy → free via
    // business hours subtraction. For now, we surface busy windows as slots
    // so the dashboard can visualize them; the AI tool only uses this to
    // avoid suggesting obviously-busy times.
    const data = (await res.json()) as CalendlyBusyTimesResponse;
    return data.collection.map((busy) => ({
      start: new Date(busy.start_time),
      end: new Date(busy.end_time),
    }));
  }

  async listBookings(salonId: string, range: DateRange): Promise<BookingRecord[]> {
    // Read from the local Booking table for Calendly-provider records —
    // populated by the 90-day historical import at connect time and by
    // webhook sync on new Calendly events.
    const rows = await this.prisma.booking.findMany({
      where: {
        salonId,
        provider: 'CALENDLY',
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
    }));
  }

  // ── Writes (link-tier hand-off) ──────────────────────────────────

  async createBookingOrLink(
    salonId: string,
    params: CreateBookingParams,
  ): Promise<BookingResult> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);

    // Find the user's first active event type — in the MVP we don't
    // implement a mapping UI; the salon's SalonService catalog names are
    // used directly and Calendly's event types are treated as generic.
    const eventTypesRes = await fetch(
      `https://api.calendly.com/event_types?user=https://api.calendly.com/users/${fresh.externalAccountId}&active=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!eventTypesRes.ok) {
      return {
        type: 'handoff',
        reason: 'Could not fetch Calendly event types',
      };
    }
    const eventTypes = (await eventTypesRes.json()) as {
      collection: Array<{ uri: string; name: string }>;
    };
    // Match by service name if possible, otherwise fall back to the first one
    const matching =
      eventTypes.collection.find(
        (et) => et.name.toLowerCase() === params.serviceName.toLowerCase(),
      ) ?? eventTypes.collection[0];
    if (!matching) {
      return {
        type: 'handoff',
        reason: 'No Calendly event types configured',
      };
    }

    const linkRes = await fetch('https://api.calendly.com/scheduling_links', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        max_event_count: 1,
        owner: matching.uri,
        owner_type: 'EventType',
      }),
    });
    if (!linkRes.ok) {
      this.logger.error(`Calendly scheduling link failed: ${await linkRes.text()}`);
      return {
        type: 'handoff',
        reason: 'Could not generate Calendly scheduling link',
      };
    }
    const linkData = (await linkRes.json()) as CalendlySchedulingLinkResponse;
    return { type: 'link', url: linkData.resource.booking_url };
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
          {
            code: ErrorCodes.BOOKING.INVALID_STATE,
            message: 'Invalid OAuth state signature',
          },
        ],
      });
    }
    const tenMinutes = 10 * 60 * 1000;
    if (Date.now() - parseInt(timestamp, 10) > tenMinutes) {
      throw new BadRequestException({
        errors: [
          { code: ErrorCodes.BOOKING.INVALID_STATE, message: 'OAuth state has expired' },
        ],
      });
    }
    return salonId;
  }

  private async requireConnection(salonId: string): Promise<BookingConnection> {
    const connection = await this.prisma.bookingConnection.findFirst({
      where: { salonId, provider: 'CALENDLY' },
    });
    if (!connection) {
      throw new NotFoundException({
        errors: [
          {
            code: ErrorCodes.BOOKING.CONNECTION_NOT_FOUND,
            message: 'Calendly not connected',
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
      this.logger.warn(`Calendly connection ${connection.id} has no refresh token`);
      return connection;
    }
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const clientId = this.config.get('calendly.clientId', { infer: true });
    const clientSecret = this.config.get('calendly.clientSecret', { infer: true });
    const refreshToken = decrypt(connection.encryptedRefreshToken, encryptionKey);

    const tokenRes = await fetch('https://auth.calendly.com/oauth/token', {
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
      this.logger.error(`Calendly token refresh failed: ${await tokenRes.text()}`);
      return connection;
    }
    const tokenData = (await tokenRes.json()) as CalendlyTokenResponse;
    return this.prisma.bookingConnection.update({
      where: { id: connection.id },
      data: {
        encryptedAccessToken: encrypt(tokenData.access_token, encryptionKey),
        encryptedRefreshToken: encrypt(tokenData.refresh_token, encryptionKey),
        tokenExpiresAt: new Date((tokenData.created_at + tokenData.expires_in) * 1000),
      },
    });
  }

  /**
   * Historical import of scheduled events — called at connect time to seed
   * the local Booking table with the last 90 days of Calendly events.
   * Exposed as a public method so the onboarding flow can await it.
   */
  async importHistoricalBookings(salonId: string, daysBack = 90): Promise<number> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
    const orgId = (fresh.config as { calendlyOrganizationId?: string } | null)
      ?.calendlyOrganizationId;
    if (!orgId) {
      this.logger.warn(`Calendly connection ${fresh.id} has no organization id`);
      return 0;
    }

    const minStartTime = new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000).toISOString();
    let imported = 0;
    let nextPageUrl: string | undefined;
    do {
      const url: string =
        nextPageUrl ??
        `https://api.calendly.com/scheduled_events?organization=https://api.calendly.com/organizations/${orgId}&min_start_time=${encodeURIComponent(
          minStartTime,
        )}&count=100`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!res.ok) {
        this.logger.warn(`Calendly scheduled_events failed: ${await res.text()}`);
        break;
      }
      const data = (await res.json()) as CalendlyScheduledEventsResponse;
      for (const event of data.collection) {
        if (event.status !== 'active') continue;
        const externalId = event.uri.split('/').pop() ?? event.uri;
        const startTime = new Date(event.start_time);
        const endTime = new Date(event.end_time);
        const durationMinutes = Math.round(
          (endTime.getTime() - startTime.getTime()) / 60_000,
        );
        try {
          await this.prisma.booking.upsert({
            where: {
              external_booking_idempotency: {
                salonId,
                provider: 'CALENDLY',
                externalBookingId: externalId,
              },
            },
            create: {
              salonId,
              provider: 'CALENDLY',
              externalBookingId: externalId,
              serviceName: event.name,
              durationMinutes,
              startTime,
              endTime,
              status: 'CONFIRMED',
              createdVia: 'IMPORTED',
            },
            update: {
              serviceName: event.name,
              startTime,
              endTime,
            },
          });
          imported += 1;
        } catch (err) {
          this.logger.warn(`Calendly import skip ${externalId}: ${(err as Error).message}`);
        }
      }
      nextPageUrl = data.pagination?.next_page;
    } while (nextPageUrl);

    this.logger.log(`Imported ${imported} historical Calendly bookings for salon ${salonId}`);
    return imported;
  }
}
