import { Module } from '@nestjs/common';
import { ConversationModule } from '../conversation/conversation.module.js';
import { SubscriptionGuard } from '../../common/guards/subscription.guard.js';
import { InstagramService } from './instagram.service.js';
import { InstagramController } from './instagram.controller.js';

@Module({
  imports: [ConversationModule],
  controllers: [InstagramController],
  providers: [InstagramService, SubscriptionGuard],
  exports: [InstagramService],
})
export class InstagramModule {}
