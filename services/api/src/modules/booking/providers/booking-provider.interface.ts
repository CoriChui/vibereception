/*
 * BookingProvider interface — every concrete adapter implements this.
 *
 * The interface deliberately uses optional methods for capabilities that
 * not every provider supports (cancel, reschedule, webhooks). The
 * `capabilities` field is the source of truth for which optional methods
 * are present, and the BookingService refuses to call methods that
 * aren't supported (returning a `handoff` BookingResult instead).
 */

import type { BookingProvider as BookingProviderEnum } from '@prisma/client';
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
  WebhookEvent,
} from '../types.js';

export interface BookingProvider {
  /** Provider enum value matching the Prisma `BookingProvider` enum. */
  readonly id: BookingProviderEnum;

  /** Display name shown in the dashboard / onboarding picker. */
  readonly displayName: string;

  /** Tier classification for AI tool messaging. */
  readonly tier: ProviderTier;

  /** What this adapter can and can't do — drives AI tool registration. */
  readonly capabilities: BookingCapabilities;

  // ── Auth ──────────────────────────────────────────────────────────

  /**
   * Build the OAuth authorization URL for the salon to authorize this provider.
   * Built-in and Apple CalDAV may not need OAuth — they can throw or return ''
   * and the controller will route to a different flow.
   */
  getAuthUrl(salonId: string): string | Promise<string>;

  /**
   * Handle the OAuth callback (or alternative auth completion).
   * Persists a BookingConnection row. Returns the salonId so the
   * controller can call switchProvider for service reactivation.
   */
  handleCallback(code: string, state: string): Promise<string>;

  /** Disconnect / revoke the connection. */
  disconnect(salonId: string): Promise<void>;

  /** Refresh the stored token if it's near expiry. Optional — link tier may not need this. */
  refreshTokenIfNeeded?(salonId: string): Promise<void>;

  // ── Reads ─────────────────────────────────────────────────────────

  /** Free time slots in the requested range. */
  listAvailability(
    salonId: string,
    range: DateRange,
    serviceId?: string,
    options?: { includeSandbox?: boolean; staffMemberId?: string },
  ): Promise<Slot[]>;

  /** Bookings in the requested range, normalized across providers. */
  listBookings(salonId: string, range: DateRange): Promise<BookingRecord[]>;

  /** External services catalog (Square only — others rely on SalonService). */
  listServices?(salonId: string): Promise<ExternalService[]>;

  // ── Writes ────────────────────────────────────────────────────────

  /**
   * Create a booking OR return a self-serve link OR escalate to handoff.
   * The result type depends on the provider's tier.
   */
  createBookingOrLink(salonId: string, params: CreateBookingParams): Promise<BookingResult>;

  /** Cancel an existing booking. Optional — link tier providers can't cancel via API. */
  cancelBooking?(salonId: string, ref: BookingRef): Promise<void>;

  /** Reschedule an existing booking. Optional. */
  rescheduleBooking?(salonId: string, ref: BookingRef, params: RescheduleParams): Promise<void>;

  // ── Webhook intake ───────────────────────────────────────────────

  /**
   * Verify and parse a provider webhook payload into a normalized event list.
   * Optional — providers without webhooks (Apple CalDAV) just don't implement this.
   */
  handleWebhook?(payload: unknown, signature: string | null): Promise<WebhookEvent[]>;
}
