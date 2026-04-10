import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import type {
  BookingConnection,
  BookingProvider as BookingProviderEnum,
  Prisma,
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
  Slot,
} from '../types.js';
import { buildDedupeKey } from '../utils/dedupe.js';

/*
 * CalendlyBookingProvider — api-tier adapter with link fallback.
 *
 * Primary path: direct booking via Calendly's Scheduling API
 * (POST /event_type/{uuid}/invitees). Requires a paid Calendly plan and
 * invitee name + email. The AI confirms the booking instantly.
 *
 * Fallback path: when direct booking fails (free plan → 403, missing
 * customer info, or any non-retryable error), we generate a single-use
 * scheduling link via /scheduling_links and hand it off to the customer
 * in the DM. The customer clicks through and books on Calendly's own UI.
 *
 * Webhook sync: when a direct booking succeeds, Calendly also fires an
 * invitee.created webhook. The webhook handler detects the existing
 * booking row (by externalBookingId) and upserts — effectively a no-op.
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

interface CalendlyDirectBookingResponse {
  // The response may come as { resource: { ... } } or { event: { ... } }
  // depending on the API version. Handle both.
  resource?: {
    uri: string;
    email: string;
    name: string;
    scheduled_event?: {
      uri: string;
      start_time: string;
      end_time: string;
      name: string;
      status: string;
    };
    event?: string; // URI to the event
    reschedule_url?: string;
    cancel_url?: string;
  };
  event?: {
    uri: string;
    start_time: string;
    end_time: string;
    name: string;
    status: string;
  };
}

interface CalendlyWebhookSubscriptionResponse {
  resource: {
    uri: string;
    callback_url: string;
    events: string[];
    scope: 'user' | 'organization';
  };
}

/**
 * Calendly invitee.created / invitee.canceled webhook payload shape.
 * We only pick the fields we need; Calendly's payload is much richer.
 * `event` is typed as `string` rather than a literal union so narrowing
 * at the call site doesn't collapse unrelated fields to `never`.
 */
interface CalendlyInviteeWebhookPayload {
  event: string;
  created_at: string;
  payload: {
    uri: string; // invitee URI — .../scheduled_events/{event_uuid}/invitees/{invitee_uuid}
    name?: string | null;
    email?: string | null;
    status?: string;
    cancel_url?: string;
    reschedule_url?: string;
    cancellation?: { reason?: string; canceled_by?: string } | null;
    scheduled_event: {
      uri: string; // .../scheduled_events/{event_uuid}
      name: string; // event type name — used as serviceName
      start_time: string;
      end_time: string;
      status: string;
      event_memberships?: Array<{
        user: string; // user URI — .../users/{user_uuid}
        user_email?: string;
        user_name?: string;
      }>;
    };
  };
}

/** Parsed Calendly-Webhook-Signature header. */
interface ParsedCalendlySignature {
  timestamp: number;
  signature: string;
}

/** Max age of a Calendly webhook signature before we reject as replay. */
const CALENDLY_SIGNATURE_MAX_AGE_MS = 3 * 60 * 1000;

@Injectable()
export class CalendlyBookingProvider implements BookingProvider, OnModuleInit {
  private readonly logger = new Logger(CalendlyBookingProvider.name);

