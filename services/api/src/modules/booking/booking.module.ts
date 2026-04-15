import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { LeadModule } from '../lead/lead.module.js';
import { StaffModule } from '../staff/staff.module.js';
import { BookingController } from './booking.controller.js';
import { BookingService } from './booking.service.js';
import { CustomersController } from './customers.controller.js';
import { ImportJobRunner } from './import/import-job-runner.service.js';
import { ExtractorService } from './import/extractor.service.js';
import { ImageNormalizerService } from './import/normalizers/image.normalizer.js';
import { SmartImportService } from './import/smart-import.service.js';
import { SmartImportController } from './import/smart-import.controller.js';
import { AppleCalendarBookingProvider } from './providers/apple-calendar.provider.js';
import { BuiltInBookingProvider } from './providers/built-in.provider.js';
import { CalendlyBookingProvider } from './providers/calendly.provider.js';
import { GoogleCalendarBookingProvider } from './providers/google-calendar.provider.js';
import { SquareBookingProvider } from './providers/square.provider.js';
import { BookingProviderRegistry } from './providers/booking-provider.registry.js';
import { WatchChannelRenewalService } from './watch-channel-renewal.service.js';

/*
 * BookingModule — multi-provider booking layer.
 *
 * Concrete adapter classes (Calendly, Google Calendar, Square, Apple CalDAV,
 * Built-in) are registered here. Each adapter implements BookingProvider and
 * is resolved at runtime through BookingProviderRegistry based on the salon's
 * activeBookingProvider field.
 *
 * The ImportJobRunner is a long-running background service that polls the
 * import_jobs table every 5 seconds and dispatches jobs to adapter-registered
 * handlers (for historical imports) or Smart Import handlers (for file uploads).
 *
 * NOTE: Concrete adapters are added in subsequent feature tasks. The module
 * starts with just the orchestrator + interface so the rest of the API
 * compiles cleanly. Each adapter task appends itself to the providers array.
 */

@Module({
  imports: [PrismaModule, ConfigModule, StaffModule, LeadModule],
  controllers: [BookingController, SmartImportController, CustomersController],
  providers: [
    BookingService,
    BookingProviderRegistry,
    ImportJobRunner,
    ExtractorService,
    ImageNormalizerService,
    SmartImportService,
    BuiltInBookingProvider,
    CalendlyBookingProvider,
    GoogleCalendarBookingProvider,
    SquareBookingProvider,
    AppleCalendarBookingProvider,
    WatchChannelRenewalService,
  ],
  exports: [BookingService, BookingProviderRegistry, ImportJobRunner, SmartImportService],
})
export class BookingModule {}
