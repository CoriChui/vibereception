import { Controller, Get, NotFoundException, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { SalonService } from '../salon/salon.service.js';
import { InsightsService } from './insights.service.js';

@ApiTags('insights')
@Controller('salon/insights')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class InsightsController {
  constructor(
    private readonly insightsService: InsightsService,
    private readonly salonService: SalonService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Get salon insights and analytics for the current month' })
  async getInsights(@CurrentUser() user: User) {
    const salon = await this.salonService.findByUserId(user.id);
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }

    const insights = await this.insightsService.getInsights(salon.id);
    return ApiResponseDto.ok(insights);
  }

  @Get('home-summary')
  @ApiOperation({ summary: 'Get today + this-week stats and the needs-you list for the Home page' })
  async getHomeSummary(@CurrentUser() user: User) {
    const salon = await this.salonService.findByUserId(user.id);
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }

    const summary = await this.insightsService.getHomeSummary(salon.id);
    return ApiResponseDto.ok(summary);
  }

  @Get('recommendations')
  @ApiOperation({
    summary: 'Get the AI/rules-based recommendations list for the Home page side panel',
  })
  async getRecommendations(@CurrentUser() user: User) {
    const salon = await this.salonService.findByUserId(user.id);
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }

    const result = await this.insightsService.getRecommendations(salon.id);
    return ApiResponseDto.ok(result);
  }
}
