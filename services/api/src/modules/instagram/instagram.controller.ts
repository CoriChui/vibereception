import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Logger,
  NotFoundException,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '@prisma/client';
import { ConversationChannel } from '@prisma/client';
import type { Response } from 'express';
import { ErrorCodes } from '@receptionist/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { SubscriptionGuard } from '../../common/guards/subscription.guard.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ConversationService } from '../conversation/conversation.service.js';
import { InstagramService } from './instagram.service.js';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration.js';

interface WebhookMessagingEntry {
  sender?: { id: string };
  recipient?: { id: string };
  message?: { mid?: string; text?: string };
}

interface WebhookEntry {
  messaging?: WebhookMessagingEntry[];
}

interface WebhookPayload {
  entry?: WebhookEntry[];
}

@ApiTags('instagram')
@Controller('instagram')
export class InstagramController {
  private readonly logger = new Logger(InstagramController.name);

  constructor(
    private readonly instagramService: InstagramService,
    private readonly conversationService: ConversationService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @Get('auth-url')
  @UseGuards(JwtAuthGuard, SubscriptionGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get Instagram OAuth URL for the current user salon' })
  async getAuthUrl(@CurrentUser() user: User) {
    const salon = await this.prisma.salon.findUnique({ where: { userId: user.id } });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const url = this.instagramService.getAuthUrl(salon.id);
    return ApiResponseDto.ok({ url });
  }

  @Get('status')
  @UseGuards(JwtAuthGuard, SubscriptionGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get Instagram connection status for the current user salon' })
  async getStatus(@CurrentUser() user: User) {
    const salon = await this.prisma.salon.findUnique({ where: { userId: user.id } });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const connection = await this.instagramService.getConnection(salon.id);
    return ApiResponseDto.ok({ connected: connection !== null, connection });
  }

  @Delete('disconnect')
  @UseGuards(JwtAuthGuard, SubscriptionGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disconnect Instagram for the current user salon' })
  async disconnect(@CurrentUser() user: User) {
    const salon = await this.prisma.salon.findUnique({ where: { userId: user.id } });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const connection = await this.instagramService.getConnection(salon.id);
    if (!connection) {
      throw new NotFoundException({
        errors: [
          { code: ErrorCodes.INSTAGRAM.CONNECTION_NOT_FOUND, message: 'Instagram not connected' },
        ],
      });
    }
    await this.instagramService.disconnect(salon.id);
    return ApiResponseDto.ok({ disconnected: true });
  }

  @Get('callback')
  @ApiOperation({ summary: 'OAuth callback from Meta (public)' })
  async handleCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
  ) {
    const frontendUrl = this.config.get('frontendUrl', { infer: true });
    try {
      await this.instagramService.handleCallback(code, state);
      res.redirect(`${frontendUrl}/settings/instagram?connected=true`);
    } catch (err) {
      this.logger.error('Instagram OAuth callback failed', err);
      res.redirect(`${frontendUrl}/settings/instagram?error=oauth_failed`);
    }
  }

  @Get('webhook')
  @ApiOperation({ summary: 'Webhook verification from Meta (public)' })
  verifyWebhook(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') verifyToken: string,
    @Query('hub.challenge') challenge: string,
    @Res() res: Response,
  ) {
    const expectedToken = this.config.get('instagram.verifyToken', { infer: true });
    if (mode === 'subscribe' && verifyToken === expectedToken) {
      res.send(challenge);
    } else {
      throw new ForbiddenException({
        errors: [
          {
            code: ErrorCodes.INSTAGRAM.WEBHOOK_VERIFICATION_FAILED,
            message: 'Webhook verification failed',
          },
        ],
      });
    }
  }

  // The webhook POST handler uses a minimal typed interface rather than `any`
  // because Meta's payload shape is complex; we only read the fields we need.
  @Post('webhook')
  @ApiOperation({ summary: 'Receive Instagram webhook events from Meta (public)' })
  receiveWebhook(@Body() body: WebhookPayload, @Res() res: Response) {
    res.status(200).send('EVENT_RECEIVED');

    const entries = body.entry ?? [];
    for (const entry of entries) {
      const messagingEvents = entry.messaging ?? [];
      for (const event of messagingEvents) {
        if (!event.message?.text || !event.sender?.id || !event.recipient?.id) {
          continue;
        }
        void (async () => {
          try {
            const connection = await this.instagramService.findConnectionByIgAccountId(
              event.recipient!.id,
            );
            if (!connection) {
              this.logger.warn(`Webhook: no connection for IG account ${event.recipient!.id}`);
              return;
            }
            const result = await this.conversationService.processInboundMessage({
              salonId: connection.salon.id,
              externalUserId: event.sender!.id,
              channel: ConversationChannel.INSTAGRAM,
              content: event.message!.text!,
              externalMessageId: event.message!.mid,
            });
            // Skip sending DM if handoff was triggered or conversation is already in HANDOFF
            // (the holding message is sent by triggerHandoff; staff handles replies in HANDOFF mode)
            if (result.assistantContent !== null) {
              await this.instagramService.sendMessage(
                connection.salon.id,
                event.sender!.id,
                result.assistantContent,
              );
            }
          } catch (err) {
            this.logger.error('Error processing Instagram webhook event', err);
          }
        })();
      }
    }
  }
}
