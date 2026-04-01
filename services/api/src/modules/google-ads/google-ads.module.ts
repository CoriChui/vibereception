import { Module } from '@nestjs/common';
import { GoogleAdsService } from './google-ads.service.js';

@Module({
  providers: [GoogleAdsService],
  exports: [GoogleAdsService],
})
export class GoogleAdsModule {}