  readonly id: BookingProviderEnum = 'CALENDLY';
  readonly displayName = 'Calendly';
  readonly tier: ProviderTier = 'api';
  readonly capabilities: BookingCapabilities = {
    canCheckAvailability: true,
    canCreateBooking: true, // Direct booking via POST /event_type/{uuid}/invitees (paid plan)
    canGenerateLink: true, // Link fallback for free plans or missing customer info
    canCancel: true,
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

  async handleCallback(code: string, state: string): Promise<string> {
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
    // Register the webhook subscription AFTER the connection row exists so
    // we have a persisted place to store the subscription URI. Non-fatal —
    // if this fails the OAuth connect itself still succeeds; the salon
    // just won't receive real-time booking updates until they re-connect.
    await this.registerWebhookSubscription(salonId, tokenData.access_token, {
      userUri: calendlyUserUri,
      orgUri,
      orgId: calendlyOrgId,
    }).catch((err) => {
      this.logger.warn(
        `Calendly webhook registration failed for salon ${salonId}: ${(err as Error).message} — continuing without webhook sync`,
      );
    });

    // Import the last 90 days of bookings so the calendar isn't empty.
    // Fire-and-forget like webhook registration — OAuth connect still
    // succeeds even if import fails.
    this.importHistoricalBookings(salonId).catch((err) => {
      this.logger.warn(
        `Calendly historical import failed for salon ${salonId}: ${(err as Error).message}`,
      );
    });

    return salonId;
  }

  async disconnect(salonId: string): Promise<void> {
    // Best-effort: tear down the webhook subscription on Calendly's side
    // before wiping the connection row. If this fails (network, token
    // expired, already deleted) we still want the local disconnect to
    // succeed — a stale subscription on Calendly's side is harmless: once
    // our token is revoked Calendly stops firing events, and even if it
    // kept firing our receiver would 404 it gracefully.
    const existing = await this.prisma.bookingConnection.findFirst({
      where: { salonId, provider: 'CALENDLY' },
    });
    if (existing) {
      const subscriptionUri = (
        existing.config as { calendlyWebhookSubscriptionUri?: string } | null
      )?.calendlyWebhookSubscriptionUri;
      if (subscriptionUri) {
        const encryptionKey = this.config.get('encryptionKey', { infer: true });
        try {
          const accessToken = decrypt(existing.encryptedAccessToken, encryptionKey);
          await fetch(subscriptionUri, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${accessToken}` },
          });
        } catch (err) {
          this.logger.warn(
            `Calendly webhook teardown failed for ${subscriptionUri}: ${(err as Error).message}`,
          );
        }
      }
    }

    await this.prisma.bookingConnection.deleteMany({
      where: { salonId, provider: 'CALENDLY' },
    });
    await this.prisma.salon.update({
      where: { id: salonId },
      data: { activeBookingProvider: 'BUILT_IN' },
    });
  }

  async cancelBooking(salonId: string, ref: BookingRef): Promise<void> {
    // Look up the booking to get the external Calendly event UUID
    if (ref.kind !== 'internal') {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.BOOKING.NOT_FOUND, message: 'Booking not found' }],
      });
    }
    const booking = await this.prisma.booking.findFirst({
      where: { id: ref.id, salonId, deletedAt: null, provider: 'CALENDLY' },
      select: { id: true, externalBookingId: true, status: true },
    });
    if (!booking || !booking.externalBookingId) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.BOOKING.NOT_FOUND, message: 'Calendly booking not found' }],
      });
    }

    // Cancel on Calendly's side via their API
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);

    const eventUri = `https://api.calendly.com/scheduled_events/${booking.externalBookingId}`;
    const cancelRes = await fetch(`${eventUri}/cancellation`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Cancelled by salon via VibeReception' }),
    });

    if (!cancelRes.ok) {
      const body = await cancelRes.text();
      this.logger.error(`Calendly cancel failed (${cancelRes.status}): ${body}`);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.CANCEL_FAILED,
            message: 'Could not cancel on Calendly. It may have already been cancelled.',
          },
        ],
      });
    }

    // Update local DB
    await this.prisma.booking.update({
      where: { id: booking.id },
      data: { status: 'CANCELLED' },
    });

    this.logger.log(
      `Cancelled Calendly booking ${booking.id} (event ${booking.externalBookingId})`,
    );
  }

