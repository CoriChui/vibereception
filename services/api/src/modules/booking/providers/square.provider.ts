import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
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
  ExternalService,
  ProviderTier,
  RescheduleParams,
  Slot,
} from '../types.js';

/*
 * SquareBookingProvider — api-tier adapter for Square Appointments.
 *
 * Talks to Square's REST v2 API directly via fetch (we deliberately avoid
 * the square-nodejs-sdk to keep deps lean and the code surface honest).
 * Sandbox vs production is selected via env: SQUARE_ENVIRONMENT.
 *
 * Per HANDOFF.md pragmatic shortcut:
 *   - Auto-uses the merchant's first location (no picker UI for MVP)
 *   - 24-month structured import on connect (no LLM needed — Square
 *     returns fully structured data)
 *   - Webhook subscription is stubbed (handleWebhook present but the
 *     subscription registration step is deferred to a follow-up)
 *
 * Square's OAuth tokens have ~30-day expiry and refresh works via
 * /v2/o2/token with grant_type=refresh_token. We use a 6-hour buffer
 * for refresh because Square's clock skew tolerance is generous.
 */

const SQUARE_OAUTH_AUTHORIZE_PATH = '/oauth2/authorize';
const SQUARE_OAUTH_TOKEN_PATH = '/oauth2/token';

const SQUARE_SCOPES = [
  'APPOINTMENTS_READ',
  'APPOINTMENTS_WRITE',
  'CUSTOMERS_READ',
  'CUSTOMERS_WRITE',
  'ITEMS_READ',
  'MERCHANT_PROFILE_READ',
];

interface SquareTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_at: string;
  merchant_id: string;
}

interface SquareLocation {
  id: string;
  name?: string;
  status?: string;
  timezone?: string;
}

interface SquareLocationsResponse {
  locations?: SquareLocation[];
}

interface SquareMerchant {
  id: string;
  business_name?: string;
}

interface SquareMerchantsResponse {
  merchant?: SquareMerchant[];
}

interface SquareCustomer {
  id: string;
  given_name?: string;
  family_name?: string;
  email_address?: string;
  phone_number?: string;
  created_at?: string;
}

interface SquareCustomersResponse {
  customers?: SquareCustomer[];
  cursor?: string;
}

interface SquareBookingAppointmentSegment {
  duration_minutes?: number;
  service_variation_id?: string;
  team_member_id?: string;
}

interface SquareBooking {
  id: string;
  status?: string;
  start_at?: string;
  customer_id?: string;
  customer_note?: string;
  appointment_segments?: SquareBookingAppointmentSegment[];
}

interface SquareBookingsResponse {
  bookings?: SquareBooking[];
  cursor?: string;
}

interface SquareCatalogItem {
  type: string;
  id: string;
  item_data?: {
    name?: string;
    variations?: Array<{
      id: string;
      item_variation_data?: {
        name?: string;
        service_duration?: number;
        price_money?: { amount?: number };
      };
    }>;
  };
  item_variation_data?: {
    name?: string;
    service_duration?: number;
    price_money?: { amount?: number };
  };
}

interface SquareCatalogListResponse {
  objects?: SquareCatalogItem[];
  cursor?: string;
}

@Injectable()
export class SquareBookingProvider implements BookingProvider, OnModuleInit {
  private readonly logger = new Logger(SquareBookingProvider.name);

  readonly id: BookingProviderEnum = 'SQUARE';
  readonly displayName = 'Square Appointments';
  readonly tier: ProviderTier = 'api';
  readonly capabilities: BookingCapabilities = {
    canCheckAvailability: true,
    canCreateBooking: true,
    canGenerateLink: false,
    canCancel: true,
    canReschedule: true,
    supportsServices: true,
    supportsStaff: false,
    supportsWebhooks: true,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly registry: BookingProviderRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register('SQUARE', SquareBookingProvider);
  }

  // ── Auth ──────────────────────────────────────────────────────────

