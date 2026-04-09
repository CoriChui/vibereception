import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service.js';
import { GoogleCalendarBookingProvider } from './providers/google-calendar.provider.js';

/**
 * Renews Google Calendar watch channels before they expire.
 *
 * Google Calendar watch channels have a 7-day TTL. This job runs every
 * 6 hours and re-registers any channel that will expire within the next
 * 24 hours, as well as any connection that has no watch channel at all
 * (e.g. if the initial registration failed during OAuth connect).
 */
@Injectable()
export class WatchChannelRenewalService {
  private readonly logger = new Logger(WatchChannelRenewalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly googleProvider: GoogleCalendarBookingProvider,
  ) {}

  @Cron(CronExpression.EVERY_6_HOURS)
  async renewExpiringChannels(): Promise<void> {
    this.logger.log('Checking for expiring Google Calendar watch channels...');

    const connections = await this.prisma.bookingConnection.findMany({
      where: {
        provider: 'GOOGLE_CALENDAR',
        status: 'ACTIVE',
      },
      select: {
        id: true,
        salonId: true,
        config: true,
      },
    });

    const now = Date.now();
    const renewalWindow = 24 * 60 * 60 * 1000; // 24 hours before expiry
    let renewed = 0;

    for (const conn of connections) {
      const config = conn.config as Record<string, unknown> | null;
      const expiration = config?.watchExpiration as number | undefined;

      if (!expiration) {
        this.logger.log(`Connection ${conn.id} has no watch channel — registering`);
        try {
          await this.googleProvider.registerWatchChannel(conn.salonId);
          renewed++;
        } catch (err) {
          this.logger.error(
            `Failed to register watch channel for salon ${conn.salonId}: ${(err as Error).message}`,
          );
        }
        continue;
      }

      if (expiration - now < renewalWindow) {
        this.logger.log(
          `Watch channel for salon ${conn.salonId} expires in ${Math.round((expiration - now) / 3600000)}h — renewing`,
        );
        try {
          await this.googleProvider.registerWatchChannel(conn.salonId);
          renewed++;
        } catch (err) {
          this.logger.error(
            `Failed to renew watch channel for salon ${conn.salonId}: ${(err as Error).message}`,
          );
        }
      }
    }

    this.logger.log(
      `Watch channel renewal complete: ${renewed} renewed out of ${connections.length} connections`,
    );
  }
}
