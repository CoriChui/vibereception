import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '@prisma/client';
import { IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ConversationStatus, ErrorCodes } from '@receptionist/shared';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { ApiResponseDto } from '../../common/dto/api-response.dto.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ConversationService } from './conversation.service.js';

class ListConversationsQueryDto {
  @IsOptional()
  @IsEnum(ConversationStatus)
  status?: (typeof ConversationStatus)[keyof typeof ConversationStatus];

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

class TriggerHandoffDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}

class SendManualReplyDto {
  @IsString()
  @IsNotEmpty()
  content!: string;
}

class ResolveHandoffDto {
  @IsEnum(['return_to_ai', 'close'])
  action!: 'return_to_ai' | 'close';
}

@ApiTags('conversations')
@Controller('salons/:salonId/conversations')
// Subscription gating happens at the AI processing layer (conversation.service.ts),
// not at the read/write API level — users need to view their dashboard during onboarding.
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class ConversationController {
  constructor(
    private readonly conversationService: ConversationService,
    private readonly prisma: PrismaService,
  ) {}

  private async verifySalonOwnership(salonId: string, userId: string): Promise<void> {
    const salon = await this.prisma.salon.findUnique({ where: { id: salonId } });
    if (!salon || salon.userId !== userId) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
      });
    }
  }

  @Get()
  @ApiOperation({ summary: 'List conversations for a salon' })
  async listConversations(
    @Param('salonId') salonId: string,
    @Query() query: ListConversationsQueryDto,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user.id);

    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;

    const result = await this.conversationService.findConversationsBySalon(salonId, {
      status: query.status,
      search: query.search,
      limit,
      offset,
    });

    // findConversationsBySalon with params always returns { conversations, total }
    const { conversations, total } = result as { conversations: unknown[]; total: number };

    return ApiResponseDto.paginated(conversations, total, offset, limit);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a conversation with messages' })
  async getConversation(
    @Param('salonId') salonId: string,
    @Param('id') id: string,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user.id);
    const conversation = await this.conversationService.findConversationById(id, salonId);
    return ApiResponseDto.ok(conversation);
  }

  @Post(':id/handoff')
  @ApiOperation({ summary: 'Trigger manual handoff for a conversation' })
  async triggerHandoff(
    @Param('salonId') salonId: string,
    @Param('id') id: string,
    @Body() dto: TriggerHandoffDto,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user.id);
    const updatedConversation = await this.conversationService.triggerHandoff(
      id,
      salonId,
      dto.reason,
    );
    return ApiResponseDto.ok(updatedConversation);
  }

  @Post(':id/take-over')
  @ApiOperation({ summary: 'Owner takes over the conversation; AI goes silent' })
  async takeOver(
    @Param('salonId') salonId: string,
    @Param('id') id: string,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user.id);
    const updated = await this.conversationService.takeOver(id, salonId);
    return ApiResponseDto.ok(updated);
  }

  @Post(':id/hand-back-to-ai')
  @ApiOperation({ summary: 'Owner hands the conversation back to AI' })
  async handBackToAi(
    @Param('salonId') salonId: string,
    @Param('id') id: string,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user.id);
    const updated = await this.conversationService.handBackToAi(id, salonId);
    return ApiResponseDto.ok(updated);
  }

  @Post(':id/messages/:messageId/resolve-review')
  @ApiOperation({ summary: 'Mark a flagged message as reviewed (no-op if already resolved)' })
  async resolveReview(
    @Param('salonId') salonId: string,
    @Param('id') _id: string,
    @Param('messageId') messageId: string,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user.id);
    await this.conversationService.resolveReview(messageId, user.id);
    return ApiResponseDto.ok({ resolved: true });
  }

  @Post(':id/reply')
  @ApiOperation({ summary: 'Send a manual staff reply in a conversation' })
  async sendManualReply(
    @Param('salonId') salonId: string,
    @Param('id') id: string,
    @Body() dto: SendManualReplyDto,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user.id);
    const message = await this.conversationService.sendManualReply(id, salonId, dto.content);
    return ApiResponseDto.ok(message);
  }

  @Post(':id/resolve')
  @ApiOperation({ summary: 'Resolve a handoff by returning to AI or closing' })
  async resolveHandoff(
    @Param('salonId') salonId: string,
    @Param('id') id: string,
    @Body() dto: ResolveHandoffDto,
    @CurrentUser() user: User,
  ) {
    await this.verifySalonOwnership(salonId, user.id);
    const updatedConversation = await this.conversationService.resolveHandoff(
      id,
      salonId,
      dto.action,
    );
    return ApiResponseDto.ok(updatedConversation);
  }
}
