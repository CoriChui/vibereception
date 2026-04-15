import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import type { BookingProvider as BookingProviderEnum } from '@prisma/client';
import type { BookingProviderSlug } from '@receptionist/shared';
import type { AppConfig } from '../../../config/configuration.js';
import type { BookingProvider } from './booking-provider.interface.js';

/*
 * Provider registry — looks up an adapter by its BookingProvider enum value.
 *
 * Uses ModuleRef so individual provider classes can be lazily resolved
 * without each having to register themselves explicitly. Each adapter
 * registers itself in the BookingModule's providers array using its
 * own class as the token, and the registry maps the enum value to the
 * class for resolution.
 *
 * Enabled flag: the BOOKING_ENABLED_PROVIDERS env var controls which
 * providers can accept new OAuth connections or create bookings. Disabled
 * providers stay registered (read paths still work for history) but
 * `isEnabled()` returns false and callers must gate writes accordingly.
 */

type ProviderClass = new (...args: never[]) => BookingProvider;

@Injectable()
export class BookingProviderRegistry {
  private readonly logger = new Logger(BookingProviderRegistry.name);
  private readonly providers = new Map<BookingProviderEnum, ProviderClass>();
  private readonly enabledSlugs: Set<BookingProviderSlug>;

  constructor(
    private readonly moduleRef: ModuleRef,
    @Inject(ConfigService) configService: ConfigService<AppConfig, true>,
  ) {
    const enabled = configService.get('booking', { infer: true }).enabledProviders;
    this.enabledSlugs = new Set(enabled);
    this.logger.log(`Enabled booking providers: ${enabled.join(', ')}`);
  }

  register(provider: BookingProviderEnum, providerClass: ProviderClass): void {
    if (this.providers.has(provider)) {
      this.logger.warn(`Provider ${provider} is being re-registered`);
    }
    this.providers.set(provider, providerClass);
    this.logger.log(`Registered booking provider: ${provider}`);
  }

  /**
   * Resolve a provider adapter instance for a given enum value.
   * Returns the adapter even if the provider is disabled — reads of
   * historical data still need to format against the adapter. Callers
   * that do writes must check `isEnabled()` first.
   */
  resolve(provider: BookingProviderEnum): BookingProvider {
    const providerClass = this.providers.get(provider);
    if (!providerClass) {
      throw new Error(`No booking provider registered for ${provider}`);
    }
    return this.moduleRef.get(providerClass, { strict: false });
  }

  /** List all registered provider enum values, regardless of enabled flag. */
  list(): BookingProviderEnum[] {
    return Array.from(this.providers.keys());
  }

  has(provider: BookingProviderEnum): boolean {
    return this.providers.has(provider);
  }

  /** Is this provider slug in BOOKING_ENABLED_PROVIDERS? */
  isEnabled(provider: BookingProviderEnum): boolean {
    return this.enabledSlugs.has(provider as BookingProviderSlug);
  }

  /** Registered provider slugs that are also enabled by env config. */
  getEnabledProviders(): BookingProviderEnum[] {
    return this.list().filter((p) => this.isEnabled(p));
  }
}
