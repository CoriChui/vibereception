import {
  Controller,
  Delete,
  Get,
  Logger,
  NotFoundException,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '@prisma/client';
import type { Response } from 'express';
import { ErrorCodes } from '@receptionist/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { SubscriptionGuard } from '../../common/guards/subscription.guard.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { AppConfig } from '../../config/configuration.js';
import { CalendlyService } from './calendly.service.js';

@ApiTags('calendly')
@Controller('calendly')
export class CalendlyController {
  private readonly logger = new Logger(CalendlyController.name);

  constructor(
    private readonly calendlyService: CalendlyService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @Get('auth-url')
  @UseGuards(JwtAuthGuard, SubscriptionGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get Calendly OAuth URL for the current user salon' })
  async getAuthUrl(@CurrentUser() user: User) {
    const salon = await this.prisma.salon.findUnique({ where: { userId: user.id } });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const url = this.calendlyService.getAuthUrl(salon.id);
    return ApiResponseDto.ok({ url });
  }

  @Get('status')
  @UseGuards(JwtAuthGuard, SubscriptionGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get Calendly connection status for the current user salon' })
  async getStatus(@CurrentUser() user: User) {
    const salon = await this.prisma.salon.findUnique({ where: { userId: user.id } });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const connection = await this.calendlyService.getConnection(salon.id);
    return ApiResponseDto.ok({ connected: connection !== null, connection });
  }

  @Delete('disconnect')
  @UseGuards(JwtAuthGuard, SubscriptionGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disconnect Calendly for the current user salon' })
  async disconnect(@CurrentUser() user: User) {
    const salon = await this.prisma.salon.findUnique({ where: { userId: user.id } });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const connection = await this.calendlyService.getConnection(salon.id);
    if (!connection) {
      throw new NotFoundException({
        errors: [
          {
            code: ErrorCodes.CALENDLY.CONNECTION_NOT_FOUND,
            message: 'Calendly not connected',
          },
        ],
      });
    }
    await this.calendlyService.disconnect(salon.id);
    return ApiResponseDto.ok({ disconnected: true });
  }

  @Get('callback')
  @ApiOperation({ summary: 'OAuth callback from Calendly (public)' })
  async handleCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    const frontendUrl = this.config.get('frontendUrl', { infer: true });

    if (error) {
      this.logger.warn(`Calendly OAuth denied: ${error}`);
      return res.redirect(`${frontendUrl}/settings/calendly?error=oauth_denied`);
    }

    if (!code || !state) {
      this.logger.warn('Calendly callback missing code or state');
      return res.redirect(`${frontendUrl}/settings/calendly?error=oauth_failed`);
    }

    try {
      await this.calendlyService.handleCallback(code, state);
      res.redirect(`${frontendUrl}/settings/calendly?connected=true`);
    } catch (err) {
      this.logger.error('Calendly OAuth callback failed', err);
      res.redirect(`${frontendUrl}/settings/calendly?error=oauth_failed`);
    }
  }
}
