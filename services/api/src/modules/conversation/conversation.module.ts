import { forwardRef, Module } from '@nestjs/common';
import { CalendlyModule } from '../calendly/calendly.module.js';
import { EmailModule } from '../email/email.module.js';
import { InstagramModule } from '../instagram/instagram.module.js';
import { LeadModule } from '../lead/lead.module.js';
import { AnthropicService } from './anthropic.service.js';
import { ConversationService } from './conversation.service.js';

@Module({
  imports: [CalendlyModule, LeadModule, EmailModule, forwardRef(() => InstagramModule)],
  providers: [AnthropicService, ConversationService],
  exports: [ConversationService],
})
export class ConversationModule {}
