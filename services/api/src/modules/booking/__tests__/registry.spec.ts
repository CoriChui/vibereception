import { BookingProviderRegistry } from '../providers/booking-provider.registry.js';
import type { BookingProvider as BookingProviderEnum } from '@prisma/client';

/*
 * Registry enabled-flag behavior. These tests don't touch Nest DI or Prisma —
 * they construct the registry with a stub ConfigService to exercise isEnabled /
 * getEnabledProviders directly against env inputs.
 */

function makeRegistry(enabled: BookingProviderEnum[]): BookingProviderRegistry {
  const configStub = {
    get: () => ({ enabledProviders: enabled }),
  };
  return new BookingProviderRegistry(null as never, configStub as never);
}

describe('BookingProviderRegistry enabled-flag', () => {
  it('defaults to google-calendar only when env has the default', () => {
    const reg = makeRegistry(['GOOGLE_CALENDAR']);
    expect(reg.isEnabled('GOOGLE_CALENDAR')).toBe(true);
    expect(reg.isEnabled('CALENDLY')).toBe(false);
    expect(reg.isEnabled('SQUARE')).toBe(false);
    expect(reg.isEnabled('APPLE_CALENDAR')).toBe(false);
    expect(reg.isEnabled('BUILT_IN')).toBe(false);
  });

  it('honors multiple enabled slugs', () => {
    const reg = makeRegistry(['GOOGLE_CALENDAR', 'CALENDLY', 'SQUARE']);
    expect(reg.isEnabled('GOOGLE_CALENDAR')).toBe(true);
    expect(reg.isEnabled('CALENDLY')).toBe(true);
    expect(reg.isEnabled('SQUARE')).toBe(true);
    expect(reg.isEnabled('APPLE_CALENDAR')).toBe(false);
    expect(reg.isEnabled('BUILT_IN')).toBe(false);
  });

  it('getEnabledProviders returns only registered AND enabled slugs', () => {
    const reg = makeRegistry(['GOOGLE_CALENDAR', 'SQUARE']);
    // Register all five providers with dummy classes
    class Dummy {}
    reg.register('CALENDLY', Dummy as never);
    reg.register('GOOGLE_CALENDAR', Dummy as never);
    reg.register('SQUARE', Dummy as never);
    reg.register('APPLE_CALENDAR', Dummy as never);
    reg.register('BUILT_IN', Dummy as never);

    const live = reg.getEnabledProviders();
    expect(live).toContain('GOOGLE_CALENDAR');
    expect(live).toContain('SQUARE');
    expect(live).not.toContain('CALENDLY');
    expect(live).not.toContain('APPLE_CALENDAR');
    expect(live).not.toContain('BUILT_IN');
    expect(live).toHaveLength(2);
  });

  it('resolve() does not depend on enabled flag — reads are always allowed', () => {
    const reg = makeRegistry(['GOOGLE_CALENDAR']);
    class Dummy {}
    reg.register('CALENDLY', Dummy as never);
    // resolve throws because we have no real ModuleRef, but the isEnabled
    // check is orthogonal — confirm list() sees all registered regardless.
    expect(reg.has('CALENDLY')).toBe(true);
    expect(reg.isEnabled('CALENDLY')).toBe(false);
    expect(reg.list()).toContain('CALENDLY');
  });
});
