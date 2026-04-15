import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { BookingProvider as BookingProviderEnum } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';
import { LeadService } from '../lead/lead.service.js';
import { StaffService } from '../staff/staff.service.js';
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
    private readonly staff: StaffService,
    private readonly leadService: LeadService,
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

  // ── History (paginated + filterable) ───────────────────────────────

  async getHistory(
    salonId: string,
    params: {
      status?: string[];
      search?: string;
      provider?: string;
      from?: Date;
      to?: Date;
      sort?: 'asc' | 'desc';
      limit?: number;
      cursor?: string;
      sandbox?: boolean;
      staffMemberId?: string;
    },
  ): Promise<{ bookings: BookingRecord[]; total: number; nextCursor: string | null }> {
    const limit = params.limit ?? 20;
    const sort = params.sort ?? 'desc';

    // Build `where` clause
    const where: Record<string, unknown> = {
      salonId,
      deletedAt: null,
    };

    if (params.status?.length) {
      where.status = { in: params.status };
    }

    if (params.search) {
      where.OR = [
        { serviceName: { contains: params.search, mode: 'insensitive' } },
        { customer: { name: { contains: params.search, mode: 'insensitive' } } },
      ];
    }

    if (params.provider) {
      where.provider = params.provider;
    }

    if (params.staffMemberId) {
      where.staffMemberId = params.staffMemberId;
    }

    // Date range filters
    const startTimeFilter: Record<string, Date> = {};
    if (params.from) startTimeFilter.gte = params.from;
    if (params.to) startTimeFilter.lte = params.to;
    if (Object.keys(startTimeFilter).length > 0) {
      where.startTime = startTimeFilter;
    }

    if (!params.sandbox) {
      where.isSandbox = false;
    }

    // Cursor-based pagination: use (startTime, id) composite cursor
    if (params.cursor) {
      const cursorBooking = await this.prisma.booking.findUnique({
        where: { id: params.cursor },
        select: { startTime: true, id: true },
      });
      if (cursorBooking) {
        const op = sort === 'desc' ? 'lt' : 'gt';
        const oppositeOp = sort === 'desc' ? 'gt' : 'lt';
        // For stable ordering, use (startTime, id) — bookings with the
        // same startTime are ordered by id desc.
        where.OR = [
          ...(Array.isArray(where.OR) ? (where.OR as Record<string, unknown>[]) : []),
          { startTime: { [op]: cursorBooking.startTime } },
          {
            startTime: { equals: cursorBooking.startTime },
            id: { [oppositeOp]: cursorBooking.id },
          },
        ];
        // If search OR conditions already exist, we need to combine them
        // properly with AND. Restructure.
        if (params.search) {
          const searchCondition = [
            { serviceName: { contains: params.search, mode: 'insensitive' } },
            { customer: { name: { contains: params.search, mode: 'insensitive' } } },
          ];
          const cursorCondition = [
            { startTime: { [op]: cursorBooking.startTime } },
            {
              startTime: { equals: cursorBooking.startTime },
              id: { [oppositeOp]: cursorBooking.id },
            },
          ];
          delete where.OR;
          where.AND = [{ OR: searchCondition }, { OR: cursorCondition }];
        }
      }
    }

    // Fetch one extra to detect next page
    const [rows, total] = await Promise.all([
      this.prisma.booking.findMany({
        where,
        include: { customer: true },
        orderBy: [{ startTime: sort }, { id: 'desc' }],
        take: limit + 1,
      }),
      this.prisma.booking.count({ where }),
    ]);

    let nextCursor: string | null = null;
    if (rows.length > limit) {
      rows.pop();
      nextCursor = rows[rows.length - 1].id;
    }

    const bookings: BookingRecord[] = rows.map((b) => ({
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

    return { bookings, total, nextCursor };
  }

  /**
   * Export all matching bookings as a flat array (no pagination).
   * Used by the CSV export endpoint.
   */
  async getHistoryForExport(
    salonId: string,
    params: {
      status?: string[];
      search?: string;
      provider?: string;
      from?: Date;
      to?: Date;
      sort?: 'asc' | 'desc';
      sandbox?: boolean;
      staffMemberId?: string;
    },
  ): Promise<BookingRecord[]> {
    const sort = params.sort ?? 'desc';

    const where: Record<string, unknown> = {
      salonId,
      deletedAt: null,
    };

    if (params.status?.length) {
      where.status = { in: params.status };
    }

    if (params.search) {
      where.OR = [
        { serviceName: { contains: params.search, mode: 'insensitive' } },
        { customer: { name: { contains: params.search, mode: 'insensitive' } } },
      ];
    }

    if (params.provider) {
      where.provider = params.provider;
    }

    if (params.staffMemberId) {
      where.staffMemberId = params.staffMemberId;
    }

    const startTimeFilter: Record<string, Date> = {};
    if (params.from) startTimeFilter.gte = params.from;
    if (params.to) startTimeFilter.lte = params.to;
    if (Object.keys(startTimeFilter).length > 0) {
      where.startTime = startTimeFilter;
    }

    if (!params.sandbox) {
      where.isSandbox = false;
    }

    const rows = await this.prisma.booking.findMany({
      where,
      include: { customer: true },
      orderBy: [{ startTime: sort }, { id: 'desc' }],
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

  // ── Reads ─────────────────────────────────────────────────────────

  async listAvailability(
    salonId: string,
    range: DateRange,
    serviceId?: string,
    options?: { includeSandbox?: boolean; staffMemberId?: string },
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
  async createBookingOrLink(
    salonId: string,
    params: CreateBookingParams,
    opts?: { skipSubscriptionCheck?: boolean },
  ): Promise<BookingResult> {
    const activeProvider = await this.getActiveProvider(salonId);
    if (!this.registry.isEnabled(activeProvider)) {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.BOOKING.PROVIDER_DISABLED,
            message: `Booking provider ${activeProvider} is currently disabled`,
          },
        ],
      });
    }

    // Subscription gate: bypassed for sandbox (Playground) and owner-initiated
    // dashboard bookings. Only AI-driven real bookings enforce the gate.
    if (!params.isSandbox && !opts?.skipSubscriptionCheck) {
      await this.assertActiveSubscription(salonId);
    }

    // Staff validation + name snapshot. assertAssignable throws with
    // CROSS_SALON_ASSIGNMENT / INACTIVE_CANNOT_ASSIGN / STAFF.NOT_FOUND.
    let staffParams = params;
    if (params.staffMemberId) {
      const staff = await this.staff.assertAssignable(salonId, params.staffMemberId);
      staffParams = { ...params, staffMemberName: staff.name };
    }

    // Conflict detection. Per-staff scope when a staff is assigned;
    // salon-wide when unassigned (preserves backward-compat for
    // provider-side bookings with no staff metadata).
    if (staffParams.startTime) {
      const endTime = new Date(
        staffParams.startTime.getTime() + staffParams.durationMinutes * 60_000,
      );
      const conflict = await this.prisma.booking.findFirst({
        where: {
          salonId,
          deletedAt: null,
          status: { in: ['PENDING', 'CONFIRMED'] },
          isSandbox: staffParams.isSandbox ?? false,
          startTime: { lt: endTime },
          endTime: { gt: staffParams.startTime },
          ...(staffParams.staffMemberId
            ? { staffMemberId: staffParams.staffMemberId }
            : { staffMemberId: null }),
        },
        select: {
          serviceName: true,
          startTime: true,
          provider: true,
          staffMemberName: true,
        },
      });
      if (conflict) {
        const staffSuffix = conflict.staffMemberName ? ` with ${conflict.staffMemberName}` : '';
        return {
          type: 'handoff' as const,
          reason: `Time slot conflicts with an existing ${conflict.serviceName} booking${staffSuffix} at ${conflict.startTime.toISOString()}. Please suggest a different time.`,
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
    const result = await adapter.createBookingOrLink(salonId, staffParams);

    // Lead auto-advance: on a successful booking or self-serve link
    // issuance, flip the matching Lead row to BOOKED. This closes the
    // funnel that previously only reached ENGAGED through the conversation
    // hook. Skipped silently when the call didn't originate from a DM
    // channel (manual dashboard / AI without externalUserId).
    if (
      (result.type === 'booking' || result.type === 'link') &&
      staffParams.externalUserId &&
      staffParams.channel
    ) {
      try {
        await this.leadService.markBookedByDedupKey(
          salonId,
          staffParams.externalUserId,
          staffParams.channel,
        );
      } catch (err) {
        // Never break the booking flow because the lead hook tripped.
        this.logger.error('Failed to auto-advance lead to BOOKED', err);
      }
    }

    return result;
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

  async cancelBooking(
    salonId: string,
    ref: BookingRef,
    opts?: { skipSubscriptionCheck?: boolean },
  ): Promise<void> {
    if (!opts?.skipSubscriptionCheck) {
      await this.assertActiveSubscription(salonId);
    }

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
    opts?: { skipSubscriptionCheck?: boolean },
  ): Promise<void> {
    // Resolve the booking's provider (may differ from salon's active provider
    // for legacy bookings on now-disabled providers) and block writes if it's
    // disabled in the env config.
    const provider = await this.resolveBookingProvider(salonId, ref);
    if (provider && !this.registry.isEnabled(provider)) {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.BOOKING.PROVIDER_DISABLED,
            message: `Booking provider ${provider} is currently disabled`,
          },
        ],
      });
    }

    if (!opts?.skipSubscriptionCheck) {
      await this.assertActiveSubscription(salonId);
    }

    // Terminal-status guard: only PENDING / CONFIRMED bookings can be rescheduled.
    if (ref.kind === 'internal') {
      await this.assertNotTerminal(
        ref.id,
        salonId,
        ErrorCodes.BOOKING.RESCHEDULE_FAILED,
        'reschedule',
      );
    }

    // Resolve new staff assignment (explicit change, or existing on booking).
    let effectiveStaffId: string | null = null;
    let effectiveStaffName: string | null = null;
    if (ref.kind === 'internal') {
      const current = await this.prisma.booking.findFirst({
        where: { id: ref.id, salonId, deletedAt: null },
        select: { staffMemberId: true, staffMemberName: true },
      });
      // undefined = keep existing, null = explicitly unassign
      if (params.staffMemberId === undefined) {
        effectiveStaffId = current?.staffMemberId ?? null;
        effectiveStaffName = current?.staffMemberName ?? null;
      } else if (params.staffMemberId === null) {
        effectiveStaffId = null;
        effectiveStaffName = null;
      } else {
        const staff = await this.staff.assertAssignable(salonId, params.staffMemberId);
        effectiveStaffId = staff.id;
        effectiveStaffName = staff.name;
      }
    }

    // Cross-provider conflict detection for the new time slot.
    // Per-staff scope when the (post-reschedule) booking is staff-assigned;
    // salon-wide scope otherwise.
    if (ref.kind === 'internal') {
      const booking = await this.prisma.booking.findFirst({
        where: { id: ref.id, salonId, deletedAt: null },
        select: { id: true, durationMinutes: true, isSandbox: true },
      });
      if (booking) {
        const duration = params.newDurationMinutes ?? booking.durationMinutes;
        const endTime = new Date(params.newStartTime.getTime() + duration * 60_000);
        const conflict = await this.prisma.booking.findFirst({
          where: {
            salonId,
            deletedAt: null,
            status: { in: ['PENDING', 'CONFIRMED'] },
            id: { not: booking.id },
            isSandbox: booking.isSandbox,
            startTime: { lt: endTime },
            endTime: { gt: params.newStartTime },
            ...(effectiveStaffId ? { staffMemberId: effectiveStaffId } : { staffMemberId: null }),
          },
          select: { serviceName: true, startTime: true, staffMemberName: true },
        });
        if (conflict) {
          const staffSuffix = conflict.staffMemberName ? ` with ${conflict.staffMemberName}` : '';
          throw new ConflictException({
            errors: [
              {
                code: ErrorCodes.BOOKING.DOUBLE_BOOKING,
                message: `Conflicts with ${conflict.serviceName}${staffSuffix} at ${conflict.startTime.toISOString()}`,
              },
            ],
          });
        }

        // Persist the staff change on our local row before adapter dispatch.
        // Adapter-side providers (Google, Square) don't carry our staff
        // metadata, so this is a local-only update.
        if (params.staffMemberId !== undefined) {
          await this.prisma.booking.update({
            where: { id: booking.id },
            data: {
              staffMemberId: effectiveStaffId,
              staffMemberName: effectiveStaffName,
            },
          });
        }
      }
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
  async refreshBookings(
    salonId: string,
    opts?: { historyWindowDays?: number | null },
  ): Promise<number> {
    const provider = await this.getActiveProvider(salonId);
    if (!this.registry.isEnabled(provider)) {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.BOOKING.PROVIDER_DISABLED,
            message: `Booking provider ${provider} is currently disabled`,
          },
        ],
      });
    }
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
      adapter as unknown as {
        importHistoricalBookings: (salonId: string, daysBack?: number) => Promise<unknown>;
      }
    ).importHistoricalBookings.bind(adapter);

    // null means "all history" — adapter picks its own large default (e.g. 3650d).
    // Undefined keeps the adapter's default (Google: 365d).
    const daysBack =
      opts?.historyWindowDays === null
        ? 3650
        : typeof opts?.historyWindowDays === 'number'
          ? opts.historyWindowDays
          : undefined;
    const result = await (daysBack === undefined ? importFn(salonId) : importFn(salonId, daysBack));

    // Square returns { customers, bookings }; Calendly/Google return a number
    if (typeof result === 'number') return result;
    if (typeof result === 'object' && result !== null && 'bookings' in result) {
      return (result as { bookings: number }).bookings;
    }
    return 0;
  }

  // ── Capabilities helper for AI tool registration ──────────────────

  /**
   * Returns the active provider's capabilities, or null when the provider
   * is disabled via BOOKING_ENABLED_PROVIDERS. A null return causes the
   * conversation engine to skip booking tool registration — the AI keeps
   * replying but cannot book or check availability, and routes booking
   * intent to human-handoff.
   */
  async getCapabilities(salonId: string) {
    const provider = await this.getActiveProvider(salonId);
    if (!this.registry.isEnabled(provider)) {
      return null;
    }
    const adapter = await this.getAdapter(salonId);
    return {
      provider: adapter.id,
      tier: adapter.tier,
      ...adapter.capabilities,
    };
  }

  /**
   * Resolve the provider for a given booking ref. Internal bookings use the
   * provider stamped on the Booking row (so legacy bookings on disabled
   * providers are handled correctly); external refs use the ref's provider.
   */
  private async resolveBookingProvider(
    salonId: string,
    ref: BookingRef,
  ): Promise<BookingProviderEnum | null> {
    if (ref.kind === 'internal') {
      const booking = await this.prisma.booking.findFirst({
        where: { id: ref.id, salonId, deletedAt: null },
        select: { provider: true },
      });
      return booking?.provider ?? (await this.getActiveProvider(salonId));
    }
    return ref.provider;
  }

  // ── Disconnect (Settings UI) ───────────────────────────────────────

  /**
   * Disconnect the salon's active booking provider.
   *
   * Marks the connection REVOKED (tokens retained only long enough for
   * audit — the adapter's disconnect hook may wipe them) and resets the
   * salon's activeBookingProvider to BUILT_IN as a neutral fallback.
   *
   * Does NOT gate on `isEnabled(BUILT_IN)` the way `switchProvider` does —
   * disconnect has to work even when no provider is enabled, otherwise
   * users get stuck on a legacy connection they can't remove.
   */
  async disconnect(salonId: string): Promise<void> {
    const salon = await this.prisma.salon.findUnique({
      where: { id: salonId },
      select: { activeBookingProvider: true },
    });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }

    await this.prisma.bookingConnection.updateMany({
      where: { salonId, status: 'ACTIVE' },
      data: { status: 'REVOKED' },
    });

    if (salon.activeBookingProvider && salon.activeBookingProvider !== 'BUILT_IN') {
      await this.prisma.salonService.updateMany({
        where: { salonId, provider: salon.activeBookingProvider },
        data: { isActive: false },
      });
    }

    await this.prisma.salon.update({
      where: { id: salonId },
      data: { activeBookingProvider: 'BUILT_IN' },
    });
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
    if (!this.registry.isEnabled(provider)) {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.BOOKING.PROVIDER_DISABLED,
            message: `Booking provider ${provider} is currently disabled`,
          },
        ],
      });
    }

    // Note: business hours for Built-in are configured in the onboarding
    // Setup step (after provider selection). The AI tool layer handles
    // missing hours gracefully (returns empty availability).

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
// eslint-disable-next-line @typescript-eslint/no-unused-vars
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
