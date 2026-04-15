import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Logger,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { BookingProvider as BookingProviderEnum, User } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import type { AppConfig } from '../../config/configuration.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { BookingService } from './booking.service.js';
import { AppleCalendarBookingProvider } from './providers/apple-calendar.provider.js';
import {
  CalendlyBookingProvider,
  type CalendlyInviteeWebhookPayload,
} from './providers/calendly.provider.js';
import { GoogleCalendarBookingProvider } from './providers/google-calendar.provider.js';
import { BookingProviderRegistry } from './providers/booking-provider.registry.js';
import { SquareBookingProvider } from './providers/square.provider.js';

/** Map URL slug → BookingProvider enum value for the generic OAuth callback. */
const PROVIDER_SLUG_MAP: Record<string, BookingProviderEnum> = {
  calendly: 'CALENDLY',
  google: 'GOOGLE_CALENDAR',
  'google-calendar': 'GOOGLE_CALENDAR',
  square: 'SQUARE',
};

/*
 * BookingController — REST surface for the booking layer.
 *
 * Read endpoints are public to authenticated salon owners.
 * Write endpoints (createBooking, cancel, reschedule) are gated on
 * subscription status inside BookingService.
 */

@ApiTags('booking')
@Controller('booking')
export class BookingController {
  private readonly logger = new Logger(BookingController.name);

  constructor(
    private readonly bookingService: BookingService,
    private readonly registry: BookingProviderRegistry,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly appleProvider: AppleCalendarBookingProvider,
    private readonly calendlyProvider: CalendlyBookingProvider,
    private readonly googleProvider: GoogleCalendarBookingProvider,
    private readonly squareProvider: SquareBookingProvider,
  ) {}

  // ── Salon resolution helper ───────────────────────────────────────

  private async getSalonForUser(userId: string) {
    const salon = await this.prisma.salon.findUnique({
      where: { userId },
      select: { id: true, activeBookingProvider: true },
    });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    return salon;
  }

  // ── Enabled providers (catalog for onboarding picker) ─────────────

  /**
   * List providers enabled via BOOKING_ENABLED_PROVIDERS. The onboarding
   * booking step renders these; when the list has one entry the UI skips
   * the picker and goes straight to that provider's connect card.
   */
  @Get('providers')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List enabled booking providers' })
  listProviders() {
    const providers = this.registry.getEnabledProviders().map((slug) => {
      const adapter = this.registry.resolve(slug);
      return {
        slug,
        displayName: adapter.displayName,
        tier: adapter.tier,
        capabilities: adapter.capabilities,
      };
    });
    return ApiResponseDto.ok({ providers });
  }

  // ── Status / current connection ───────────────────────────────────

  @Get('status')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get the active booking provider and capabilities' })
  async getStatus(@CurrentUser() user: User) {
    const salon = await this.getSalonForUser(user.id);
    const connection = await this.prisma.bookingConnection.findUnique({
      where: { salonId: salon.id },
    });
    let capabilities = null;
    if (this.registry.has(salon.activeBookingProvider)) {
      capabilities = await this.bookingService.getCapabilities(salon.id);
    }
    return ApiResponseDto.ok({
      activeProvider: salon.activeBookingProvider,
      connection: connection
        ? {
            id: connection.id,
            provider: connection.provider,
            status: connection.status,
            externalAccountId: connection.externalAccountId,
            externalDisplayName: connection.externalDisplayName,
            tokenExpiresAt: connection.tokenExpiresAt,
            createdAt: connection.createdAt,
            updatedAt: connection.updatedAt,
          }
        : null,
      capabilities,
      registeredProviders: this.registry.list(),
    });
  }

  // ── Provider switch ───────────────────────────────────────────────

  @Post('switch')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Switch the active booking provider for the current salon' })
  async switchProvider(@CurrentUser() user: User, @Body() body: { provider: BookingProviderEnum }) {
    const salon = await this.getSalonForUser(user.id);
    const result = await this.bookingService.switchProvider(salon.id, body.provider);
    return ApiResponseDto.ok(result);
  }

  @Post('disconnect')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disconnect the active booking connection' })
  async disconnect(@CurrentUser() user: User) {
    const salon = await this.getSalonForUser(user.id);
    await this.bookingService.disconnect(salon.id);
    return ApiResponseDto.ok({ disconnected: true });
  }

