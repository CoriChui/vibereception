import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ConversationChannel, type User } from '@prisma/client';
import { ErrorCodes } from '@receptionist/shared';
import type { Response } from 'express';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ConversationService } from './conversation.service.js';

/*
 * PlaygroundController — the "Try your AI" sandbox endpoint.
 *
 * Bypasses Meta's webhook delivery entirely so salon owners (and Meta app
 * reviewers during app review) can exercise the full AI + booking pipeline
 * by typing a message directly into the dashboard. The backend runs the
 * exact same ConversationService pipeline as a real Instagram webhook —
 * real Anthropic Claude call, real booking tools, real handoff detection —
 * but flagged with `isSandbox: true` so nothing spills into the real
 * dashboard metrics, conversations list, or calendar.
 *
 * POST /try streams the AI response as SSE events so the dashboard can
 * render tokens as they arrive.
 */

const SANDBOX_EXTERNAL_USER_ID = 'playground-tester';
const SANDBOX_EXTERNAL_USER_NAME = 'You (Playground)';
const MAX_TURNS = 3;
const MAX_VISIBLE = MAX_TURNS * 2; // user + assistant per turn

interface TryMessageBody {
  message: string;
}

@ApiTags('playground')
@Controller('playground')
export class PlaygroundController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly conversationService: ConversationService,
  ) {}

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

  /**
   * Trim the sandbox conversation to the last MAX_TURNS exchange turns and
   * return the trimmed message list. Keeps the context window bounded while
   * the Playground feels like a real multi-turn DM thread.
   */
  private async trimAndFetch(conversationId: string) {
    const allMsgs = await this.prisma.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, role: true, createdAt: true },
    });
    const visible = allMsgs.filter((m) => m.role === 'USER' || m.role === 'ASSISTANT');
    if (visible.length > MAX_VISIBLE) {
      const cutoff = visible[visible.length - MAX_VISIBLE].createdAt;
      await this.prisma.message.deleteMany({
        where: {
          conversationId,
          createdAt: { lt: cutoff },
        },
      });
    }

    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        messages: { orderBy: { createdAt: 'asc' } },
      },
    });

    return conversation?.messages ?? [];
  }

  @Get('history')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Load the current sandbox conversation for the authenticated user' })
  async history(@CurrentUser() user: User) {
    const salon = await this.getSalonForUser(user.id);

    const conversation = await this.prisma.conversation.findFirst({
      where: { salonId: salon.id, isSandbox: true },
      include: {
        messages: { orderBy: { createdAt: 'asc' } },
      },
    });

    return ApiResponseDto.ok({
      conversationId: conversation?.id ?? null,
      messages: conversation?.messages ?? [],
    });
  }

  @Post('try')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Send a test message through the AI pipeline (SSE stream)' })
  async tryMessage(@CurrentUser() user: User, @Body() body: TryMessageBody, @Res() res: Response) {
    const message = (body?.message ?? '').trim();
    if (!message) {
      throw new BadRequestException({
        errors: [
          {
            code: ErrorCodes.VALIDATION.INVALID_INPUT,
            message: 'message is required',
            field: 'message',
          },
        ],
      });
    }

    // SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const sendEvent = (type: string, payload: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
    };

    try {
      const salon = await this.getSalonForUser(user.id);

      // Pre-send cleanup for the sandbox conversation:
      // 1. Reset assignedTo back to AI so the AI processes the new message
      //    even if a previous escalate_to_human flipped it to HUMAN.
      // 2. Delete orphaned messages after the last assistant reply (from
      //    previous escalations or errored turns). Consecutive user
      //    messages without interleaved assistant replies break Claude's
      //    API validation.
      const sandboxConv = await this.prisma.conversation.findFirst({
        where: { salonId: salon.id, isSandbox: true },
        select: { id: true, status: true, assignedTo: true },
      });
      if (sandboxConv) {
        const lastAssistant = await this.prisma.message.findFirst({
          where: { conversationId: sandboxConv.id, role: 'ASSISTANT' },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true, content: true },
        });
        if (lastAssistant) {
          // Delete orphaned USER messages after the last assistant reply
          await this.prisma.message.deleteMany({
            where: {
              conversationId: sandboxConv.id,
              createdAt: { gt: lastAssistant.createdAt },
            },
          });

          // If the last assistant message is empty (e.g. from a handoff
          // tool_use where Claude returned no text), remove it too so the
          // conversation ends with a proper user→assistant pair. An empty
          // trailing assistant message can cause Anthropic API validation
          // errors on the next turn (orphaned tool_use without tool_result).
          if (!lastAssistant.content || lastAssistant.content.trim() === '') {
            await this.prisma.message.deleteMany({
              where: {
                conversationId: sandboxConv.id,
                createdAt: { gte: lastAssistant.createdAt },
              },
            });
          }
        } else {
          // No assistant messages at all — delete any orphaned user messages
          // from crashed previous requests to avoid consecutive user messages.
          await this.prisma.message.deleteMany({
            where: { conversationId: sandboxConv.id },
          });
        }
        if (sandboxConv.assignedTo === 'HUMAN') {
          await this.prisma.conversation.update({
            where: { id: sandboxConv.id },
            data: { assignedTo: 'AI', humanTakeoverAt: null },
          });
        }
      }

      // Track whether handoff was triggered so we can suppress streaming
      // text deltas — the holding message replaces whatever Claude said.
      let handoffSeen = false;

      const result = await this.conversationService.processInboundMessageStream({
        salonId: salon.id,
        externalUserId: SANDBOX_EXTERNAL_USER_ID,
        externalUserName: SANDBOX_EXTERNAL_USER_NAME,
        channel: ConversationChannel.INSTAGRAM,
        content: message,
        externalMessageId: `playground_${Date.now()}`,
        isSandbox: true,
        onTextDelta: (text) => {
          if (!handoffSeen) sendEvent('text_delta', { text });
        },
        onToolCall: (name) => {
          if (name === 'escalate_to_human') handoffSeen = true;
          sendEvent('tool_call', { name });
        },
      });

      // Trim old messages and fetch the updated thread
      const messages = await this.trimAndFetch(result.conversationId);

      sendEvent('done', {
        conversationId: result.conversationId,
        assistantMessage: result.assistantMessage,
        handedOff: result.handedOff,
        messages,
      });
    } catch (err) {
      sendEvent('error', {
        message: err instanceof Error ? err.message : 'Internal server error',
      });
    } finally {
      res.end();
    }
  }

  @Delete('reset')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Clear the sandbox conversation for the current salon' })
  async reset(@CurrentUser() user: User) {
    const salon = await this.getSalonForUser(user.id);

    // Delete ALL sandbox conversations for this salon (cascade takes care
    // of messages). Also delete any sandbox bookings + sandbox customers
    // that might have been created by the AI during Playground sessions —
    // same "wipe the whole sandbox universe" semantic.
    await this.prisma.$transaction([
      this.prisma.conversation.deleteMany({
        where: { salonId: salon.id, isSandbox: true },
      }),
      this.prisma.booking.deleteMany({
        where: { salonId: salon.id, isSandbox: true },
      }),
      this.prisma.customer.deleteMany({
        where: { salonId: salon.id, isSandbox: true },
      }),
    ]);

    return ApiResponseDto.ok({ reset: true });
  }
}
