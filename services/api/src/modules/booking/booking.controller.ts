import {
  Body,
  Controller,
  Get,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { BookingProvider as BookingProviderEnum, User } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import type { AppConfig } from '../../config/configuration.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { BookingService } from './booking.service.js';
import { AppleCalendarBookingProvider } from './providers/apple-calendar.provider.js';
import { BookingProviderRegistry } from './providers/booking-provider.registry.js';

/** Map URL slug → BookingProvider enum value for the generic OAuth callback. */
const PROVIDER_SLUG_MAP: Record<string, BookingProviderEnum> = {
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
    const updated = await this.bookingService.switchProvider(salon.id, body.provider);
    return ApiResponseDto.ok({ activeProvider: updated.activeBookingProvider });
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
    const adapter = this.registry.resolve(provider);
    const url = await adapter.getAuthUrl(salon.id);
    return ApiResponseDto.ok({ url });
  }

  // ── Generic OAuth callback (public) ──────────────────────────────

  /**
   * Generic OAuth callback for providers whose redirect URI lives under
   * /api/booking/callback/{slug}. The slug is mapped to a BookingProvider
   * enum value via PROVIDER_SLUG_MAP, then dispatched to the registered
   * adapter. On success, redirects to the dashboard settings; on failure,
   * redirects with an error query param the frontend can surface.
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
    const provider = PROVIDER_SLUG_MAP[slug];

    if (!provider) {
      this.logger.warn(`Unknown booking callback slug: ${slug}`);
      return res.redirect(`${frontendUrl}/dashboard/settings?error=unknown_provider`);
    }
    if (oauthError) {
      this.logger.warn(`${provider} OAuth denied: ${oauthError}`);
      return res.redirect(`${frontendUrl}/dashboard/settings?error=oauth_denied`);
    }
    if (!code || !state) {
      this.logger.warn(`${provider} callback missing code or state`);
      return res.redirect(`${frontendUrl}/dashboard/settings?error=oauth_failed`);
    }
    if (!this.registry.has(provider)) {
      this.logger.warn(`${provider} adapter not registered`);
      return res.redirect(`${frontendUrl}/dashboard/settings?error=provider_not_configured`);
    }

    try {
      const adapter = this.registry.resolve(provider);
      await adapter.handleCallback(code, state);
      return res.redirect(`${frontendUrl}/dashboard/settings?connected=${slug}`);
    } catch (err) {
      this.logger.error(`${provider} OAuth callback failed`, err);
      return res.redirect(`${frontendUrl}/dashboard/settings?error=oauth_failed`);
    }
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
