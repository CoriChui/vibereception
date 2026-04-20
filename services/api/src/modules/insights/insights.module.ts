import { Module } from '@nestjs/common';
import { SalonModule } from '../salon/salon.module.js';
import { InsightsController } from './insights.controller.js';
import { InsightsService } from './insights.service.js';

@Module({
  imports: [SalonModule],
  controllers: [InsightsController],
  providers: [InsightsService],
})
export class InsightsModule {}
