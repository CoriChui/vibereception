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
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '@prisma/client';
import { ConversationChannel } from '@prisma/client';
import type { Request, Response } from 'express';
import { createHmac, randomUUID } from 'crypto';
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

interface WebhookAttachment {
  type?: string;
  payload?: { url?: string };
}

interface WebhookMessagingEntry {
  sender?: { id: string };
  recipient?: { id: string };
  message?: {
    mid?: string;
    text?: string;
    attachments?: WebhookAttachment[];
    /**
     * True when Meta is replaying an outbound message the salon's IG account
     * just sent (whether from our AI's send call, or the owner messaging
     * from their phone). Used to ingest outbound history without triggering
     * AI processing.
     */
    is_echo?: boolean;
  };
}

const VOICE_FALLBACK_MESSAGE =
  "Sorry, I couldn't hear your voice message — could you type it instead?";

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

  @Post('extract-profile')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Extract salon profile data from connected Instagram account' })
  async extractProfile(@CurrentUser() user: User) {
    const salon = await this.prisma.salon.findUnique({ where: { userId: user.id } });
    if (!salon) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
    const extracted = await this.instagramService.extractSalonProfile(salon.id);
    return ApiResponseDto.ok(extracted);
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
      res.redirect(`${frontendUrl}/dashboard/settings?connected=instagram`);
    } catch (err) {
      this.logger.error('Instagram OAuth callback failed', err);
      res.redirect(`${frontendUrl}/dashboard/settings?error=instagram_oauth_failed`);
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
        if (!event.sender?.id || !event.recipient?.id) continue;
        const hasText = typeof event.message?.text === 'string' && event.message.text.length > 0;
        const audioAttachment = event.message?.attachments?.find(
          (a) => a.type === 'audio' && typeof a.payload?.url === 'string',
        );
        if (!hasText && !audioAttachment) continue;

        // Echo events: Meta replays every message the salon's IG account
        // sends (whether from us or from the owner's phone). We persist them
        // as ASSISTANT-role messages so the AI has full context on the next
        // inbound reply. Dedupe against messages our own send already saved.
        if (event.message?.is_echo === true && hasText) {
          void (async () => {
            try {
              // sender = salon's IG account, recipient = customer
              const connection = await this.instagramService.findConnectionByIgAccountId(
                event.sender!.id,
              );
              if (!connection) return;
              await this.conversationService.recordOutboundEcho({
                salonId: connection.salon.id,
                externalUserId: event.recipient!.id,
                channel: ConversationChannel.INSTAGRAM,
                content: event.message!.text!,
                externalMessageId: event.message!.mid,
              });
            } catch (err) {
              this.logger.error('Error recording outbound echo', err);
            }
          })();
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

            // Loop guard: resolve the sender's profile up front. If the sender
            // is itself a salon connected to the platform, this is a bot-to-bot
            // thread (e.g. our outreach account DMing a customer salon). Both
            // accounts have AI auto-reply on, so replying would ping-pong
            // forever. Bail out entirely — no read receipt, no typing, no AI.
            const senderProfile = await this.instagramService.fetchUserProfile(
              connection.salon.id,
              event.sender!.id,
            );
            if (
              senderProfile.username &&
              (await this.instagramService.isConnectedAccountUsername(senderProfile.username))
            ) {
              this.logger.warn(
                `Loop guard: inbound from connected account @${senderProfile.username} → salon ${connection.salon.id}; skipping AI reply`,
              );
              return;
            }

            // Peek at the conversation's assignedTo state — when the salon
            // owner has taken over the thread, the AI won't respond, so
            // `typing_on` would mislead the customer into expecting a reply.
            const assignedTo = await this.conversationService.findAssignedTo(
              connection.salon.id,
              event.sender!.id,
              ConversationChannel.INSTAGRAM,
            );

            // mark_seen always fires — the customer's message was read regardless of mode.
            await this.instagramService.sendSenderAction(
              connection.salon.id,
              event.sender!.id,
              'mark_seen',
            );

            // typing_on only fires when AI is actually going to respond.
            if (assignedTo !== 'HUMAN') {
              await this.instagramService.sendSenderAction(
                connection.salon.id,
                event.sender!.id,
                'typing_on',
              );
            }

            let content: string;
            if (hasText) {
              content = event.message!.text!;
            } else {
              try {
                content = await this.instagramService.transcribeVoiceMessage(
                  connection.salon.id,
                  audioAttachment!.payload!.url!,
                );
              } catch (err) {
                this.logger.error('Voice message transcription failed', err);
                await this.instagramService.sendMessage(
                  connection.salon.id,
                  event.sender!.id,
                  VOICE_FALLBACK_MESSAGE,
                );
                return;
              }
              if (!content || content.trim().length === 0) {
                await this.instagramService.sendMessage(
                  connection.salon.id,
                  event.sender!.id,
                  VOICE_FALLBACK_MESSAGE,
                );
                return;
              }
            }

            const userName = senderProfile.name || senderProfile.username || undefined;
            const result = await this.conversationService.processInboundMessage({
              salonId: connection.salon.id,
              externalUserId: event.sender!.id,
              externalUserName: userName,
              channel: ConversationChannel.INSTAGRAM,
              content,
              externalMessageId: event.message!.mid,
            });
            // Skip sending the AI reply if escalate_to_human was triggered —
            // the holding DM ("A team member will be with you shortly…") was
            // already sent inline by the escalate tool handler, and staff
            // handles any follow-up. We always save the AI's closing text to
            // the conversation thread, so assistantContent is populated on
            // handoff too; the handedOff flag is the authoritative "skip
            // outbound delivery" signal.
            if (!result.handedOff && result.assistantContent !== null) {
              const { messageId: igMid } = await this.instagramService.sendMessage(
                connection.salon.id,
                event.sender!.id,
                result.assistantContent,
              );
              // Persist the IG message_id on the ASSISTANT row so the echo
              // webhook (Meta replays every outbound) can dedupe against it
              // instead of inserting a duplicate.
              if (igMid && result.assistantMessageId) {
                await this.prisma.message
                  .update({
                    where: { id: result.assistantMessageId },
                    data: { externalMessageId: igMid },
                  })
                  .catch((err) =>
                    this.logger.warn(
                      `Failed to persist IG message_id for echo dedup: ${String(err)}`,
                    ),
                  );
              }
            }
          } catch (err) {
            this.logger.error('Error processing Instagram webhook event', err);
          }
        })();
      }
    }
  }

  /**
   * Meta Data Deletion Callback.
   *
   * When a user removes our app from their Instagram settings, Meta sends a
   * POST request with a `signed_request` parameter. We verify the signature,
   * extract the user_id, find the associated salon, delete all related data
   * in a transaction, and return a confirmation URL + code per Meta's spec.
   *
   * This endpoint is PUBLIC — Meta calls it server-to-server, no JWT.
   */
  @Post('deauthorize')
  @ApiOperation({ summary: 'Meta data deletion callback (public)' })
  async handleDeauthorize(@Body() body: { signed_request?: string }) {
    const signedRequest = body.signed_request;
    if (!signedRequest) {
      throw new UnauthorizedException({
        errors: [{ code: 'MISSING_SIGNED_REQUEST', message: 'signed_request is required' }],
      });
    }

    // Parse the signed_request: two base64url-encoded parts separated by "."
    const [encodedSig, encodedPayload] = signedRequest.split('.');
    if (!encodedSig || !encodedPayload) {
      throw new UnauthorizedException({
        errors: [{ code: 'INVALID_SIGNED_REQUEST', message: 'Malformed signed_request' }],
      });
    }

    const appSecret = this.config.get('instagram.appSecret', { infer: true });

    // Verify HMAC-SHA256 signature
    const expectedSig = createHmac('sha256', appSecret).update(encodedPayload).digest();
    const actualSig = Buffer.from(encodedSig, 'base64url');

    if (expectedSig.length !== actualSig.length || !expectedSig.equals(actualSig)) {
      this.logger.warn('Deauthorize callback: signature verification failed');
      throw new UnauthorizedException({
        errors: [{ code: 'INVALID_SIGNATURE', message: 'Signature verification failed' }],
      });
    }

    // Decode the payload
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf-8')) as {
      user_id?: string;
      algorithm?: string;
    };

    const igUserId = payload.user_id;
    if (!igUserId) {
      this.logger.warn('Deauthorize callback: no user_id in payload');
      throw new UnauthorizedException({
        errors: [{ code: 'MISSING_USER_ID', message: 'No user_id in signed_request payload' }],
      });
    }

    // Find the Instagram connection by the IG account ID
    const connection = await this.instagramService.findConnectionByIgAccountId(igUserId);
    if (!connection) {
      this.logger.warn(
        `Deauthorize callback: no connection found for IG user ${igUserId}. Data may already be deleted.`,
      );
      // Return a valid response even if no connection found — Meta expects 200
      const confirmationCode = randomUUID();
      const frontendUrl = this.config.get('frontendUrl', { infer: true });
      return {
        url: `${frontendUrl}/data-deletion?confirmation=${confirmationCode}`,
        confirmation_code: confirmationCode,
      };
    }

    const salonId = connection.salonId;
    const confirmationCode = randomUUID();

    // Delete all associated data in a transaction
    await this.prisma.$transaction(async (tx) => {
      // 1. Delete messages (via conversations)
      const conversations = await tx.conversation.findMany({
        where: { salonId },
        select: { id: true },
      });
      const conversationIds = conversations.map((c) => c.id);

      if (conversationIds.length > 0) {
        await tx.message.deleteMany({ where: { conversationId: { in: conversationIds } } });
      }

      // 2. Delete conversations
      await tx.conversation.deleteMany({ where: { salonId } });

      // 3. Delete bookings
      await tx.booking.deleteMany({ where: { salonId } });

      // 4. Delete customers
      await tx.customer.deleteMany({ where: { salonId } });

      // 5. Delete leads
      await tx.lead.deleteMany({ where: { salonId } });

      // 6. Delete the Instagram connection
      await tx.instagramConnection.delete({ where: { salonId } });
    });

    this.logger.log(
      `Deauthorize: deleted all data for salon ${salonId} (IG user ${igUserId}). Confirmation: ${confirmationCode}`,
    );

    const frontendUrl = this.config.get('frontendUrl', { infer: true });
    return {
      url: `${frontendUrl}/data-deletion?confirmation=${confirmationCode}`,
      confirmation_code: confirmationCode,
    };
  }
}
