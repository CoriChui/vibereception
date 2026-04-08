import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { ConversationModule } from '../conversation/conversation.module.js';
import { SubscriptionGuard } from '../../common/guards/subscription.guard.js';
import { InstagramService } from './instagram.service.js';
import { InstagramController } from './instagram.controller.js';

@Module({
  imports: [forwardRef(() => ConversationModule), forwardRef(() => AuthModule)],
  controllers: [InstagramController],
  providers: [InstagramService, SubscriptionGuard],
  exports: [InstagramService],
})
export class InstagramModule {}
