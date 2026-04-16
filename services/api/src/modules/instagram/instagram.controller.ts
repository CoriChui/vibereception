import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  forwardRef,
  Get,
  Inject,
  Logger,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '@prisma/client';
import { ConversationChannel } from '@prisma/client';
import type { Request, Response } from 'express';
import { ErrorCodes } from '@receptionist/shared';
import { AuthService } from '../../auth/auth.service.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { extractClientIp } from '../../common/extract-client-ip.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ConversationService } from '../conversation/conversation.service.js';
import { InstagramService } from './instagram.service.js';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration.js';

const AUTH_COOKIE_NAME = 'receptionist_token';

function authCookieOptions(isProduction: boolean) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax' as const,
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    path: '/',
    ...(isProduction && { domain: '.vibereception.com' }),
  };
}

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
    @Inject(forwardRef(() => ConversationService))
    private readonly conversationService: ConversationService,
    @Inject(forwardRef(() => AuthService))
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @Get('auth-url')
  @UseGuards(JwtAuthGuard)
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
  @UseGuards(JwtAuthGuard)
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
  @UseGuards(JwtAuthGuard)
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
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const frontendUrl = this.config.get('frontendUrl', { infer: true });
    const isProduction = process.env.NODE_ENV === 'production';

    // The state parameter encodes the flow type:
    // - "auth:<csrf>" → sign-in flow (creates or signs in a User via Instagram OAuth)
    // - "<salonId>"   → connect-account flow (links IG to existing logged-in user's salon)
    if (state.startsWith('auth:')) {
      try {
        const result = await this.authService.signInWithInstagram(code, {
          clientIp: extractClientIp(req),
          userAgent: req.get('user-agent'),
        });
        res.cookie(AUTH_COOKIE_NAME, result.token, authCookieOptions(isProduction));
        const target = result.isNewUser ? '/onboarding' : '/dashboard';
        res.redirect(`${frontendUrl}${target}`);
      } catch (err) {
        this.logger.error('Instagram OAuth sign-in failed', err);
        res.redirect(`${frontendUrl}/login?error=instagram_auth_failed`);
      }
      return;
    }

    // Default: connect-account flow (existing behavior — state is the salonId)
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
            // Skip sending the AI reply if handoff was triggered — the
            // holding DM ("A team member will be with you shortly…") is
            // already sent by triggerHandoff, and staff handles any
            // follow-up in HANDOFF mode. We now always save the AI's
            // closing text to the conversation thread, so assistantContent
            // is populated on handoff too; the handedOff flag is the
            // authoritative "skip outbound delivery" signal.
            if (!result.handedOff && result.assistantContent !== null) {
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