  /**
   * Mark a booking as no-show on Calendly's side via `POST /invitee_no_shows`.
   *
   * Calendly requires the invitee URI (not the event UUID). We fetch the
   * invitee list from `GET /scheduled_events/{uuid}/invitees` and use the
   * first (and typically only) invitee.
   */
  async markNoShow(salonId: string, bookingId: string): Promise<void> {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, salonId, deletedAt: null, provider: 'CALENDLY' },
      select: { id: true, externalBookingId: true, status: true },
    });
    if (!booking || !booking.externalBookingId) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.BOOKING.NOT_FOUND, message: 'Calendly booking not found' }],
      });
    }

    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);

    // Fetch the invitee list for this event to get the invitee URI
    const inviteesRes = await fetch(
      `https://api.calendly.com/scheduled_events/${booking.externalBookingId}/invitees`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!inviteesRes.ok) {
      const body = await inviteesRes.text();
      this.logger.error(`Calendly invitees fetch failed (${inviteesRes.status}): ${body}`);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.CANCEL_FAILED,
            message: 'Could not fetch invitee details from Calendly',
          },
        ],
      });
    }
    const inviteesData = (await inviteesRes.json()) as {
      collection: Array<{ uri: string; status: string }>;
    };
    const activeInvitee = inviteesData.collection.find((i) => i.status === 'active');
    if (!activeInvitee) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.CANCEL_FAILED,
            message: 'No active invitee found for this Calendly event',
          },
        ],
      });
    }

    // Mark as no-show on Calendly
    const noShowRes = await fetch('https://api.calendly.com/invitee_no_shows', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ invitee: activeInvitee.uri }),
    });
    if (!noShowRes.ok) {
      const body = await noShowRes.text();
      this.logger.error(`Calendly no-show mark failed (${noShowRes.status}): ${body}`);
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.CANCEL_FAILED,
            message: 'Could not mark no-show on Calendly',
          },
        ],
      });
    }

    // Update local DB
    await this.prisma.booking.update({
      where: { id: booking.id },
      data: { status: 'NO_SHOW' },
    });

    this.logger.log(`Marked Calendly booking ${booking.id} as no-show`);
  }

  async refreshTokenIfNeeded(salonId: string): Promise<void> {
    const connection = await this.requireConnection(salonId);
    await this.refreshIfExpiring(connection);
  }

  // ── Reads ─────────────────────────────────────────────────────────

  /**
   * Real-time availability via Calendly's `GET /event_type_available_times`.
   *
   * Returns concrete start/end slots from the Calendly API. The endpoint
   * only supports 7-day windows, so ranges > 7 days are chunked into
   * multiple requests.
   *
   * If `serviceId` is provided, we look up the SalonService row to get
   * the Calendly event type URI. Otherwise we fall back to the first
   * active Calendly service for the salon.
   */
  async listAvailability(salonId: string, range: DateRange, serviceId?: string): Promise<Slot[]> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);

    // Resolve the event type URI (needed for the available_times endpoint)
    let eventTypeUri: string | null = null;
    let eventTypeDuration: number | null = null;

    if (serviceId) {
      const service = await this.prisma.salonService.findFirst({
        where: { id: serviceId, salonId, provider: 'CALENDLY' },
        select: { externalServiceId: true, durationMinutes: true },
      });
      if (service?.externalServiceId) {
        eventTypeUri = service.externalServiceId;
        eventTypeDuration = service.durationMinutes;
      }
    }

    if (!eventTypeUri) {
      // Fall back to the first active Calendly service for the salon
      const fallback = await this.prisma.salonService.findFirst({
        where: { salonId, provider: 'CALENDLY', isActive: true },
        select: { externalServiceId: true, durationMinutes: true },
        orderBy: { createdAt: 'asc' },
      });
      if (fallback?.externalServiceId) {
        eventTypeUri = fallback.externalServiceId;
        eventTypeDuration = fallback.durationMinutes;
      }
    }

    if (!eventTypeUri) {
      this.logger.warn(`No Calendly event type found for salon ${salonId} — returning empty slots`);
      return [];
    }

    // Default duration to 30 min if we couldn't resolve it
    const durationMs = (eventTypeDuration ?? 30) * 60_000;

    // Chunk the range into 7-day windows (Calendly max)
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    const slots: Slot[] = [];
    let windowStart = range.start.getTime();
    const rangeEnd = range.end.getTime();

    while (windowStart < rangeEnd) {
      const windowEnd = Math.min(windowStart + SEVEN_DAYS_MS, rangeEnd);
      const url = new URL('https://api.calendly.com/event_type_available_times');
      url.searchParams.set('event_type', eventTypeUri);
      url.searchParams.set('start_time', new Date(windowStart).toISOString());
      url.searchParams.set('end_time', new Date(windowEnd).toISOString());

      try {
        const res = await fetch(url.toString(), {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!res.ok) {
          this.logger.warn(
            `Calendly /event_type_available_times failed (${res.status}): ${await res.text()}`,
          );
          break;
        }
        const data = (await res.json()) as {
          collection: Array<{
            status: string;
            start_time: string;
            invitees_remaining: number;
          }>;
        };
        for (const item of data.collection) {
          if (item.status !== 'available') continue;
          const start = new Date(item.start_time);
          const end = new Date(start.getTime() + durationMs);
          slots.push({ start, end });
        }
      } catch (err) {
        this.logger.error(`Calendly available_times fetch error: ${(err as Error).message}`);
        break;
      }

      windowStart = windowEnd;
    }

    return slots;
  }

  /**
   * Return the salon's active Calendly event types as importable services
   * so the onboarding/settings "Import from Calendly" flow can render
   * them with editable prices. Calendly has no price field on event
   * types, so `priceCents` is left undefined — the import UI enforces a
   * required price input per row.
   *
   * Event type URI is returned as `externalId` and will be persisted on
   * SalonService.externalServiceId at import time, enabling drift-proof
   * ID-based routing in `createBookingOrLink`.
   */
  async listServices(salonId: string): Promise<ExternalService[]> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);

    const res = await fetch(
      `https://api.calendly.com/event_types?user=https://api.calendly.com/users/${fresh.externalAccountId}&active=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!res.ok) {
      this.logger.warn(`Calendly /event_types failed: ${await res.text()}`);
      return [];
    }
    const data = (await res.json()) as {
      collection: Array<{
        uri: string;
        name: string;
        duration: number; // minutes
        description_plain?: string | null;
      }>;
    };
    return data.collection.map((et) => ({
      externalId: et.uri,
      name: et.name,
      durationMinutes: et.duration,
      description: et.description_plain ?? undefined,
      // priceCents intentionally omitted — Calendly event types have no price
    }));
  }

  async listBookings(salonId: string, range: DateRange): Promise<BookingRecord[]> {
    // Read from the local Booking table for Calendly-provider records —
    // populated by the 90-day historical import at connect time and by
    // webhook sync on new Calendly events.
    const rows = await this.prisma.booking.findMany({
      where: {
        salonId,
        deletedAt: null,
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
      isSandbox: b.isSandbox,
      provider: b.provider,
      createdVia: b.createdVia,
      rescheduleUrl: b.rescheduleUrl,
      cancelUrl: b.cancelUrl,
    }));
  }

  // ── Writes (api-tier with link fallback) ─────────────────────────

  async createBookingOrLink(salonId: string, params: CreateBookingParams): Promise<BookingResult> {
    const connection = await this.requireConnection(salonId);
    const fresh = await this.refreshIfExpiring(connection);
    const encryptionKey = this.config.get('encryptionKey', { infer: true });
    const accessToken = decrypt(fresh.encryptedAccessToken, encryptionKey);

    // Routing strategy — two paths, in preference order:
    //
    // 1. ID-based routing (preferred): if the salon has a SalonService
    //    matching params.serviceName by name, and that row has a non-null
    //    externalServiceId (set at import time), use that event type URI
    //    directly. Drift-proof: even if the salon renames the service on
    //    either side, the URI link holds.
    //
    // 2. Name-match fallback (legacy): fetch all active event types from
    //    Calendly and match by case-insensitive name. Used for salons
    //    whose services predate the import flow, or services added
    //    manually after the import. Returns handoff on no-match — we
    //    deliberately do NOT fall back to `collection[0]` anymore
    //    because silently routing to the wrong event type is worse
    //    than an honest "we couldn't find a match" escalation.
    let eventTypeUri: string | null = null;

    const localService = await this.prisma.salonService.findFirst({
      where: {
        salonId,
        provider: 'CALENDLY',
        name: { equals: params.serviceName, mode: 'insensitive' },
      },
      select: { externalServiceId: true },
    });
    if (localService?.externalServiceId) {
      eventTypeUri = localService.externalServiceId;
    }

    if (!eventTypeUri) {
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
      if (eventTypes.collection.length === 0) {
        return {
          type: 'handoff',
          reason: 'No Calendly event types configured',
        };
      }
      const matching = eventTypes.collection.find(
        (et) => et.name.toLowerCase() === params.serviceName.toLowerCase(),
      );
      if (!matching) {
        return {
          type: 'handoff',
          reason: `No Calendly event type matches "${params.serviceName}" — the salon's service catalog is out of sync with their Calendly account. Ask the salon owner to re-import from the Services tab.`,
        };
      }
      eventTypeUri = matching.uri;
    }

    // ── Direct booking attempt ────────────────────────────────────────
    // Try the Scheduling API first. Requires paid plan + invitee name+email.
    // Sandbox gets fallback values; real bookings without email fall through
    // to the link flow.
    const inviteeName = params.customerName ?? (params.isSandbox ? 'Playground Tester' : undefined);
    const inviteeEmail =
      params.customerEmail ?? (params.isSandbox ? 'playground@vibereception.com' : undefined);

    if (inviteeName && inviteeEmail) {
      const directResult = await this.attemptDirectBooking(salonId, {
        eventTypeUri,
        accessToken,
        startTime: params.startTime,
        durationMinutes: params.durationMinutes,
        inviteeName,
        inviteeEmail,
        params,
      });
      if (directResult) return directResult;
      // directResult is null → fall through to link flow
    }

    // ── Link fallback ─────────────────────────────────────────────────
    return this.generateSchedulingLink(eventTypeUri, accessToken);
  }

  /**
   * Attempt a direct booking via Calendly's Scheduling API:
   * POST /event_type/{uuid}/invitees
   *
   * Returns a BookingResult on success, or null if the caller should
   * fall back to the scheduling link flow (403 = free plan, network
   * errors, or other non-retryable failures).
   */
  private async attemptDirectBooking(
    salonId: string,
    opts: {
      eventTypeUri: string;
      accessToken: string;
      startTime: Date;
      durationMinutes: number;
      inviteeName: string;
      inviteeEmail: string;
      params: CreateBookingParams;
    },
  ): Promise<BookingResult | null> {
    // Build request body per Calendly Scheduling API docs:
    // POST https://api.calendly.com/invitees
    // event_type takes the full URI, not just the UUID
    const body: Record<string, unknown> = {
      event_type: opts.eventTypeUri,
      start_time: opts.startTime.toISOString(),
      invitee: {
        name: opts.inviteeName,
        email: opts.inviteeEmail,
        timezone: 'America/New_York', // TODO: use salon timezone
      },
    };

    // Add salon address as physical location if available
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { address: true, timezone: true },
    });
    if (salon?.timezone) {
      (body.invitee as Record<string, unknown>).timezone = salon.timezone;
    }
    if (salon?.address) {
      body.location = { kind: 'physical', location: salon.address };
    }

    try {
      const res = await fetch('https://api.calendly.com/invitees', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (res.status === 403) {
        // Free plan — fall back to link flow
        this.logger.log(
          `Calendly direct booking returned 403 for salon ${salonId} — free plan, falling back to link`,
        );
        return null;
      }

      if (!res.ok) {
        const errBody = await res.text();
        this.logger.warn(
          `Calendly direct booking failed (${res.status}) for salon ${salonId}: ${errBody}`,
        );
        return null;
      }

      const rawData = (await res.json()) as Record<string, unknown>;

      // The Scheduling API returns { resource: { event: "uri", email, name, reschedule_url, cancel_url, ... } }
      // The event field is a URI string, not a nested object. We extract the event UUID from it.
      const resource = (rawData.resource ?? rawData) as Record<string, unknown>;
      const eventUriStr = (resource.event as string) ?? (resource.uri as string) ?? '';
      const externalBookingId = eventUriStr.split('/scheduled_events/').pop()?.split('/')[0] ?? '';

      if (!externalBookingId) {
        this.logger.warn(`Calendly direct booking: could not extract event ID from response for salon ${salonId}`);
        return null;
      }

      // We don't get start/end times in the response — use what we sent
      const startTime = opts.startTime;
      const endTime = new Date(startTime.getTime() + opts.durationMinutes * 60_000);
      const durationMinutes = opts.durationMinutes;
      const rescheduleUrl = (resource.reschedule_url as string) ?? null;
      const cancelUrl = (resource.cancel_url as string) ?? null;

      // Upsert the customer record
      const customer = await this.upsertCustomer(salonId, opts.params);

      // Create the local booking row. When the webhook arrives later, the
      // upsert on external_booking_idempotency will be a no-op update.
      const booking = await this.prisma.booking.upsert({
        where: {
          external_booking_idempotency: {
            salonId,
            provider: 'CALENDLY',
            externalBookingId,
          },
        },
        create: {
          salonId,
          provider: 'CALENDLY',
          externalBookingId,
          customerId: customer?.id ?? null,
          serviceName: opts.params.serviceName,
          durationMinutes,
          startTime,
          endTime,
          status: 'CONFIRMED',
          createdVia: 'AI_BOT',
          conversationId: opts.params.conversationId ?? null,
          isSandbox: opts.params.isSandbox ?? false,
          notes: opts.params.notes ?? null,
          rescheduleUrl,
          cancelUrl,
        },
        update: {
          serviceName: opts.params.serviceName,
          startTime,
          endTime,
          status: 'CONFIRMED',
          ...(customer ? { customerId: customer.id } : {}),
          ...(rescheduleUrl ? { rescheduleUrl } : {}),
          ...(cancelUrl ? { cancelUrl } : {}),
        },
      });

      this.logger.log(
        `Calendly direct booking succeeded for salon ${salonId}: event ${externalBookingId}`,
      );

      return {
        type: 'booking',
        bookingId: booking.id,
        externalBookingId,
        confirmedAt: new Date(),
        serviceName: opts.params.serviceName,
        startTime,
        endTime,
      };
    } catch (err) {
      this.logger.error(
        `Calendly direct booking error for salon ${salonId}: ${(err as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Generate a single-use Calendly scheduling link (fallback path).
   */
  private async generateSchedulingLink(
    eventTypeUri: string,
    accessToken: string,
  ): Promise<BookingResult> {
    const linkRes = await fetch('https://api.calendly.com/scheduling_links', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        max_event_count: 1,
        owner: eventTypeUri,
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
        provider: 'CALENDLY',
        dedupeKey,
        isSandbox: params.isSandbox ?? false,
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      },
    });
    return { id: created.id };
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
        errors: [{ code: ErrorCodes.BOOKING.INVALID_STATE, message: 'OAuth state has expired' }],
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
        const durationMinutes = Math.round((endTime.getTime() - startTime.getTime()) / 60_000);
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

  // ── Webhooks ─────────────────────────────────────────────────────

  /**
   * Register a user-scoped webhook subscription with Calendly so that
   * invitee.created and invitee.canceled events for this user fire back
   * to our public receiver at /api/booking/webhooks/calendly.
   *
   * The subscription URI is persisted into BookingConnection.config so
   * disconnect() can tear it down later. If Calendly returns a 409
   * (subscription already exists for this URL + events + user), we
   * silently succeed — idempotent re-connect shouldn't blow up.
   *
   * Signing key: we pass the global CALENDLY_WEBHOOK_SIGNING_KEY from
   * env so Calendly signs events with the same secret our receiver
   * verifies against. All tenants currently share one signing key.
   * Per-tenant keys are a future refinement.
   */
  private async registerWebhookSubscription(
    salonId: string,
    accessToken: string,
    params: { userUri: string; orgUri: string; orgId: string },
  ): Promise<void> {
    const signingKey = this.config.get('calendly.webhookSigningKey', { infer: true });
    if (!signingKey) {
      this.logger.warn(
        `CALENDLY_WEBHOOK_SIGNING_KEY not configured — skipping webhook registration for salon ${salonId}`,
      );
      return;
    }
    const frontendUrl = this.config.get('frontendUrl', { infer: true });
    // Same origin as the OAuth callback — in dev this is the ngrok static
    // domain; in prod it's the public API host. We intentionally reuse
    // FRONTEND_URL rather than introducing API_PUBLIC_URL because the
    // current deployment serves frontend + API from the same domain.
    const webhookUrl = `${frontendUrl}/api/booking/webhooks/calendly`;

    const res = await fetch('https://api.calendly.com/webhook_subscriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        url: webhookUrl,
        events: ['invitee.created', 'invitee.canceled'],
        organization: params.orgUri,
        user: params.userUri,
        scope: 'user',
        signing_key: signingKey,
      }),
    });

    if (res.status === 409) {
      // Subscription already exists — Calendly is idempotent on
      // (callback_url, events, user). Try to find the existing one and
      // store its URI. If we can't, log and move on; the existing
      // subscription will still deliver events to us.
      this.logger.log(
        `Calendly webhook subscription already exists for salon ${salonId} — looking up existing URI`,
      );
      const listRes = await fetch(
        `https://api.calendly.com/webhook_subscriptions?scope=user&user=${encodeURIComponent(
          params.userUri,
        )}&organization=${encodeURIComponent(params.orgUri)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (listRes.ok) {
        const listData = (await listRes.json()) as {
          collection: Array<{ uri: string; callback_url: string }>;
        };
        const match = listData.collection.find((s) => s.callback_url === webhookUrl);
        if (match) {
          await this.storeWebhookSubscriptionUri(salonId, match.uri);
          return;
        }
      }
      return;
    }

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Calendly /webhook_subscriptions returned ${res.status}: ${body}`);
    }

    const data = (await res.json()) as CalendlyWebhookSubscriptionResponse;
    await this.storeWebhookSubscriptionUri(salonId, data.resource.uri);
    this.logger.log(
      `Registered Calendly webhook subscription for salon ${salonId}: ${data.resource.uri}`,
    );
  }

  private async storeWebhookSubscriptionUri(salonId: string, uri: string): Promise<void> {
    const connection = await this.prisma.bookingConnection.findFirst({
      where: { salonId, provider: 'CALENDLY' },
    });
    if (!connection) return;
    const existingConfig = (connection.config as Record<string, unknown> | null) ?? {};
    await this.prisma.bookingConnection.update({
      where: { id: connection.id },
      data: {
        config: {
          ...existingConfig,
          calendlyWebhookSubscriptionUri: uri,
        },
      },
    });
  }

  /**
   * Verify a Calendly webhook signature. Returns true if the signature
   * matches and is within the max-age window; false otherwise.
   *
   * Format of the Calendly-Webhook-Signature header:
   *   t=<unix_seconds>,v1=<lowercase_hex_hmac_sha256>
   *
   * The signed payload is the literal string `${timestamp}.${rawBody}`
   * where `rawBody` is the raw request body bytes as received (before
   * any JSON parsing). We use timingSafeEqual to prevent timing side
   * channels on the comparison.
   */
  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | null): boolean {
    const signingKey = this.config.get('calendly.webhookSigningKey', { infer: true });
    if (!signingKey) {
      this.logger.warn('Calendly webhook signing key not configured — rejecting');
      return false;
    }
    if (!signatureHeader) return false;

    const parsed = this.parseSignatureHeader(signatureHeader);
    if (!parsed) return false;

    // Replay protection: reject signatures more than 3 minutes old.
    const ageMs = Date.now() - parsed.timestamp * 1000;
    if (ageMs > CALENDLY_SIGNATURE_MAX_AGE_MS || ageMs < -CALENDLY_SIGNATURE_MAX_AGE_MS) {
      this.logger.warn(`Calendly webhook signature timestamp out of tolerance (${ageMs}ms)`);
      return false;
    }

    const signedPayload = `${parsed.timestamp}.${rawBody.toString('utf8')}`;
    const expected = createHmac('sha256', signingKey).update(signedPayload).digest('hex');

    const expectedBuf = Buffer.from(expected, 'hex');
    const receivedBuf = Buffer.from(parsed.signature, 'hex');
    if (expectedBuf.length !== receivedBuf.length) return false;
    return timingSafeEqual(expectedBuf, receivedBuf);
  }

  private parseSignatureHeader(header: string): ParsedCalendlySignature | null {
    // Expected: "t=1678901234,v1=abc123..."
    const match = /^t=(\d+),v1=([a-f0-9]+)$/.exec(header.trim());
    if (!match) return null;
    return { timestamp: parseInt(match[1], 10), signature: match[2] };
  }

  /**
   * Process a verified Calendly invitee webhook payload. Looks up the
   * owning BookingConnection by Calendly user URI (extracted from the
   * first event membership), then upserts into the Booking table.
   *
   * Idempotent: uses the scheduled_event URI suffix as externalBookingId
   * to match the historical-import convention at importHistoricalBookings,
   * so webhook deliveries won't create duplicate rows for events we
   * already imported at connect time.
   */
  async handleInviteeWebhook(payload: CalendlyInviteeWebhookPayload): Promise<void> {
    const inviteePayload = payload.payload;
    const scheduledEvent = inviteePayload.scheduled_event;
    const externalBookingId = scheduledEvent.uri.split('/').pop() ?? scheduledEvent.uri;

    // ── Audit log: record receipt ────────────────────────────────────
    // Webhook logging should never cause the webhook itself to fail, so
    // every interaction with WebhookLog is wrapped in a non-throwing
    // try/catch. We capture the log row id so we can update status later.
    let webhookLogId: string | null = null;
    try {
      const log = await this.prisma.webhookLog.create({
        data: {
          provider: 'CALENDLY',
          event: payload.event,
          externalBookingId,
          salonId: null, // resolved below once we find the connection
          status: 'received',
          payload: payload as unknown as Prisma.InputJsonValue,
        },
      });
      webhookLogId = log.id;
    } catch (logErr) {
      this.logger.warn(`Failed to create webhook audit log: ${(logErr as Error).message}`);
    }

    // Correlate event → salon by matching the Calendly user URI in
    // event_memberships against our BookingConnection.externalAccountId.
    // We intentionally avoid storing the full user URI because the
    // suffix (user UUID) is already the externalAccountId by convention.
    const userUris = (scheduledEvent.event_memberships ?? []).map((m) => m.user);
    if (userUris.length === 0) {
      this.logger.warn('Calendly webhook payload has no event_memberships — dropping');
      return;
    }
    const userIds = userUris.map((uri) => uri.split('/').pop() ?? uri);
    const connection = await this.prisma.bookingConnection.findFirst({
      where: {
        provider: 'CALENDLY',
        externalAccountId: { in: userIds },
      },
    });
    if (!connection) {
      this.logger.warn(
        `Calendly webhook for unknown user(s) ${userIds.join(',')} — no matching BookingConnection`,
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
          `Failed to update webhook audit log salonId: ${(logErr as Error).message}`,
        );
      }
    }

    const startTime = new Date(scheduledEvent.start_time);
    const endTime = new Date(scheduledEvent.end_time);
    const durationMinutes = Math.round((endTime.getTime() - startTime.getTime()) / 60_000);

    try {
      if (payload.event === 'invitee.canceled') {
        // Mark any existing row as cancelled. If we don't have one yet
        // (e.g. webhook arrived before historical import), there's nothing
        // to update — log and move on.
        const existing = await this.prisma.booking.findUnique({
          where: {
            external_booking_idempotency: {
              salonId: connection.salonId,
              provider: 'CALENDLY',
              externalBookingId,
            },
          },
        });
        if (existing) {
          await this.prisma.booking.update({
            where: { id: existing.id },
            data: { status: 'CANCELLED' },
          });
          this.logger.log(
            `Calendly webhook: cancelled booking ${existing.id} (event ${externalBookingId})`,
          );
        } else {
          this.logger.log(
            `Calendly webhook: cancel for unknown event ${externalBookingId} — nothing to update`,
          );
        }
      } else {
        // invitee.created — upsert a CONFIRMED booking row. If we already
        // have it from the historical import the upsert is a no-op aside
        // from updating the times (which may have been rescheduled).
        // Customer linkage: find or create by email from the invitee payload.
        let customerId: string | null = null;
        if (inviteePayload.email) {
          const existing = await this.prisma.customer.findFirst({
            where: { salonId: connection.salonId, email: inviteePayload.email, deletedAt: null },
            select: { id: true },
          });
          if (existing) {
            customerId = existing.id;
          } else {
            const created = await this.prisma.customer.create({
              data: {
                salonId: connection.salonId,
                name: inviteePayload.name ?? null,
                email: inviteePayload.email,
                lastSeenAt: new Date(),
              },
            });
            customerId = created.id;
          }
        }

        // Check if this booking was likely originated from a Playground session
        // by looking for a sandbox booking at approximately the same time slot.
        // This catches the common case where the AI generated a Calendly link
        // during a sandbox conversation and the tester clicked through it.
        const possibleSandboxOrigin = await this.prisma.booking.findFirst({
          where: {
            salonId: connection.salonId,
            deletedAt: null,
            isSandbox: true,
            startTime: {
              gte: new Date(startTime.getTime() - 60_000),
              lte: new Date(startTime.getTime() + 60_000),
            },
            status: { in: ['PENDING', 'CONFIRMED'] },
          },
        });
        const isSandbox = !!possibleSandboxOrigin;

        await this.prisma.booking.upsert({
          where: {
            external_booking_idempotency: {
              salonId: connection.salonId,
              provider: 'CALENDLY',
              externalBookingId,
            },
          },
          create: {
            salonId: connection.salonId,
            provider: 'CALENDLY',
            externalBookingId,
            serviceName: scheduledEvent.name,
            durationMinutes,
            startTime,
            endTime,
            status: 'CONFIRMED',
            createdVia: 'PROVIDER_SYNC',
            customerId,
            isSandbox,
            notes: inviteePayload.name ? `Booked by ${inviteePayload.name}` : null,
            rescheduleUrl: inviteePayload.reschedule_url ?? null,
            cancelUrl: inviteePayload.cancel_url ?? null,
          },
          update: {
            serviceName: scheduledEvent.name,
            startTime,
            endTime,
            status: 'CONFIRMED',
            // Only update customerId if we now have one and didn't before.
            ...(customerId ? { customerId } : {}),
            // Refresh provider-managed URLs on every invitee.created (they
            // change when the invitee reschedules through Calendly).
            rescheduleUrl: inviteePayload.reschedule_url ?? undefined,
            cancelUrl: inviteePayload.cancel_url ?? undefined,
          },
        });
        this.logger.log(
          `Calendly webhook: upserted booking for event ${externalBookingId} at ${startTime.toISOString()}`,
        );
      }

      // ── Audit log: mark processed ───────────────────────────────────
      if (webhookLogId) {
        try {
          await this.prisma.webhookLog.update({
            where: { id: webhookLogId },
            data: { status: 'processed' },
          });
        } catch (logErr) {
          this.logger.warn(
            `Failed to update webhook audit log to processed: ${(logErr as Error).message}`,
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
            `Failed to update webhook audit log to failed: ${(logErr as Error).message}`,
          );
        }
      }
      this.logger.error(
        `Calendly webhook processing failed for ${externalBookingId}: ${(err as Error).message}`,
      );
      throw err;
    }
  }
}

/**
 * Re-exported so the booking controller can narrow the parsed payload
 * when dispatching to the handler. Kept inside the provider module to
 * avoid leaking Calendly-specific types into the generic booking layer.
 */
export type { CalendlyInviteeWebhookPayload };
