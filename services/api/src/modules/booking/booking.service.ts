import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { BookingProvider as BookingProviderEnum, Salon } from '@prisma/client';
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
  ): Promise<Slot[]> {
    const adapter = await this.getAdapter(salonId);
    if (!adapter.capabilities.canCheckAvailability) {
      return [];
    }
    return adapter.listAvailability(salonId, range, serviceId);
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
  async createBookingOrLink(
    salonId: string,
    params: CreateBookingParams,
  ): Promise<BookingResult> {
    await this.assertActiveSubscription(salonId);
    const adapter = await this.getAdapter(salonId);
    if (!adapter.capabilities.canCreateBooking && !adapter.capabilities.canGenerateLink) {
      return {
        type: 'handoff',
        reason: `${adapter.displayName} doesn't support booking creation`,
      };
    }
    return adapter.createBookingOrLink(salonId, params);
  }

  async cancelBooking(salonId: string, ref: BookingRef): Promise<void> {
    await this.assertActiveSubscription(salonId);
    const adapter = await this.getAdapter(salonId);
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
    const adapter = await this.getAdapter(salonId);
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

  async switchProvider(salonId: string, provider: BookingProviderEnum): Promise<Salon> {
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
    return this.prisma.salon.update({
      where: { id: salonId },
      data: { activeBookingProvider: provider },
    });
  }
}
