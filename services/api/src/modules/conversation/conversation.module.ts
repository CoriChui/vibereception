import { Module } from '@nestjs/common';
import { AnthropicService } from './anthropic.service.js';
import { ConversationService } from './conversation.service.js';

@Module({
  providers: [AnthropicService, ConversationService],
  exports: [ConversationService],
})
export class ConversationModule {}
