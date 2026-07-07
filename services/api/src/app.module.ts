import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module.js';
import { HealthModule } from './health/health.module.js';
import { UsersModule } from './users/users.module.js';
import { AuthModule } from './auth/auth.module.js';
import { BillingModule } from './billing/billing.module.js';
import { SalonModule } from './modules/salon/salon.module.js';
import { ConversationModule } from './modules/conversation/conversation.module.js';
import { InstagramModule } from './modules/instagram/instagram.module.js';
import { BookingModule } from './modules/booking/booking.module.js';
import { LeadModule } from './modules/lead/lead.module.js';
import { OnboardingModule } from './modules/onboarding/onboarding.module.js';
import { StaffModule } from './modules/staff/staff.module.js';
import { InsightsModule } from './modules/insights/insights.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { configuration } from './config/configuration.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),
    ScheduleModule.forRoot(),
    PrismaModule,
    HealthModule,
    UsersModule,
    AuthModule,
    BillingModule,
    SalonModule,
    ConversationModule,
    InstagramModule,
    BookingModule,
    LeadModule,
    OnboardingModule,
    StaffModule,
    InsightsModule,
    AdminModule,
  ],
})
export class AppModule {}