  // ── Importable services (provider catalog) ──────────────────────

  /**
   * Fetch the active provider's external catalog so the "Import from
   * <provider>" UI can render a list for the salon owner to confirm.
   *
   * Returns an empty array when:
   *   - the active provider has no catalog concept (Google, Apple,
   *     Fresha, Built-in) — the UI should show an "add services
   *     manually" empty state
   *   - the provider has a catalog but the user has no items yet
   *     (unconfigured Calendly account, empty Square catalog)
   *   - the underlying API call fails (logged on the adapter side,
   *     surfaced here as an empty list so the UI degrades gracefully)
   *
   * Price handling:
   *   - Square items arrive with `priceCents` populated → UI pre-fills.
   *   - Calendly event types have no price → `priceCents` is undefined,
   *     UI requires the user to type a price per row.
   */
  @Get('services/importable')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List importable services from the active booking provider' })
  async listImportableServices(@CurrentUser() user: User) {
    const salon = await this.getSalonForUser(user.id);
    if (!this.registry.has(salon.activeBookingProvider)) {
      return ApiResponseDto.ok({
        provider: salon.activeBookingProvider,
        supportsImport: false,
        services: [],
      });
    }
    const adapter = this.registry.resolve(salon.activeBookingProvider);
    if (typeof adapter.listServices !== 'function') {
      return ApiResponseDto.ok({
        provider: salon.activeBookingProvider,
        supportsImport: false,
        services: [],
      });
    }
    try {
      const services = await adapter.listServices(salon.id);
      return ApiResponseDto.ok({
        provider: salon.activeBookingProvider,
        supportsImport: true,
        services,
      });
    } catch (err) {
      this.logger.warn(
        `listImportableServices failed for salon ${salon.id}: ${(err as Error).message}`,
      );
      return ApiResponseDto.ok({
        provider: salon.activeBookingProvider,
        supportsImport: true,
        services: [],
      });
    }
  }

  // ── List bookings (calendar grid) ─────────────────────────────────

  @Get('bookings')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List bookings in a date range' })
  async listBookings(
    @CurrentUser() user: User,
    @Query('start') start: string,
    @Query('end') end: string,
  ) {
    const salon = await this.getSalonForUser(user.id);
    const range = {
      start: new Date(start),
      end: new Date(end),
    };
    const bookings = await this.bookingService.listBookings(salon.id, range);
    return ApiResponseDto.ok({ bookings });
  }

  // ── Paginated booking history with filters ─────────────────────────

  @Get('history')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Paginated booking history with filters' })
  async getHistory(
    @CurrentUser() user: User,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('provider') provider?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sort') sort?: 'asc' | 'desc',
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
    @Query('sandbox') sandbox?: string,
    @Query('staffMemberId') staffMemberId?: string,
  ) {
    const salon = await this.getSalonForUser(user.id);
    const result = await this.bookingService.getHistory(salon.id, {
      status: status ? status.split(',').filter(Boolean) : undefined,
      search: search || undefined,
      provider: provider || undefined,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
      sort: sort === 'asc' ? 'asc' : sort === 'desc' ? 'desc' : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
      cursor: cursor || undefined,
      sandbox: sandbox === 'true',
      staffMemberId: staffMemberId || undefined,
    });
    return ApiResponseDto.ok(result);
  }

  // ── Export booking history as CSV ─────────────────────────────────

  @Get('history/export')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export booking history as CSV' })
  async exportHistory(
    @CurrentUser() user: User,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('provider') provider?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sort') sort?: 'asc' | 'desc',
    @Query('sandbox') sandbox?: string,
    @Query('staffMemberId') staffMemberId?: string,
    @Res() res?: Response,
  ) {
    const salon = await this.getSalonForUser(user.id);
    const bookings = await this.bookingService.getHistoryForExport(salon.id, {
      status: status ? status.split(',').filter(Boolean) : undefined,
      search: search || undefined,
      provider: provider || undefined,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
      sort: sort === 'asc' ? 'asc' : sort === 'desc' ? 'desc' : undefined,
      sandbox: sandbox === 'true',
      staffMemberId: staffMemberId || undefined,
    });

    const csv = buildBookingsCsv(bookings);
    res!.setHeader('Content-Type', 'text/csv');
    res!.setHeader('Content-Disposition', 'attachment; filename="bookings.csv"');
    res!.send(csv);
  }

