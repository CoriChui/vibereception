import { Module } from '@nestjs/common';
import { CalendlyService } from './calendly.service.js';
import { CalendlyController } from './calendly.controller.js';

@Module({
  controllers: [CalendlyController],
  providers: [CalendlyService],
  exports: [CalendlyService],
})
export class CalendlyModule {}
