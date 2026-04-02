import { Module } from '@nestjs/common';
import { SubscriptionGuard } from '../../common/guards/subscription.guard.js';
import { SalonController } from './salon.controller.js';
import { SalonService } from './salon.service.js';

@Module({
  controllers: [SalonController],
  providers: [SalonService, SubscriptionGuard],
  exports: [SalonService],
})
export class SalonModule {}
