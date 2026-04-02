import { Module } from '@nestjs/common';
import { SubscriptionGuard } from '../../common/guards/subscription.guard.js';
import { LeadController } from './lead.controller.js';
import { LeadService } from './lead.service.js';

@Module({
  controllers: [LeadController],
  providers: [LeadService, SubscriptionGuard],
  exports: [LeadService],
})
export class LeadModule {}
