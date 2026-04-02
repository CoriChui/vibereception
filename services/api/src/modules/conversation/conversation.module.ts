import { Module } from '@nestjs/common';
import { CalendlyModule } from '../calendly/calendly.module.js';
import { AnthropicService } from './anthropic.service.js';
import { ConversationService } from './conversation.service.js';

@Module({
  imports: [CalendlyModule],
  providers: [AnthropicService, ConversationService],
  exports: [ConversationService],
})
export class ConversationModule {}
