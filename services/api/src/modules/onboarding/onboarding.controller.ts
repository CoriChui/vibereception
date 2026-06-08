import { BadRequestException, Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { User } from '@prisma/client';
import { UpdateOnboardingStateSchema, type UpdateOnboardingState } from '@receptionist/shared';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { extractClientIp } from '../../common/extract-client-ip.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { OnboardingService } from './onboarding.service.js';

/*
 * OnboardingController — server-persisted onboarding wizard state for
 * the current authenticated user. Both endpoints are JWT-guarded and
 * operate on the user injected by @CurrentUser.
 */

@ApiTags('onboarding')
@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly onboardingService: OnboardingService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get the current user onboarding state' })
  async getState(@CurrentUser() user: User) {
    const state = await this.onboardingService.getState(user.id);
    return ApiResponseDto.ok(state);
  }

  @Put()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Patch the current user onboarding state' })
  async updateState(
    @CurrentUser() user: User,
    @Body() body: UpdateOnboardingState,
    @Req() req: Request,
  ) {
    // Hand-roll Zod validation so we can share the schema exactly with
    // the frontend — the global class-validator pipe would need a DTO.
    const parsed = UpdateOnboardingStateSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errors: parsed.error.issues.map((issue) => ({
          code: 'VALIDATION.INVALID_INPUT',
          message: issue.message,
          field: issue.path.join('.') || undefined,
        })),
      });
    }
    // Pass client IP + user agent for Meta CAPI match quality on the
    // funnel events fired inside updateState.
    const state = await this.onboardingService.updateState(user.id, parsed.data, {
      clientIp: extractClientIp(req),
      userAgent: req.get('user-agent'),
    });
    return ApiResponseDto.ok(state);
  }
}
