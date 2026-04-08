import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { BookingProvider as BookingProviderEnum, User } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { BookingService } from './booking.service.js';
import { BookingProviderRegistry } from './providers/booking-provider.registry.js';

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
  constructor(
    private readonly bookingService: BookingService,
    private readonly registry: BookingProviderRegistry,
    private readonly prisma: PrismaService,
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
  async switchProvider(
    @CurrentUser() user: User,
    @Body() body: { provider: BookingProviderEnum },
  ) {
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
}
