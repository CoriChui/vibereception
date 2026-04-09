import { Controller, Get, NotFoundException, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/*
 * CustomersController — surfaces the unified Customer table to the
 * dashboard. Customers are populated by the booking adapters' historical
 * imports, the Smart Import pipeline, and live AI bookings via
 * BuiltInBookingProvider.upsertCustomer.
 *
 * MVP scope: list + basic name search + offset pagination. The richer
 * customer-analysis feature (segments, attributes, lifetime value) is
 * a post-MVP follow-up — REQ-039..047.
 */

@ApiTags('customers')
@Controller('customers')
export class CustomersController {
  constructor(private readonly prisma: PrismaService) {}

  private async getSalonForUser(userId: string) {
    const salon = await this.prisma.salon.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    return salon;
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List customers for the current salon' })
  async list(
    @CurrentUser() user: User,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const salon = await this.getSalonForUser(user.id);
    const take = clampInt(limit, 20, 1, 100);
    const skip = clampInt(offset, 0, 0, 10_000);
    const trimmedSearch = search?.trim() ?? '';

    const where = {
      salonId: salon.id,
      deletedAt: null,
      // Sandbox customers ARE included so salon owners see test customers
      // created during Playground sessions. Each row carries isSandbox for
      // optional visual marking on the frontend.
      ...(trimmedSearch
        ? {
            OR: [
              { name: { contains: trimmedSearch, mode: 'insensitive' as const } },
              { phone: { contains: trimmedSearch } },
              { email: { contains: trimmedSearch, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.customer.findMany({
        where,
        orderBy: { lastSeenAt: 'desc' },
        take,
        skip,
        include: {
          _count: { select: { bookings: true } },
        },
      }),
      this.prisma.customer.count({ where }),
    ]);

    const data = rows.map((c) => ({
      id: c.id,
      name: c.name,
      phone: c.phone,
      email: c.email,
      instagramId: c.instagramId,
      provider: c.provider,
      isSandbox: c.isSandbox,
      bookingCount: c._count.bookings,
      firstSeenAt: c.firstSeenAt,
      lastSeenAt: c.lastSeenAt,
    }));

    return {
      data,
      meta: {
        pagination: { total, offset: skip, limit: take },
      },
    };
  }
}

function clampInt(input: string | undefined, fallback: number, min: number, max: number): number {
  const n = input ? parseInt(input, 10) : NaN;
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