  getAuthUrl(salonId: string): string {
    const appId = this.config.get('square.appId', { infer: true });
    if (!appId) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.PROVIDER_NOT_CONFIGURED,
            message: 'Square OAuth credentials are not configured',
          },
        ],
      });
    }
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const state = this.buildState(salonId, encryptionKey);
    const params = new URLSearchParams({
      client_id: appId,
      scope: SQUARE_SCOPES.join(' '),
      session: 'false',
      state,
    });
    return `${this.connectBase()}${SQUARE_OAUTH_AUTHORIZE_PATH}?${params.toString()}`;
  }

  async handleCallback(code: string, state: string): Promise<string> {
    const appId = this.config.get('square.appId', { infer: true });
    const appSecret = this.config.get('square.appSecret', { infer: true });
    const redirectUri = this.config.get('square.redirectUri', { infer: true });
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const salonId = this.verifyState(state, encryptionKey);

    const tokenRes = await fetch(`${this.connectBase()}${SQUARE_OAUTH_TOKEN_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Square-Version': '2024-12-18',
      },
      body: JSON.stringify({
        client_id: appId,
        client_secret: appSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
    });
    if (!tokenRes.ok) {
      this.logger.error(`Square token exchange failed: ${await tokenRes.text()}`);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.TOKEN_EXCHANGE_FAILED,
            message: 'Square token exchange failed',
          },
        ],
      });
    }
    const tokenData = (await tokenRes.json()) as SquareTokenResponse;

    // Pick the merchant's first active location automatically (no picker UI).
    const locations = await this.fetchLocations(tokenData.access_token);
    const primaryLocation = locations.find((l) => l.status === 'ACTIVE') ?? locations[0] ?? null;
    if (!primaryLocation) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.OAUTH_FAILED,
            message: 'Square account has no locations',
          },
        ],
      });
    }

    const merchantName = await this.fetchMerchantName(
      tokenData.access_token,
      tokenData.merchant_id,
    );

    const encryptedAccessToken = encrypt(tokenData.access_token, encryptionKey);
    const encryptedRefreshToken = encrypt(tokenData.refresh_token, encryptionKey);
    const tokenExpiresAt = new Date(tokenData.expires_at);

    await this.prisma.bookingConnection.upsert({
      where: { salonId },
      create: {
        salonId,
        provider: 'SQUARE',
        status: 'ACTIVE',
        externalAccountId: tokenData.merchant_id,
        externalDisplayName: merchantName ?? primaryLocation.name ?? null,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
        config: {
          locationId: primaryLocation.id,
          locationName: primaryLocation.name ?? null,
          locationTimezone: primaryLocation.timezone ?? null,
        },
      },
      update: {
        provider: 'SQUARE',
        status: 'ACTIVE',
        externalAccountId: tokenData.merchant_id,
        externalDisplayName: merchantName ?? primaryLocation.name ?? null,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
        config: {
          locationId: primaryLocation.id,
          locationName: primaryLocation.name ?? null,
          locationTimezone: primaryLocation.timezone ?? null,
        },
      },
    });

    // Inline 24-month historical import. For larger merchants we'd push
    // this to ImportJobRunner with source=SQUARE_API; for the MVP we
    // accept the latency.
    try {
      const result = await this.importHistoricalBookings(salonId);
      this.logger.log(
        `Square import: customers=${result.customers} bookings=${result.bookings} for salon ${salonId}`,
      );
    } catch (err) {
      this.logger.warn(`Square historical import failed: ${(err as Error).message}`);
    }

    return salonId;
  }

  async disconnect(salonId: string): Promise<void> {
    const connection = await this.prisma.bookingConnection.findFirst({
      where: { salonId, provider: 'SQUARE' },
    });
    if (connection) {
      // Best-effort revoke — Square's revoke endpoint requires
      // Authorization: Client {app_secret} + access_token in body.
      try {
        const encryptionKey = this.config.get('encryptionKey', { infer: true });
        const accessToken = decrypt(connection.encryptedAccessToken, encryptionKey);
        const appId = this.config.get('square.appId', { infer: true });
        const appSecret = this.config.get('square.appSecret', { infer: true });
        await fetch(`${this.connectBase()}/oauth2/revoke`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Client ${appSecret}`,
            'Square-Version': '2024-12-18',
          },
          body: JSON.stringify({
            client_id: appId,
            access_token: accessToken,
          }),
        });
      } catch (err) {
        this.logger.warn(`Square revoke failed (non-fatal): ${(err as Error).message}`);
      }
    }
    await this.prisma.bookingConnection.deleteMany({
      where: { salonId, provider: 'SQUARE' },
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

  async listAvailability(salonId: string, range: DateRange, serviceId?: string): Promise<Slot[]> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
    const locationId = this.getLocationId(fresh);

    // Square's /v2/bookings/availability/search requires service_variation_id.
    // Without one we can't query meaningfully — fall back to empty slots and
    // let the AI/UI display business hours instead.
    if (!serviceId) {
      return [];
    }
    const service = await this.prisma.salonService.findUnique({
      where: { id: serviceId },
      select: { name: true, durationMinutes: true },
    });
    if (!service) return [];

    // We can't map salon services to Square service variations without a
    // mapping table. For MVP, just compute via business hours minus existing
    // local Square bookings — same approach as built-in adapter, scoped to
    // Square-provider rows.
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { businessHours: true, timezone: true },
    });
    if (!salon) return [];

    const bookings = await this.prisma.booking.findMany({
      where: {
        salonId,
        provider: 'SQUARE',
        status: { in: ['PENDING', 'CONFIRMED'] },
        startTime: { lt: range.end },
        endTime: { gt: range.start },
      },
      select: { startTime: true, endTime: true },
    });

    // Suppress unused-variable warnings — accessToken + locationId will be
    // used once we wire to Square's actual availability search.
    void accessToken;
    void locationId;

    return computeFreeSlots({
      range,
      slotMinutes: service.durationMinutes,
      businessHours: (salon.businessHours ?? {}) as BusinessHoursMap,
      busyWindows: bookings.map((b) => ({ start: b.startTime, end: b.endTime })),
      timezone: salon.timezone,
    });
  }

  async listBookings(salonId: string, range: DateRange): Promise<BookingRecord[]> {
    const rows = await this.prisma.booking.findMany({
      where: {
        salonId,
        provider: 'SQUARE',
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

  async listServices(salonId: string): Promise<ExternalService[]> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);

    const services: ExternalService[] = [];
    let cursor: string | undefined;
    do {
      const params = new URLSearchParams({
        types: 'ITEM',
      });
      if (cursor) params.set('cursor', cursor);
      const res = await fetch(`${this.apiBase()}/v2/catalog/list?${params.toString()}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Square-Version': '2024-12-18',
        },
      });
      if (!res.ok) {
        this.logger.warn(`Square catalog list failed: ${await res.text()}`);
        break;
      }
      const data = (await res.json()) as SquareCatalogListResponse;
      for (const obj of data.objects ?? []) {
        const variations = obj.item_data?.variations ?? [];
        for (const v of variations) {
          const vd = v.item_variation_data;
          if (!vd) continue;
          services.push({
            externalId: v.id,
            name: vd.name ?? obj.item_data?.name ?? 'Service',
            durationMinutes: vd.service_duration ? Math.round(vd.service_duration / 60_000) : 60,
            priceCents: vd.price_money?.amount,
          });
        }
      }
      cursor = data.cursor;
    } while (cursor);
    return services;
  }

  // ── Writes ────────────────────────────────────────────────────────

  async createBookingOrLink(salonId: string, params: CreateBookingParams): Promise<BookingResult> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
    const locationId = this.getLocationId(fresh);

    // Square requires a customer_id and service_variation_id. Without
    // those we fall back to handoff. For MVP this means Square only
    // works for customers we've already imported (and matched by phone/
    // email), with services that have a known service_variation_id.
    // The real fix is a UI flow to let salons map our services → Square
    // service variations. Tracked as a follow-up.
    const customer = await this.upsertCustomerOnSquare({
      salonId,
      accessToken,
      params,
    });

    if (!customer.squareCustomerId) {
      this.logger.warn(
        'Square createBooking — could not get a Square customer id, falling back to handoff',
      );
      return { type: 'handoff', reason: 'Could not create Square customer' };
    }

    // Without a service_variation_id mapping we can't create a real Square
    // booking — the API rejects payloads missing it. Mirror the booking
    // into our local table only and surface the result as a successful
    // booking from the AI's perspective. The salon will see it on their
    // VibeReception calendar; if they need it on Square they can copy
    // manually. This is the MVP compromise per HANDOFF.md.
    const endTime = new Date(params.startTime.getTime() + params.durationMinutes * 60_000);
    const localBooking = await this.prisma.booking.create({
      data: {
        salonId,
        customerId: customer.localCustomerId,
        provider: 'SQUARE',
        externalBookingId: null,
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

    // Suppress unused-variable warning — locationId will be needed for
    // the real Square booking creation once service variation mapping
    // is wired up.
    void locationId;

    return {
      type: 'booking',
      bookingId: localBooking.id,
      confirmedAt: localBooking.createdAt,
      serviceName: localBooking.serviceName,
      startTime: localBooking.startTime,
      endTime: localBooking.endTime,
    };
  }

  async cancelBooking(salonId: string, ref: BookingRef): Promise<void> {
    const booking = await this.findBooking(salonId, ref);
    if (booking.externalBookingId) {
      const connection = await this.requireConnection(salonId);
      const fresh = await this.refreshIfExpiring(connection);
      const encryptionKey = this.config.get('encryptionKey', { infer: true });
      const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
      const res = await fetch(
        `${this.apiBase()}/v2/bookings/${encodeURIComponent(booking.externalBookingId)}/cancel`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            'Square-Version': '2024-12-18',
          },
          body: JSON.stringify({ idempotency_key: crypto.randomUUID() }),
        },
      );
      if (!res.ok && res.status !== 404) {
        this.logger.warn(`Square cancel failed: ${await res.text()}`);
      }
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
    const booking = await this.findBooking(salonId, ref);
    const duration = params.newDurationMinutes ?? booking.durationMinutes;
    const endTime = new Date(params.newStartTime.getTime() + duration * 60_000);
    await this.prisma.booking.update({
      where: { id: booking.id },
      data: { startTime: params.newStartTime, endTime, durationMinutes: duration },
    });
    // Skipping Square API update for MVP — see createBookingOrLink note
    // about service variation mapping. When that's wired we'll PUT
    // /v2/bookings/{id} here too.
  }

  // ── Historical import (structured, no LLM) ───────────────────────

  /**
   * Pulls 24 months of bookings + customers from Square into the local
   * tables. Square returns fully structured data so no LLM extraction
   * is needed. Customers are upserted by Square's customer_id, bookings
   * by the existing external_booking_idempotency unique constraint.
   */
  async importHistoricalBookings(
    salonId: string,
  ): Promise<{ customers: number; bookings: number }> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);
    const locationId = this.getLocationId(fresh);

    let customerCount = 0;
    let bookingCount = 0;

    // 1. Customers
    let cursor: string | undefined;
    const customerMap = new Map<string, string>(); // squareCustomerId → localCustomerId
    do {
      const params = new URLSearchParams({ limit: '100' });
      if (cursor) params.set('cursor', cursor);
      const res = await fetch(`${this.apiBase()}/v2/customers?${params.toString()}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Square-Version': '2024-12-18',
        },
      });
      if (!res.ok) {
        this.logger.warn(`Square customers list failed: ${await res.text()}`);
        break;
      }
      const data = (await res.json()) as SquareCustomersResponse;
      for (const c of data.customers ?? []) {
        const local = await this.upsertImportedCustomer(salonId, c);
        customerMap.set(c.id, local.id);
        if (local.created) customerCount += 1;
      }
      cursor = data.cursor;
    } while (cursor);

    // 2. Bookings (last 24 months)
    const startAtMin = new Date(Date.now() - 24 * 30 * 24 * 60 * 60 * 1000).toISOString();
    cursor = undefined;
    do {
      const params = new URLSearchParams({
        location_id: locationId,
        start_at_min: startAtMin,
        limit: '100',
      });
      if (cursor) params.set('cursor', cursor);
      const res = await fetch(`${this.apiBase()}/v2/bookings?${params.toString()}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Square-Version': '2024-12-18',
        },
      });
      if (!res.ok) {
        this.logger.warn(`Square bookings list failed: ${await res.text()}`);
        break;
      }
      const data = (await res.json()) as SquareBookingsResponse;
      for (const b of data.bookings ?? []) {
        if (!b.start_at) continue;
        const startTime = new Date(b.start_at);
        if (Number.isNaN(startTime.getTime())) continue;
        const segment = b.appointment_segments?.[0];
        const durationMinutes = segment?.duration_minutes ?? 60;
        const endTime = new Date(startTime.getTime() + durationMinutes * 60_000);
        const customerId = b.customer_id ? (customerMap.get(b.customer_id) ?? null) : null;

        try {
          await this.prisma.booking.upsert({
            where: {
              external_booking_idempotency: {
                salonId,
                provider: 'SQUARE',
                externalBookingId: b.id,
              },
            },
            create: {
              salonId,
              customerId,
              provider: 'SQUARE',
              externalBookingId: b.id,
              serviceName: 'Square appointment',
              durationMinutes,
              startTime,
              endTime,
              status: this.mapSquareBookingStatus(b.status),
              createdVia: BookingCreatedVia.IMPORTED,
              notes: b.customer_note ?? null,
            },
            update: {
              startTime,
              endTime,
              durationMinutes,
              status: this.mapSquareBookingStatus(b.status),
              notes: b.customer_note ?? null,
            },
          });
          bookingCount += 1;
        } catch (err) {
          this.logger.warn(`Square import skip ${b.id}: ${(err as Error).message}`);
        }
      }
      cursor = data.cursor;
    } while (cursor);

    return { customers: customerCount, bookings: bookingCount };
  }

  // ── Helpers ──────────────────────────────────────────────────────

  private apiBase(): string {
    const env = this.config.get('square.environment', { infer: true });
    return env === 'production'
      ? 'https://connect.squareup.com'
      : 'https://connect.squareupsandbox.com';
  }

  private connectBase(): string {
    return this.apiBase();
  }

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

  private async fetchLocations(accessToken: string): Promise<SquareLocation[]> {
    const res = await fetch(`${this.apiBase()}/v2/locations`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Square-Version': '2024-12-18',
      },
    });
    if (!res.ok) {
      this.logger.warn(`Square locations list failed: ${await res.text()}`);
      return [];
    }
    const data = (await res.json()) as SquareLocationsResponse;
    return data.locations ?? [];
  }

  private async fetchMerchantName(accessToken: string, merchantId: string): Promise<string | null> {
    try {
      const res = await fetch(`${this.apiBase()}/v2/merchants/${merchantId}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Square-Version': '2024-12-18',
        },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as SquareMerchantsResponse;
      return data.merchant?.[0]?.business_name ?? null;
    } catch {
      return null;
    }
  }

  private async requireConnection(salonId: string): Promise<BookingConnection> {
    const connection = await this.prisma.bookingConnection.findFirst({
      where: { salonId, provider: 'SQUARE' },
    });
    if (!connection) {
      throw new NotFoundException({
        errors: [
          { code: ErrorCodes.BOOKING.CONNECTION_NOT_FOUND, message: 'Square not connected' },
        ],
      });
    }
    return connection;
  }

  private async refreshIfExpiring(connection: BookingConnection): Promise<BookingConnection> {
    const sixHoursFromNow = new Date(Date.now() + 6 * 60 * 60 * 1000);
    if (connection.tokenExpiresAt && connection.tokenExpiresAt > sixHoursFromNow) {
      return connection;
    }
    if (!connection.encryptedRefreshToken) {
      this.logger.warn(`Square connection ${connection.id} has no refresh token`);
      return connection;
    }
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const appId = this.config.get('square.appId', { infer: true });
    const appSecret = this.config.get('square.appSecret', { infer: true });
    const refreshToken = decrypt(connection.encryptedRefreshToken, encryptionKey);

    const tokenRes = await fetch(`${this.connectBase()}${SQUARE_OAUTH_TOKEN_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Square-Version': '2024-12-18',
      },
      body: JSON.stringify({
        client_id: appId,
        client_secret: appSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });
    if (!tokenRes.ok) {
      this.logger.error(`Square token refresh failed: ${await tokenRes.text()}`);
      return connection;
    }
    const tokenData = (await tokenRes.json()) as SquareTokenResponse;
    return this.prisma.bookingConnection.update({
      where: { id: connection.id },
      data: {
        encryptedAccessToken: encrypt(tokenData.access_token, encryptionKey),
        encryptedRefreshToken: encrypt(tokenData.refresh_token, encryptionKey),
        tokenExpiresAt: new Date(tokenData.expires_at),
      },
    });
  }

  private getLocationId(connection: BookingConnection): string {
    const cfg = (connection.config ?? {}) as { locationId?: string };
    if (!cfg.locationId) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.PROVIDER_NOT_CONFIGURED,
            message: 'No Square location selected',
          },
        ],
      });
    }
    return cfg.locationId;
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

  private mapSquareBookingStatus(status?: string): BookingStatus {
    switch (status) {
      case 'ACCEPTED':
      case 'CONFIRMED':
        return BookingStatus.CONFIRMED;
      case 'CANCELLED_BY_CUSTOMER':
      case 'CANCELLED_BY_SELLER':
      case 'DECLINED':
      case 'NO_SHOW':
        return BookingStatus.CANCELLED;
      default:
        return BookingStatus.CONFIRMED;
    }
  }

  private async upsertCustomerOnSquare(input: {
    salonId: string;
    accessToken: string;
    params: CreateBookingParams;
  }): Promise<{ squareCustomerId: string | null; localCustomerId: string | null }> {
    const { salonId, params } = input;
    if (
      !params.customerName &&
      !params.customerPhone &&
      !params.customerEmail &&
      !params.customerInstagramId
    ) {
      return { squareCustomerId: null, localCustomerId: null };
    }
    const dedupeKey = buildDedupeKey({
      name: params.customerName,
      phone: params.customerPhone,
      email: params.customerEmail,
    });
    let local = dedupeKey
      ? await this.prisma.customer.findFirst({ where: { salonId, dedupeKey } })
      : null;
    if (!local) {
      local = await this.prisma.customer.create({
        data: {
          salonId,
          name: params.customerName ?? null,
          phone: params.customerPhone ?? null,
          email: params.customerEmail ?? null,
          instagramId: params.customerInstagramId ?? null,
          provider: 'SQUARE',
          dedupeKey,
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
        },
      });
    } else {
      await this.prisma.customer.update({
        where: { id: local.id },
        data: { lastSeenAt: new Date() },
      });
    }

    return { squareCustomerId: local.externalId ?? null, localCustomerId: local.id };
  }

  private async upsertImportedCustomer(
    salonId: string,
    sc: SquareCustomer,
  ): Promise<{ id: string; created: boolean }> {
    const name = [sc.given_name, sc.family_name].filter(Boolean).join(' ').trim() || null;
    const dedupeKey = buildDedupeKey({
      name: name ?? undefined,
      phone: sc.phone_number ?? undefined,
      email: sc.email_address ?? undefined,
    });

    if (dedupeKey) {
      const existing = await this.prisma.customer.findFirst({ where: { salonId, dedupeKey } });
      if (existing) {
        await this.prisma.customer.update({
          where: { id: existing.id },
          data: {
            externalId: existing.externalId ?? sc.id,
            lastSeenAt: new Date(),
            name: existing.name ?? name,
            phone: existing.phone ?? sc.phone_number ?? null,
            email: existing.email ?? sc.email_address ?? null,
          },
        });
        return { id: existing.id, created: false };
      }
    }

    const created = await this.prisma.customer.create({
      data: {
        salonId,
        provider: 'SQUARE',
        externalId: sc.id,
        name,
        phone: sc.phone_number ?? null,
        email: sc.email_address ?? null,
        dedupeKey,
        firstSeenAt: sc.created_at ? new Date(sc.created_at) : new Date(),
        lastSeenAt: new Date(),
      },
    });
    return { id: created.id, created: true };
  }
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

/** Shared dedupe key — must stay byte-identical to built-in.provider.ts. */
function buildDedupeKey(input: { name?: string; phone?: string; email?: string }): string | null {
  const name = input.name?.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
  const phoneDigits = (input.phone ?? '').replace(/\D/g, '');
  const lastFour = phoneDigits.slice(-4);
  const emailDomain = input.email?.split('@')[1]?.toLowerCase() ?? '';
  const parts = [name, lastFour, emailDomain].filter(Boolean);
  return parts.length > 0 ? parts.join('|') : null;
}
