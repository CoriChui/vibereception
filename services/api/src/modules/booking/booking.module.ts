import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { BookingController } from './booking.controller.js';
import { BookingService } from './booking.service.js';
import { BookingProviderRegistry } from './providers/booking-provider.registry.js';

/*
 * BookingModule — multi-provider booking layer.
 *
 * Concrete adapter classes (Calendly, Google Calendar, Square, Apple CalDAV,
 * Built-in) are registered here. Each adapter implements BookingProvider and
 * is resolved at runtime through BookingProviderRegistry based on the salon's
 * activeBookingProvider field.
 *
 * NOTE: Concrete adapters are added in subsequent feature tasks. The module
 * starts with just the orchestrator + interface so the rest of the API
 * compiles cleanly. Each adapter task appends itself to the providers array.
 */

@Module({
  imports: [PrismaModule, ConfigModule],
  controllers: [BookingController],
  providers: [BookingService, BookingProviderRegistry],
  exports: [BookingService, BookingProviderRegistry],
})
export class BookingModule {}
