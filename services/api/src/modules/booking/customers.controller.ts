import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Prisma, User } from '@prisma/client';
import { ErrorCodes, UpdateCustomerRequestSchema } from '@receptionist/shared';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/*
 * CustomersController — surfaces the unified Customer table to the
 * dashboard. Customers are populated by the booking adapters' historical
 * imports, the Smart Import pipeline, and live AI bookings via
 * BuiltInBookingProvider.upsertCustomer.
 *
 * Endpoints:
 *   GET  /customers        — paginated list with name/phone/email search
 *   GET  /customers/:id    — detail view: full row + bookings + conversations + stats
 *   PATCH /customers/:id   — dashboard-edited notes + tags (merged into attributes)
 *
 * All endpoints are salon-scoped via JWT. Cross-salon access is rejected
 * as 404 so we never leak the existence of another salon's data.
 *
 * Sandbox customers (isSandbox=true) ARE returned in the list alongside
 * real customers so salon owners can see test rows created during
 * Playground sessions; the frontend renders them with a SANDBOX badge.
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

  /*
   * GET /customers/:id — detail payload used by the customer detail page.
   *
   * Returns the full Customer row plus:
   *   - bookings: every booking (all statuses, startTime DESC) with staff
   *     snapshot and the service price at display time (from SalonService).
   *     price is nullable because the service row may have been deleted
   *     after the booking; lifetime-value math falls back to 0 in that
   *     case so we never leak a "$NaN".
   *   - conversations: threads this customer participated in, joined by
   *     instagramId↔externalUserId (channel = INSTAGRAM today). We keep
   *     the channel column open so future channels slot in without a
   *     schema change.
   *   - stats: pre-rolled counts/sums so the frontend can derive the
   *     NEW / REGULAR / VIP / DORMANT segment without a second round trip.
   *
   * Cross-salon access → 404 (same response as "doesn't exist") so the
   * endpoint doesn't leak salon ownership.
   */
  @Get(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get a customer detail bundle' })
  async getOne(@CurrentUser() user: User, @Param('id') id: string) {
    const salon = await this.getSalonForUser(user.id);

    const customer = await this.prisma.customer.findFirst({
      where: { id, salonId: salon.id, deletedAt: null },
    });
    if (!customer) {
      throw new NotFoundException({
        errors: [{ code: 'CUSTOMER.NOT_FOUND', message: 'Customer not found' }],
      });
    }

    const bookingRows = await this.prisma.booking.findMany({
      where: { customerId: customer.id, deletedAt: null },
      orderBy: { startTime: 'desc' },
      include: {
        service: { select: { price: true } },
      },
    });

    const bookings = bookingRows.map((b) => {
      // SalonService.price is a Prisma Decimal — convert via toString so we
      // don't lose precision to float. priceCents is the canonical amount
      // used everywhere in the app.
      const priceCents = b.service?.price
        ? Math.round(Number(b.service.price.toString()) * 100)
        : null;
      return {
        id: b.id,
        serviceName: b.serviceName,
        durationMinutes: b.durationMinutes,
        startTime: b.startTime.toISOString(),
        endTime: b.endTime.toISOString(),
        status: b.status,
        provider: b.provider,
        createdVia: b.createdVia,
        staffMemberId: b.staffMemberId,
        staffMemberName: b.staffMemberName,
        priceCents,
        isSandbox: b.isSandbox,
      };
    });

    // Conversations are joined by (salonId, externalUserId, channel). We
    // currently only have instagramId on Customer; when other channels land
    // (SMS, WhatsApp) this lookup extends to those fields without breaking.
    let conversations: Array<{
      id: string;
      channel: string;
      status: string;
      assignedTo: string;
      lastContactAt: string;
      messageCount: number;
      lastMessageSnippet: string | null;
      isSandbox: boolean;
    }> = [];
    if (customer.instagramId) {
      const convRows = await this.prisma.conversation.findMany({
        where: {
          salonId: salon.id,
          externalUserId: customer.instagramId,
          channel: 'INSTAGRAM',
        },
        orderBy: { updatedAt: 'desc' },
        include: {
          _count: { select: { messages: true } },
          messages: {
            take: 1,
            orderBy: { createdAt: 'desc' },
            select: { content: true, createdAt: true },
          },
        },
      });
      conversations = convRows.map((c) => ({
        id: c.id,
        channel: c.channel,
        status: c.status,
        assignedTo: c.assignedTo,
        // Conversation.updatedAt stands in for lastContactAt — it ticks
        // every time a new message lands (the message write bumps the
        // parent via Prisma's @updatedAt).
        lastContactAt: c.updatedAt.toISOString(),
        messageCount: c._count.messages,
        lastMessageSnippet: c.messages[0]?.content ?? null,
        isSandbox: c.isSandbox,
      }));
    }

    // Lifetime value = sum over non-cancelled/no-show bookings of
    // priceCents. We deliberately include COMPLETED + CONFIRMED + PENDING
    // so the dashboard shows realised + booked revenue; CANCELLED and
    // NO_SHOW are excluded because the salon didn't earn on those.
    const revenueStatuses = new Set(['PENDING', 'CONFIRMED', 'COMPLETED']);
    const lifetimeValueCents = bookings.reduce((sum, b) => {
      if (!revenueStatuses.has(b.status)) return sum;
      return sum + (b.priceCents ?? 0);
    }, 0);

    const now = Date.now();
    const stats = {
      lifetimeBookingCount: bookings.length,
      lifetimeValueCents,
      firstSeenAt: customer.firstSeenAt.toISOString(),
      lastSeenAt: customer.lastSeenAt.toISOString(),
      upcomingCount: bookings.filter(
        (b) =>
          new Date(b.startTime).getTime() > now &&
          (b.status === 'PENDING' || b.status === 'CONFIRMED'),
      ).length,
      cancelledCount: bookings.filter((b) => b.status === 'CANCELLED').length,
      noShowCount: bookings.filter((b) => b.status === 'NO_SHOW').length,
    };

    return {
      data: {
        customer: {
          ...customer,
          firstSeenAt: customer.firstSeenAt.toISOString(),
          lastSeenAt: customer.lastSeenAt.toISOString(),
          createdAt: customer.createdAt.toISOString(),
          updatedAt: customer.updatedAt.toISOString(),
        },
        bookings,
        conversations,
        stats,
      },
    };
  }

  /*
   * PATCH /customers/:id — dashboard-only edit for notes + tags.
   *
   * notes/tags live inside the JSON attributes column so we don't have to
   * migrate the schema for each new soft field. We MERGE into the
   * existing attributes blob rather than overwriting so unrelated keys
   * (e.g. dedupe breadcrumbs written by the import pipeline) survive.
   */
  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update customer notes / tags' })
  async update(@CurrentUser() user: User, @Param('id') id: string, @Body() body: unknown) {
    const salon = await this.getSalonForUser(user.id);
    const parsed = UpdateCustomerRequestSchema.parse(body);

    const existing = await this.prisma.customer.findFirst({
      where: { id, salonId: salon.id, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundException({
        errors: [{ code: 'CUSTOMER.NOT_FOUND', message: 'Customer not found' }],
      });
    }

    const prevAttrs: Record<string, unknown> =
      existing.attributes &&
      typeof existing.attributes === 'object' &&
      !Array.isArray(existing.attributes)
        ? (existing.attributes as Record<string, unknown>)
        : {};
    const nextAttrs: Record<string, unknown> = { ...prevAttrs };
    if (parsed.notes !== undefined) nextAttrs.notes = parsed.notes;
    if (parsed.tags !== undefined) nextAttrs.tags = parsed.tags;

    const updated = await this.prisma.customer.update({
      where: { id: existing.id },
      data: { attributes: nextAttrs as Prisma.InputJsonValue },
    });

    return {
      data: {
        id: updated.id,
        attributes: updated.attributes,
      },
    };
  }
}

function clampInt(input: string | undefined, fallback: number, min: number, max: number): number {
  const n = input ? parseInt(input, 10) : NaN;
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
