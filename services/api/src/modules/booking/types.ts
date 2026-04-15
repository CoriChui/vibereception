/*
 * Booking domain types — shared by every adapter and the AI tool layer.
 *
 * The contract is intentionally tier-aware: not every provider can do every
 * operation. Calendly hands off via a scheduling link; Square creates real
 * appointments; Apple CalDAV writes raw events; Built-in operates on our
 * own table. The BookingResult union expresses these three outcomes so the
 * conversation engine can react appropriately without knowing which
 * provider is active.
 */

import type { BookingProvider } from '@prisma/client';

export type DateRange = {
  start: Date;
  end: Date;
};

export type Slot = {
  start: Date;
  end: Date;
};

/** What an adapter declares it can do. Drives AI tool registration. */
export type BookingCapabilities = {
  canCheckAvailability: boolean;
  canCreateBooking: boolean;
  canGenerateLink: boolean;
  canCancel: boolean;
  canReschedule: boolean;
  supportsServices: boolean;
  supportsStaff: boolean;
  supportsWebhooks: boolean;
};

/**
 * Service catalog item as returned by an external provider. Returned
 * by provider adapters' `listServices(salonId)` method and shown to
 * the salon owner in the "Import from <provider>" flow so they can
 * bulk-create local SalonService rows with matching names + durations.
 *
 * Price handling varies:
 *   - Square exposes prices natively → `priceCents` is always populated.
 *   - Calendly has no price field on event types → `priceCents` is undefined,
 *     and the import UI requires the user to type a price per row.
 *
 * `externalId` is the provider-native identifier (Square CatalogObject ID,
 * Calendly event_type URI). It's persisted on SalonService.externalServiceId
 * so the booking adapter can route by ID instead of name-matching.
 */
export type ExternalService = {
  externalId: string;
  name: string;
  durationMinutes: number;
  priceCents?: number;
  description?: string;
};

export type CreateBookingParams = {
  /** SalonService.id (our internal catalog) */
  serviceId?: string;
  /** Snapshot fields used when serviceId is not in our table */
  serviceName: string;
  durationMinutes: number;
  startTime: Date;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  customerInstagramId?: string;
  /** Optional staff assignment — null/undefined for salon-wide bookings.
   *  BookingService validates same-salon + isActive before dispatch. */
  staffMemberId?: string | null;
  /** Snapshot set server-side from staff.name at assignment time;
   *  adapters can ignore this field. */
  staffMemberName?: string | null;
  /** Conversation that produced the booking, if any */
  conversationId?: string;
  notes?: string;
  /**
   * When true, any Booking/Customer rows created by the adapter get
   * `isSandbox: true` so they're excluded from real metrics + calendar.
   * Used by the Playground feature.
   */
  isSandbox?: boolean;
  /**
   * Lead dedup key — when both fields are present, BookingService
   * auto-advances the matching Lead row to BOOKED on successful booking
   * (or link). Omit for manual dashboard bookings that weren't produced
   * by a conversation.
   */
  externalUserId?: string;
  channel?: 'INSTAGRAM';
};

export type BookingLinkParams = {
  serviceId?: string;
  serviceName?: string;
  customerName?: string;
};

/**
 * The three shapes a booking attempt can return.
 *
 * - `booking` — direct write succeeded; we have a confirmed appointment row
 * - `link`   — provider returned a self-serve scheduling link to send to the customer
 * - `handoff`— provider can't book, escalate to a human (REQ-066)
 */
export type BookingResult =
  | {
      type: 'booking';
      bookingId: string;
      externalBookingId?: string;
      confirmedAt: Date;
      serviceName: string;
      startTime: Date;
      endTime: Date;
    }
  | {
      type: 'link';
      url: string;
      expiresAt?: Date;
    }
  | {
      type: 'handoff';
      reason: string;
    };

/** A single normalized booking record returned by listBookings. */
export type BookingRecord = {
  id: string;
  externalBookingId: string | null;
  serviceName: string;
  durationMinutes: number;
  startTime: Date;
  endTime: Date;
  status: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW';
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  notes: string | null;
  isSandbox: boolean;
  /** Provenance — which booking provider the row originated from (null for
   *  manually-created or Built-in bookings that aren't tied to a provider). */
  provider: BookingProvider | null;
  /** How the row landed in the Booking table (AI-driven, manual entry,
   *  synced from provider webhook, or bulk-imported at connect time). */
  createdVia: 'AI_BOT' | 'MANUAL' | 'PROVIDER_SYNC' | 'IMPORTED';
  /** Provider-managed self-serve reschedule URL (Calendly). */
  rescheduleUrl: string | null;
  /** Provider-managed self-serve cancel URL (Calendly). */
  cancelUrl: string | null;
  /** Assigned staff member, if any. staffMemberName is the snapshot
   *  from assignment time and survives hard-delete of the staff row. */
  staffMemberId: string | null;
  staffMemberName: string | null;
};

/** Identifies a specific booking by either internal id or external id. */
export type BookingRef =
  | { kind: 'internal'; id: string }
  | { kind: 'external'; provider: BookingProvider; externalId: string };

export type RescheduleParams = {
  newStartTime: Date;
  newDurationMinutes?: number;
  /** Change staff assignment during reschedule. Pass null to unassign. */
  staffMemberId?: string | null;
};

/** Standardised webhook event shape used by all provider adapters. */
export type WebhookEvent =
  | { kind: 'booking_created'; externalId: string; payload: unknown }
  | { kind: 'booking_updated'; externalId: string; payload: unknown }
  | { kind: 'booking_cancelled'; externalId: string; payload: unknown };

export type ProviderTier = 'link' | 'api' | 'manual';
