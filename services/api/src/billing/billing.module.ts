import { Module } from '@nestjs/common';
import { BillingService } from './billing.service.js';
import { BillingController } from './billing.controller.js';
import { MetaConversionsModule } from '../modules/meta/meta-conversions.module.js';
import { GA4Module } from '../modules/ga4/ga4.module.js';
import { GoogleAdsModule } from '../modules/google-ads/google-ads.module.js';

@Module({
  imports: [MetaConversionsModule, GA4Module, GoogleAdsModule],
  providers: [BillingService],
  controllers: [BillingController],
  exports: [BillingService],
})
export class BillingModule {}
