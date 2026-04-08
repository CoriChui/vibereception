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

/** Service catalog item as returned by an external provider (Square only). */
export type ExternalService = {
  externalId: string;
  name: string;
  durationMinutes: number;
  priceCents?: number;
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
  /** Conversation that produced the booking, if any */
  conversationId?: string;
  notes?: string;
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
};

/** Identifies a specific booking by either internal id or external id. */
export type BookingRef =
  | { kind: 'internal'; id: string }
  | { kind: 'external'; provider: BookingProvider; externalId: string };

export type RescheduleParams = {
  newStartTime: Date;
  newDurationMinutes?: number;
};

/** Standardised webhook event shape used by all provider adapters. */
export type WebhookEvent =
  | { kind: 'booking_created'; externalId: string; payload: unknown }
  | { kind: 'booking_updated'; externalId: string; payload: unknown }
  | { kind: 'booking_cancelled'; externalId: string; payload: unknown };

export type ProviderTier = 'link' | 'api' | 'manual';