  // ── List availability (used by AI tool when called via REST) ──────

  @Get('availability')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List available time slots in a date range' })
  async listAvailability(
    @CurrentUser() user: User,
    @Query('start') start: string,
    @Query('end') end: string,
    @Query('serviceId') serviceId?: string,
  ) {
    const salon = await this.getSalonForUser(user.id);
    const range = {
      start: new Date(start),
      end: new Date(end),
    };
    const slots = await this.bookingService.listAvailability(salon.id, range, serviceId);
    return ApiResponseDto.ok({ slots });
  }

  // ── Get auth URL for the active provider (used by Connect flow) ──

  @Get('auth-url/:provider')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get the OAuth authorization URL for a specific provider' })
  async getAuthUrl(@CurrentUser() user: User, @Param('provider') provider: BookingProviderEnum) {
    const salon = await this.getSalonForUser(user.id);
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
    const adapter = this.registry.resolve(provider);
    const url = await adapter.getAuthUrl(salon.id);
    return ApiResponseDto.ok({ url });
  }

  // ── Manual booking creation ─────────────────────────────────────

  @Post()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a booking manually (owner entry)' })
  async createBooking(
    @CurrentUser() user: User,
    @Body()
    body: {
      serviceName: string;
      startTime: string;
      durationMinutes: number;
      customerName?: string;
      customerPhone?: string;
      customerEmail?: string;
      notes?: string;
      staffMemberId?: string | null;
    },
  ) {
    const salon = await this.getSalonForUser(user.id);
    const result = await this.bookingService.createBookingOrLink(
      salon.id,
      {
        serviceName: body.serviceName,
        startTime: new Date(body.startTime),
        durationMinutes: body.durationMinutes,
        customerName: body.customerName,
        customerPhone: body.customerPhone,
        customerEmail: body.customerEmail,
        notes: body.notes,
        staffMemberId: body.staffMemberId ?? null,
      },
      { skipSubscriptionCheck: true },
    );
    // For dashboard-created bookings, convert handoff results (conflicts,
    // outside business hours) into proper HTTP errors.
    if (result.type === 'handoff') {
      throw new ConflictException({
        errors: [
          {
            code: ErrorCodes.BOOKING.DOUBLE_BOOKING,
            message: result.reason,
          },
        ],
      });
    }
    return ApiResponseDto.ok(result);
  }

  // ── Refresh bookings from active provider ─────────────────────────

  @Post('refresh')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Refresh bookings from the active provider (re-import)' })
  async refreshBookings(
    @CurrentUser() user: User,
    @Body() body?: { historyWindowDays?: number | null },
  ) {
    const salon = await this.getSalonForUser(user.id);
    // Accept 30 | 90 | 180 (numeric days), null (all history), or omitted
    // (adapter default). Distinguish null from undefined explicitly.
    const imported = await this.bookingService.refreshBookings(salon.id, {
      historyWindowDays:
        body && 'historyWindowDays' in body ? (body.historyWindowDays ?? null) : undefined,
    });
    return ApiResponseDto.ok({ imported });
  }

  // ── Cancel / Reschedule ──────────────────────────────────────────

  @Patch(':id/cancel')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Cancel a booking' })
  async cancelBooking(@CurrentUser() user: User, @Param('id') bookingId: string) {
    const salon = await this.getSalonForUser(user.id);
    await this.bookingService.cancelBooking(
      salon.id,
      { kind: 'internal', id: bookingId },
      { skipSubscriptionCheck: true },
    );
    return ApiResponseDto.ok({ cancelled: true });
  }

  @Patch(':id/reschedule')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reschedule a booking to a new time' })
  async rescheduleBooking(
    @CurrentUser() user: User,
    @Param('id') bookingId: string,
    @Body()
    body: {
      newStartTime: string;
      newDurationMinutes?: number;
      staffMemberId?: string | null;
    },
  ) {
    const salon = await this.getSalonForUser(user.id);
    await this.bookingService.rescheduleBooking(
      salon.id,
      { kind: 'internal', id: bookingId },
      {
        newStartTime: new Date(body.newStartTime),
        newDurationMinutes: body.newDurationMinutes,
        staffMemberId: body.staffMemberId,
      },
      { skipSubscriptionCheck: true },
    );
    return ApiResponseDto.ok({ rescheduled: true });
  }

