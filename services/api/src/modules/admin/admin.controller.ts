import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Prisma, Subscription } from '@prisma/client';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { AdminGuard } from '../../auth/guards/admin.guard.js';
import { AdminUserRowDto } from './dto/admin-user-row.dto.js';

/** Subscription statuses that don't count as an active/paying plan. */
const INACTIVE_STATUSES = new Set(['canceled', 'unpaid', 'incomplete_expired', 'incomplete']);

function bestSubscriptionStatus(subscriptions: Subscription[]): string | null {
  if (subscriptions.length === 0) return null;
  const active = subscriptions.find((s) => !INACTIVE_STATUSES.has(s.status));
  return (active ?? subscriptions[0]).status;
}

function clampInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = value === undefined ? NaN : parseInt(value, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

@ApiTags('admin')
@Controller('admin')
export class AdminController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('users')
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'List users with onboarding progress, service count, and Instagram status (admin only)',
  })
  @ApiResponse({ status: 200, type: [AdminUserRowDto] })
  @ApiResponse({ status: 403 })
  async listUsers(
    @Query('search') search?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ): Promise<ApiResponseDto<AdminUserRowDto[]>> {
    const limit = clampInt(limitRaw, 100, 1, 200);
    const offset = clampInt(offsetRaw, 0, 0, Number.MAX_SAFE_INTEGER);

    const term = search?.trim();
    const where: Prisma.UserWhereInput = term
      ? {
          OR: [
            { email: { contains: term, mode: 'insensitive' } },
            { name: { contains: term, mode: 'insensitive' } },
            {
              salon: {
                instagramConnection: { instagramUsername: { contains: term, mode: 'insensitive' } },
              },
            },
          ],
        }
      : {};

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        include: {
          salon: {
            include: {
              instagramConnection: true,
              _count: { select: { services: true } },
            },
          },
          subscriptions: true,
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    const data: AdminUserRowDto[] = users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      hasSalon: u.salon !== null,
      instagramConnected: u.salon?.instagramConnection != null,
      instagramHandle: u.salon?.instagramConnection?.instagramUsername ?? null,
      onboardingComplete: u.onboardingCompletedAt !== null,
      onboardingStep: u.onboardingCurrentStep,
      serviceCount: u.salon?._count.services ?? 0,
      subscriptionStatus: bestSubscriptionStatus(u.subscriptions),
      role: u.role,
      createdAt: u.createdAt.toISOString(),
    }));

    return ApiResponseDto.paginated(data, total, offset, limit);
  }
}
