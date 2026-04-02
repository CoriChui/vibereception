import { Module } from '@nestjs/common';
import { SubscriptionGuard } from '../../common/guards/subscription.guard.js';
import { CalendlyService } from './calendly.service.js';
import { CalendlyController } from './calendly.controller.js';

@Module({
  controllers: [CalendlyController],
  providers: [CalendlyService, SubscriptionGuard],
  exports: [CalendlyService],
})
export class CalendlyModule {}
