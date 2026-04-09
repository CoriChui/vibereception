import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { BookingProvider as BookingProviderEnum } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';
import { BookingProviderRegistry } from './providers/booking-provider.registry.js';
import type {
  BookingRecord,
  BookingRef,
  BookingResult,
  CreateBookingParams,
  DateRange,
  RescheduleParams,
  Slot,
} from './types.js';

/*
 * BookingService — orchestrates every booking operation across all providers.
 *
 * Responsibilities:
 * 1. Resolve the active provider for a salon
 * 2. Gate write operations on subscription status (REQ-030)
 * 3. Dispatch reads through the provider adapter
 * 4. Persist results into the local Booking table where applicable
 * 5. Surface tier-aware BookingResult to callers (the AI conversation engine)
 */

const ACTIVE_SUBSCRIPTION_STATUSES = ['trialing', 'active'];

/** Booking statuses that allow cancel / reschedule. Everything else is terminal. */
const MUTABLE_STATUSES = ['PENDING', 'CONFIRMED'];

@Injectable()
export class BookingService {
  private readonly logger = new Logger(BookingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: BookingProviderRegistry,
  ) {}

  // ── Active provider resolution ────────────────────────────────────

  async getActiveProvider(salonId: string): Promise<BookingProviderEnum> {
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { activeBookingProvider: true },
    });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    return salon.activeBookingProvider;
  }

  /** Resolve the adapter instance for a salon's active provider. */
  private async getAdapter(salonId: string) {
    const provider = await this.getActiveProvider(salonId);
    if (!this.registry.has(provider)) {
      throw new NotFoundException({
        errors: [
          {
            code: ErrorCodes.BOOKING.PROVIDER_NOT_CONFIGURED,
            message: `Booking provider ${provider} is not configured`,
          },
        ],
      });
    }
    return this.registry.resolve(provider);
  }

  // ── Subscription gating (REQ-030) ─────────────────────────────────

  /**
   * Throws if the salon owner does not have an active or trialing subscription.
   * Used to gate AI-driven booking creation. Built-in availability reads do
   * NOT call this — only writes do.
   */
  private async assertActiveSubscription(salonId: string): Promise<void> {
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { userId: true },
    });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const subscription = await this.prisma.subscription.findFirst({
      where: {
        userId: salon.userId,
        status: { in: ACTIVE_SUBSCRIPTION_STATUSES },
      },
    });
    if (!subscription) {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.BOOKING.SUBSCRIPTION_REQUIRED,
            message: 'AI booking creation requires an active subscription',
          },
        ],
      });
    }
    // Trial expired guard
    if (
      subscription.status === 'trialing' &&
      subscription.trialEnd !== null &&
      subscription.trialEnd < new Date()
    ) {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.BOOKING.SUBSCRIPTION_REQUIRED,
            message: 'Your trial has expired. Please upgrade to continue.',
          },
        ],
      });
    }
  }

  // ── Reads ─────────────────────────────────────────────────────────

  async listAvailability(
    salonId: string,
    range: DateRange,
    serviceId?: string,
    options?: { includeSandbox?: boolean },
  ): Promise<Slot[]> {
    const adapter = await this.getAdapter(salonId);
    if (!adapter.capabilities.canCheckAvailability) {
      return [];
    }
    return adapter.listAvailability(salonId, range, serviceId, options);
  }

  async listBookings(salonId: string, range: DateRange): Promise<BookingRecord[]> {
    const adapter = await this.getAdapter(salonId);
    return adapter.listBookings(salonId, range);
  }

  // ── Writes (subscription-gated) ───────────────────────────────────

  /**
   * Create a booking via the active provider, OR return a self-serve link
   * for link-tier providers, OR escalate to handoff for manual-tier ones.
   *
   * The result type tells the AI conversation engine what to say next.
   */
  async createBookingOrLink(salonId: string, params: CreateBookingParams): Promise<BookingResult> {
    // Sandbox bookings (from the Playground feature) bypass the subscription
    // gate. The Playground is for exercising the AI/tool pipeline regardless
    // of billing state — salon owners testing their AI during onboarding or
    // demos shouldn't be blocked by "requires active subscription" mid-flow.
    // Real (non-sandbox) bookings still enforce the gate per REQ-030.
    if (!params.isSandbox) {
      await this.assertActiveSubscription(salonId);
    }

    // Cross-provider conflict detection: check if any existing booking
    // (from any provider) overlaps the requested time slot.
    if (params.startTime) {
      const endTime = new Date(params.startTime.getTime() + params.durationMinutes * 60_000);
      const conflict = await this.prisma.booking.findFirst({
        where: {
          salonId,
          deletedAt: null,
          status: { in: ['PENDING', 'CONFIRMED'] },
          isSandbox: params.isSandbox ?? false,
          startTime: { lt: endTime },
          endTime: { gt: params.startTime },
        },
        select: { serviceName: true, startTime: true, provider: true },
      });
      if (conflict) {
        return {
          type: 'handoff' as const,
          reason: `Time slot conflicts with an existing ${conflict.serviceName} booking at ${conflict.startTime.toISOString()}. Please suggest a different time.`,
        };
      }
    }

    const adapter = await this.getAdapter(salonId);
    if (!adapter.capabilities.canCreateBooking && !adapter.capabilities.canGenerateLink) {
      return {
        type: 'handoff',
        reason: `${adapter.displayName} doesn't support booking creation`,
      };
    }
    return adapter.createBookingOrLink(salonId, params);
  }

  /**
   * Resolve the adapter for a specific booking — uses the booking's own
   * provider (not the salon's current active provider) so that cancel and
   * reschedule go through the correct system.
   */
  private async getAdapterForBooking(salonId: string, ref: BookingRef) {
    if (ref.kind === 'internal') {
      const booking = await this.prisma.booking.findFirst({
        where: { id: ref.id, deletedAt: null },
        select: { provider: true, salonId: true },
      });
      if (!booking || booking.salonId !== salonId) {
        throw new NotFoundException({
          errors: [{ code: ErrorCodes.BOOKING.NOT_FOUND, message: 'Booking not found' }],
        });
      }
      const provider = booking.provider ?? (await this.getActiveProvider(salonId));
      return this.registry.resolve(provider);
    }
    return this.registry.resolve(ref.provider);
  }

  async cancelBooking(salonId: string, ref: BookingRef): Promise<void> {
    await this.assertActiveSubscription(salonId);

    // Terminal-status guard: only PENDING / CONFIRMED bookings can be cancelled.
    if (ref.kind === 'internal') {
      await this.assertNotTerminal(ref.id, salonId, ErrorCodes.BOOKING.CANCEL_FAILED, 'cancel');
    }

    const adapter = await this.getAdapterForBooking(salonId, ref);
    if (!adapter.cancelBooking || !adapter.capabilities.canCancel) {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.BOOKING.UNSUPPORTED_CAPABILITY,
            message: `${adapter.displayName} doesn't support cancellation via API`,
          },
        ],
      });
    }
    await adapter.cancelBooking(salonId, ref);
  }

  async rescheduleBooking(
    salonId: string,
    ref: BookingRef,
    params: RescheduleParams,
  ): Promise<void> {
    await this.assertActiveSubscription(salonId);

    // Terminal-status guard: only PENDING / CONFIRMED bookings can be rescheduled.
    if (ref.kind === 'internal') {
      await this.assertNotTerminal(
        ref.id,
        salonId,
        ErrorCodes.BOOKING.RESCHEDULE_FAILED,
        'reschedule',
      );
    }

    const adapter = await this.getAdapterForBooking(salonId, ref);
    if (!adapter.rescheduleBooking || !adapter.capabilities.canReschedule) {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.BOOKING.UNSUPPORTED_CAPABILITY,
            message: `${adapter.displayName} doesn't support reschedule via API`,
          },
        ],
      });
    }
    await adapter.rescheduleBooking(salonId, ref, params);
  }

  // ── Terminal-status guard ──────────────────────────────────────────

  /**
   * Throws BadRequestException when an internal booking is in a terminal
   * status (CANCELLED, COMPLETED, NO_SHOW). Only PENDING and CONFIRMED
   * bookings are mutable.
   */
  private async assertNotTerminal(
    bookingId: string,
    salonId: string,
    errorCode: string,
    verb: string,
  ): Promise<void> {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, deletedAt: null },
      select: { status: true, salonId: true },
    });
    if (!booking || booking.salonId !== salonId) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.BOOKING.NOT_FOUND, message: 'Booking not found' }],
      });
    }
    if (!MUTABLE_STATUSES.includes(booking.status)) {
      throw new BadRequestException({
        errors: [
          {
            code: errorCode,
            message: `Cannot ${verb} a ${booking.status.toLowerCase()} booking`,
          },
        ],
      });
    }
  }

  // ── Refresh (re-import historical bookings) ───────────────────────

  /**
   * Re-run the historical import for the salon's active provider.
   *
   * Not every provider supports import — Built-in and Apple CalDAV have
   * no external source to pull from. For those, this method returns 0.
   *
   * Calendly, Google Calendar, and Square expose `importHistoricalBookings`
   * on their concrete classes. We duck-type the check here because the
   * BookingProvider interface intentionally keeps the method off the
   * contract (it's a one-shot connect-time concern, not a recurring
   * capability). The manual refresh endpoint reuses the same code path.
   */
  async refreshBookings(salonId: string): Promise<number> {
    const adapter = await this.getAdapter(salonId);

    // Duck-type: concrete providers expose importHistoricalBookings
    if (
      typeof (adapter as unknown as Record<string, unknown>).importHistoricalBookings !== 'function'
    ) {
      this.logger.log(
        `Provider ${adapter.id} does not support historical import — refresh is a no-op`,
      );
      return 0;
    }

    const importFn = (
      adapter as unknown as { importHistoricalBookings: (salonId: string) => Promise<unknown> }
    ).importHistoricalBookings.bind(adapter);

    const result = await importFn(salonId);

    // Square returns { customers, bookings }; Calendly/Google return a number
    if (typeof result === 'number') return result;
    if (typeof result === 'object' && result !== null && 'bookings' in result) {
      return (result as { bookings: number }).bookings;
    }
    return 0;
  }

  // ── Capabilities helper for AI tool registration ──────────────────

  async getCapabilities(salonId: string) {
    const adapter = await this.getAdapter(salonId);
    return {
      provider: adapter.id,
      tier: adapter.tier,
      ...adapter.capabilities,
    };
  }

  // ── Provider switching (used by Settings UI) ──────────────────────

  /**
   * Flip a salon's active booking provider.
   *
   * Switching rules:
   *
   * 1. **Target must be registered.** Adapters register themselves in
   *    OnModuleInit; an unregistered target is a server-side config bug,
   *    not a user error.
   * 2. **Switching TO built-in requires existing business hours.** The
   *    built-in scheduler computes free slots from salon.businessHours —
   *    without them, listAvailability always returns an empty array and
   *    the AI can never offer a time. Reject the switch with
   *    `BOOKING.MISSING_BUSINESS_HOURS` so the UI can prompt the user to
   *    set hours before confirming.
   * 3. **Existing connection row is cleaned up on provider change.** The
   *    `BookingConnection.salonId` column is `@unique`, so only one
   *    connection can exist per salon. When switching to a different
   *    provider we delete any stale rows so the new provider's OAuth
   *    callback (or the built-in "no-connection" state) doesn't collide
   *    with an orphan row.
   *
   * Note: this method doesn't run OAuth itself — callers that need to
   * connect a new external provider should redirect to `getAuthUrl`
   * first. This is only the "flip the active flag" operation, used
   * directly for built-in (which has no OAuth) and indirectly as a
   * consistency step in external provider callbacks (which call their
   * own upsert + set activeBookingProvider directly).
   */
  async switchProvider(salonId: string, provider: BookingProviderEnum) {
    if (!this.registry.has(provider)) {
      throw new NotFoundException({
        errors: [
          {
            code: ErrorCodes.BOOKING.PROVIDER_NOT_CONFIGURED,
            message: `Booking provider ${provider} is not configured`,
          },
        ],
      });
    }

    // Rule 2: built-in needs business hours
    if (provider === 'BUILT_IN') {
      const salon = await this.prisma.salon.findUnique({
        where: { id: salonId },
        select: { businessHours: true },
      });
      if (!salon) {
        throw new NotFoundException({
          errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
        });
      }
      if (!hasUsableBusinessHours(salon.businessHours)) {
        throw new BadRequestException({
          errors: [
            {
              code: ErrorCodes.BOOKING.MISSING_BUSINESS_HOURS,
              message:
                'Set your business hours before switching to the built-in scheduler — we need to know when you take appointments.',
            },
          ],
        });
      }
    }

    // Rule 3: clean up stale connection for a DIFFERENT provider
    const currentSalon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { activeBookingProvider: true },
    });
    const previousProvider = currentSalon?.activeBookingProvider;
    if (previousProvider && previousProvider !== provider) {
      await this.prisma.bookingConnection.updateMany({
        where: { salonId, provider: { not: provider }, status: 'ACTIVE' },
        data: { status: 'REVOKED' },
      });

      // Deactivate services imported from the old provider — they can't
      // be booked through the new one. Reactivate if switching back.
      await this.prisma.salonService.updateMany({
        where: { salonId, provider: previousProvider },
        data: { isActive: false },
      });
    }

    // Auto-reactivate services if the current connection for the new
    // provider matches the externalAccountId stamped on the services.
    // If it's a different account, services stay deactivated — the user
    // needs to re-import from the new account.
    let reactivatedCount = 0;
    const connection = await this.prisma.bookingConnection.findUnique({
      where: { salonId },
      select: { provider: true, externalAccountId: true },
    });
    const hasConnection = connection?.provider === provider;
    if (hasConnection && connection.externalAccountId) {
      const result = await this.prisma.salonService.updateMany({
        where: {
          salonId,
          provider,
          externalAccountId: connection.externalAccountId,
          isActive: false,
        },
        data: { isActive: true },
      });
      reactivatedCount = result.count;
    }

    // Count active services for this provider to determine if import is needed
    const activeServiceCount = await this.prisma.salonService.count({
      where: { salonId, provider, isActive: true },
    });

    await this.prisma.salon.update({
      where: { id: salonId },
      data: { activeBookingProvider: provider },
    });

    return {
      activeProvider: provider,
      reactivatedCount,
      hasConnection,
      needsImport: hasConnection && activeServiceCount === 0,
    };
  }
}

// ── Helpers ───────────────────────────────────────────────────────────

/**
 * Business hours are stored as a free-form JSON blob:
 *   { monday: { open: true, start: "09:00", end: "17:00" }, ... }
 *
 * Guards against three empty states:
 *   - null / undefined (field was never set)
 *   - empty object (created but no days defined)
 *   - every day `open: false` (defined but nothing bookable)
 */
function hasUsableBusinessHours(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  const days = Object.values(record);
  if (days.length === 0) return false;
  return days.some((day) => {
    if (day === null || typeof day !== 'object') return false;
    const d = day as { open?: unknown };
    return d.open === true;
  });
}