  @Patch(':id/status')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Mark booking as no-show' })
  async updateBookingStatus(
    @CurrentUser() user: User,
    @Param('id') bookingId: string,
    @Body() body: { status: 'NO_SHOW' },
  ) {
    const salon = await this.getSalonForUser(user.id);
    // Verify booking belongs to salon
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, salonId: salon.id, deletedAt: null },
    });
    if (!booking) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.BOOKING.NOT_FOUND, message: 'Booking not found' }],
      });
    }
    if (!['CONFIRMED', 'PENDING'].includes(booking.status)) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.CANCEL_FAILED,
            message: `Cannot update a ${booking.status.toLowerCase()} booking`,
          },
        ],
      });
    }

    // No-show can only be marked after the appointment start time
    if (body.status === 'NO_SHOW' && booking.startTime > new Date()) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.BOOKING.CANCEL_FAILED,
            message: 'Cannot mark as no-show before the appointment starts',
          },
        ],
      });
    }

    // For Calendly bookings marked as NO_SHOW, also notify Calendly's API.
    // This is best-effort: if the API call fails we still update locally.
    if (body.status === 'NO_SHOW' && booking.provider === 'CALENDLY') {
      try {
        await this.calendlyProvider.markNoShow(salon.id, bookingId);
        // markNoShow already updates the local DB — return early.
        return ApiResponseDto.ok({ status: body.status });
      } catch (err) {
        this.logger.warn(
          `Calendly no-show API failed for booking ${bookingId}, updating locally: ${(err as Error).message}`,
        );
        // Fall through to local-only update
      }
    }

    await this.prisma.booking.update({
      where: { id: bookingId },
      data: { status: body.status },
    });
    return ApiResponseDto.ok({ status: body.status });
  }

  // ── Generic OAuth callback (public) ──────────────────────────────

  /**
   * Generic OAuth callback for providers whose redirect URI lives under
   * /api/booking/callback/{slug}. The slug is mapped to a BookingProvider
   * enum value via PROVIDER_SLUG_MAP, then dispatched to the registered
   * adapter.
   *
   * On both success and failure we redirect to the neutral /auth-return
   * frontend page which reads the ONBOARDING_FLAG from localStorage and
   * routes the user back to either /onboarding or /dashboard/settings.
   * The branching has to be client-side because the server can't see
   * localStorage.
   */
  @Get('callback/:slug')
  @ApiOperation({ summary: 'Provider OAuth callback (public)' })
  async handleCallback(
    @Param('slug') slug: string,
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') oauthError: string | undefined,
    @Res() res: Response,
  ) {
    const frontendUrl = this.config.get('frontendUrl', { infer: true });
    const bounce = (params: Record<string, string>) =>
      `${frontendUrl}/auth-return?${new URLSearchParams(params).toString()}`;

    const provider = PROVIDER_SLUG_MAP[slug];

    if (!provider) {
      this.logger.warn(`Unknown booking callback slug: ${slug}`);
      return res.redirect(bounce({ provider: slug, status: 'error' }));
    }
    if (oauthError) {
      this.logger.warn(`${provider} OAuth denied: ${oauthError}`);
      return res.redirect(bounce({ provider: slug, status: 'error' }));
    }
    if (!code || !state) {
      this.logger.warn(`${provider} callback missing code or state`);
      return res.redirect(bounce({ provider: slug, status: 'error' }));
    }
    if (!this.registry.has(provider)) {
      this.logger.warn(`${provider} adapter not registered`);
      return res.redirect(bounce({ provider: slug, status: 'error' }));
    }
    if (!this.registry.isEnabled(provider)) {
      this.logger.warn(`${provider} callback received but provider is disabled`);
      return res.redirect(bounce({ provider: slug, status: 'error' }));
    }

    try {
      const adapter = this.registry.resolve(provider);
      const salonId = await adapter.handleCallback(code, state);
      // Run the switch logic (deactivate old services, reactivate matching
      // ones for this account) now that the connection is persisted.
      if (salonId) {
        const result = await this.bookingService.switchProvider(salonId, provider);
        const params: Record<string, string> = { provider: slug, status: 'connected' };
        if (result.reactivatedCount > 0) params.reactivated = String(result.reactivatedCount);
        if (result.needsImport) params.needsImport = '1';
        return res.redirect(bounce(params));
      }
      return res.redirect(bounce({ provider: slug, status: 'connected' }));
    } catch (err) {
      this.logger.error(`${provider} OAuth callback failed`, err);
      return res.redirect(bounce({ provider: slug, status: 'error' }));
    }
  }

  // ── Calendly webhook receiver (public, HMAC-signed) ──────────────

  /**
   * POST /api/booking/webhooks/calendly
   *
   * Receives invitee.created / invitee.canceled events from Calendly.
   * Verifies the Calendly-Webhook-Signature header (HMAC-SHA256 over
   * `${timestamp}.${rawBody}` with the shared signing key), parses
   * the payload, and dispatches to CalendlyBookingProvider which
   * upserts into the local Booking table.
   *
   * Always responds 200 on success. Signature failures respond 401 so
   * Calendly surfaces the delivery as "failed" on their end (retries
   * will follow their standard back-off schedule). Handler errors also
   * return non-2xx so Calendly retries — the handler is idempotent, so
   * retries are safe.
   *
   * Raw body access relies on `rawBody: true` in NestFactory.create
   * (see main.ts) which attaches the original request bytes to
   * req.rawBody before global JSON body parsing runs.
   */
  @Post('webhooks/calendly')
  @HttpCode(200)
  @ApiOperation({ summary: 'Calendly webhook receiver (public, HMAC-signed)' })
  async handleCalendlyWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('calendly-webhook-signature') signatureHeader: string | undefined,
  ): Promise<{ received: true }> {
    if (!req.rawBody) {
      this.logger.warn('Calendly webhook missing raw body — signature cannot be verified');
      throw new UnauthorizedException({
        errors: [{ code: ErrorCodes.BOOKING.OAUTH_FAILED, message: 'Missing raw body' }],
      });
    }

    const ok = this.calendlyProvider.verifyWebhookSignature(req.rawBody, signatureHeader ?? null);
    if (!ok) {
      this.logger.warn('Calendly webhook signature verification failed');
      throw new UnauthorizedException({
        errors: [{ code: ErrorCodes.BOOKING.OAUTH_FAILED, message: 'Invalid webhook signature' }],
      });
    }

    let payload: CalendlyInviteeWebhookPayload;
    try {
      payload = JSON.parse(req.rawBody.toString('utf8')) as CalendlyInviteeWebhookPayload;
    } catch (err) {
      this.logger.warn(`Calendly webhook JSON parse failed: ${(err as Error).message}`);
      throw new UnauthorizedException({
        errors: [{ code: ErrorCodes.BOOKING.OAUTH_FAILED, message: 'Invalid JSON' }],
      });
    }

    if (payload.event !== 'invitee.created' && payload.event !== 'invitee.canceled') {
      // Unknown event types: ack with 200 so Calendly stops retrying.
      this.logger.log(`Calendly webhook: ignoring unsupported event type ${payload.event}`);
      return { received: true };
    }

    this.logger.log(
      `Calendly webhook: ${payload.event} for ${payload.payload.scheduled_event.uri}`,
    );
    await this.calendlyProvider.handleInviteeWebhook(payload);
    return { received: true };
  }

  // ── Google Calendar push notification receiver (public) ──────────

  /**
   * POST /api/booking/webhooks/google
   *
   * Receives push notifications from Google Calendar watch channels.
   * Google sends custom headers identifying the channel and the type
   * of change. state='sync' is the initial verification handshake —
   * we acknowledge with 200. state='exists' means events have changed
   * and we need to fetch and sync them.
   *
   * No HMAC verification is needed: Google watch channels are secured
   * by the unique channel ID (UUID) that we generate and store in the
   * BookingConnection config. Only Google knows this channel ID because
   * we registered it via an authenticated API call.
   */
  @Post('webhooks/google')
  @HttpCode(200)
  @ApiOperation({ summary: 'Google Calendar push notification receiver' })
  async handleGoogleWebhook(
    @Headers('x-goog-channel-id') channelId: string | undefined,
    @Headers('x-goog-resource-id') resourceId: string | undefined,
    @Headers('x-goog-resource-state') state: string | undefined,
  ): Promise<{ received: true }> {
    // state === 'sync' is the initial verification handshake — just ack.
    if (state === 'sync') {
      this.logger.log('Google Calendar webhook: sync handshake received');
      return { received: true };
    }

    if (!channelId || !resourceId) {
      this.logger.warn('Google Calendar webhook missing channel-id or resource-id headers');
      return { received: true };
    }

    if (state === 'exists') {
      this.logger.log(`Google Calendar webhook: events changed for channelId=${channelId}`);
      try {
        await this.googleProvider.handlePushNotification(channelId, resourceId);
      } catch (err) {
        this.logger.error(`Google Calendar webhook handler failed: ${(err as Error).message}`);
        // Still return 200 — Google retries on non-2xx, and if our handler
        // threw it was already logged + audited. Retrying would be safe
        // (handler is idempotent) but we avoid the noise for now.
      }
    } else {
      this.logger.log(`Google Calendar webhook: ignoring state=${state}`);
    }

    return { received: true };
  }

  // ── Square webhook receiver (public, HMAC-signed) ────────────────

  /**
   * POST /api/booking/webhooks/square
   *
   * Receives booking.created, booking.updated, booking.cancelled events
   * from Square's webhook subscription. Verifies the HMAC-SHA256
   * signature (x-square-hmacsha256-signature header) using the per-
   * connection signature key stored at webhook registration time.
   *
   * Always responds 200 on success so Square considers the delivery
   * successful. Signature failures respond 401. Handler errors also
   * return non-2xx so Square retries — the handler is idempotent.
   *
   * Raw body access relies on `rawBody: true` in NestFactory.create
   * (same setup as Calendly webhook).
   */
  @Post('webhooks/square')
  @HttpCode(200)
  @ApiOperation({ summary: 'Square webhook receiver (public, HMAC-signed)' })
  async handleSquareWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-square-hmacsha256-signature') signature: string | undefined,
  ): Promise<{ received: true }> {
    if (!req.rawBody) {
      this.logger.warn('Square webhook missing raw body — signature cannot be verified');
      throw new UnauthorizedException({
        errors: [{ code: ErrorCodes.BOOKING.OAUTH_FAILED, message: 'Missing raw body' }],
      });
    }

    try {
      await this.squareProvider.handleWebhook(req.rawBody, signature ?? null);
    } catch (err) {
      this.logger.error(`Square webhook handler failed: ${(err as Error).message}`);
      // Re-throw so Square sees a non-2xx and retries (handler is idempotent).
      throw err;
    }

    return { received: true };
  }

  // ── Apple Calendar ASP connect ───────────────────────────────────

  /**
   * Apple Calendar has no OAuth flow — instead the user provides an
   * Apple ID + app-specific password directly. The frontend wizard
   * (Task 13) collects these and posts here. Validates against iCloud
   * CalDAV via PROPFIND, then stores the encrypted ASP.
   */
  @Post('apple/connect')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Connect Apple Calendar via Apple ID + app-specific password' })
  async connectApple(
    @CurrentUser() user: User,
    @Body() body: { appleId: string; appSpecificPassword: string },
  ) {
    const salon = await this.getSalonForUser(user.id);
    await this.appleProvider.connectWithAsp({
      salonId: salon.id,
      appleId: body.appleId,
      appSpecificPassword: body.appSpecificPassword,
    });
    return ApiResponseDto.ok({ connected: true, provider: 'APPLE_CALENDAR' });
  }
}

// ── CSV helper ────────────────────────────────────────────────────

function escapeCsv(value: string | null | undefined): string {
  if (value == null) return '';
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildBookingsCsv(
  bookings: Array<{
    serviceName: string;
    customerName: string | null;
    startTime: Date;
    endTime: Date;
    durationMinutes: number;
    status: string;
    provider: string | null;
    notes: string | null;
  }>,
): string {
  const header = 'Service,Customer,Date,Start Time,End Time,Duration (min),Status,Provider,Notes';
  const rows = bookings.map((b) => {
    const start = new Date(b.startTime);
    const end = new Date(b.endTime);
    return [
      escapeCsv(b.serviceName),
      escapeCsv(b.customerName),
      start.toISOString().slice(0, 10),
      start.toISOString().slice(11, 16),
      end.toISOString().slice(11, 16),
      String(b.durationMinutes),
      b.status,
      escapeCsv(b.provider),
      escapeCsv(b.notes),
    ].join(',');
  });
  return [header, ...rows].join('\n');
}
