import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { BookingProvider as BookingProviderEnum } from '@prisma/client';
import type { BookingProvider } from './booking-provider.interface.js';

/*
 * Provider registry — looks up an adapter by its BookingProvider enum value.
 *
 * Uses ModuleRef so individual provider classes can be lazily resolved
 * without each having to register themselves explicitly. Each adapter
 * registers itself in the BookingModule's providers array using its
 * own class as the token, and the registry maps the enum value to the
 * class for resolution.
 */

type ProviderClass = new (...args: never[]) => BookingProvider;

@Injectable()
export class BookingProviderRegistry {
  private readonly logger = new Logger(BookingProviderRegistry.name);
  private readonly providers = new Map<BookingProviderEnum, ProviderClass>();

  constructor(private readonly moduleRef: ModuleRef) {}

  register(provider: BookingProviderEnum, providerClass: ProviderClass): void {
    if (this.providers.has(provider)) {
      this.logger.warn(`Provider ${provider} is being re-registered`);
    }
    this.providers.set(provider, providerClass);
    this.logger.log(`Registered booking provider: ${provider}`);
  }

  /**
   * Resolve a provider adapter instance for a given enum value.
   * Throws if no adapter is registered for that provider.
   */
  resolve(provider: BookingProviderEnum): BookingProvider {
    const providerClass = this.providers.get(provider);
    if (!providerClass) {
      throw new Error(`No booking provider registered for ${provider}`);
    }
    return this.moduleRef.get(providerClass, { strict: false });
  }

  /** List all registered provider enum values — used for the picker UI. */
  list(): BookingProviderEnum[] {
    return Array.from(this.providers.keys());
  }

  has(provider: BookingProviderEnum): boolean {
    return this.providers.has(provider);
  }
}
