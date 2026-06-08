/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */

import { OnboardingService } from './onboarding.service';
import { PrismaService } from '../../prisma/prisma.service';
import { MetaConversionsService } from '../meta/meta-conversions.service';

const USER_ID = 'u1';
const EMAIL = 'founder@salon.test';

/**
 * Build a Prisma double whose user.findUnique returns `prior` and whose
 * user.update returns `next`. updateState reads prior then writes next, so
 * the two control the diff that drives funnel events.
 */
const mkPrisma = (prior: any, next: any) =>
  ({
    user: {
      findUnique: jest.fn().mockResolvedValue(prior),
      update: jest.fn().mockResolvedValue(next),
    },
  }) as unknown as PrismaService;

const mkMeta = () =>
  ({
    sendCustomEvent: jest.fn().mockResolvedValue('evt'),
  }) as unknown as MetaConversionsService;

/** Drain the fire-and-forget event promises queued inside updateState. */
const flush = () => new Promise((r) => setImmediate(r));

describe('OnboardingService funnel events', () => {
  it('fires one OnboardingStep event for a newly completed step', async () => {
    const prior = {
      email: EMAIL,
      name: 'Jane Doe',
      onboardingCompletedSteps: [0],
      onboardingCompletedAt: null,
    };
    const next = {
      onboardingCurrentStep: 2,
      onboardingCompletedSteps: [0, 1],
      onboardingCompletedAt: null,
    };
    const meta = mkMeta();
    const svc = new OnboardingService(mkPrisma(prior, next), meta);

    await svc.updateState(USER_ID, { currentStep: 2, completedSteps: [0, 1] });
    await flush();

    expect(meta.sendCustomEvent).toHaveBeenCalledTimes(1);
    const [eventName, params, customData] = (meta.sendCustomEvent as jest.Mock).mock.calls[0];
    expect(eventName).toBe('OnboardingStep');
    expect(params.email).toBe(EMAIL);
    expect(params.firstName).toBe('Jane');
    expect(params.lastName).toBe('Doe');
    expect(params.metaEventId).toBe(`${USER_ID}:onboarding_step:1`);
    expect(customData).toMatchObject({ step_index: 1, step_number: 2, step_name: 'Booking' });
  });

  it('does NOT re-fire for a step already completed (idempotent PATCH)', async () => {
    const prior = {
      email: EMAIL,
      name: null,
      onboardingCompletedSteps: [0, 1],
      onboardingCompletedAt: null,
    };
    const next = {
      onboardingCurrentStep: 2,
      onboardingCompletedSteps: [0, 1],
      onboardingCompletedAt: null,
    };
    const meta = mkMeta();
    const svc = new OnboardingService(mkPrisma(prior, next), meta);

    await svc.updateState(USER_ID, { completedSteps: [0, 1] });
    await flush();

    expect(meta.sendCustomEvent).not.toHaveBeenCalled();
  });

  it('fires one event per newly completed step when several land at once', async () => {
    const prior = {
      email: EMAIL,
      name: 'Jane',
      onboardingCompletedSteps: [0],
      onboardingCompletedAt: null,
    };
    const next = {
      onboardingCurrentStep: 4,
      onboardingCompletedSteps: [0, 1, 2, 3],
      onboardingCompletedAt: null,
    };
    const meta = mkMeta();
    const svc = new OnboardingService(mkPrisma(prior, next), meta);

    await svc.updateState(USER_ID, { completedSteps: [0, 1, 2, 3] });
    await flush();

    expect(meta.sendCustomEvent).toHaveBeenCalledTimes(3);
    const stepIndices = (meta.sendCustomEvent as jest.Mock).mock.calls.map((c) => c[2].step_index);
    expect(stepIndices).toEqual([1, 2, 3]);
  });

  it('fires CompleteOnboarding when completedAt goes null → set', async () => {
    const prior = {
      email: EMAIL,
      name: 'Jane',
      onboardingCompletedSteps: [0, 1, 2, 3],
      onboardingCompletedAt: null,
    };
    const completedAt = new Date('2026-06-08T10:00:00.000Z');
    const next = {
      onboardingCurrentStep: 4,
      onboardingCompletedSteps: [0, 1, 2, 3, 4],
      onboardingCompletedAt: completedAt,
    };
    const meta = mkMeta();
    const svc = new OnboardingService(mkPrisma(prior, next), meta);

    await svc.updateState(USER_ID, {
      completedSteps: [0, 1, 2, 3, 4],
      completedAt: completedAt.toISOString(),
    });
    await flush();

    const names = (meta.sendCustomEvent as jest.Mock).mock.calls.map((c) => c[0]);
    expect(names).toContain('CompleteOnboarding');
    const completeCall = (meta.sendCustomEvent as jest.Mock).mock.calls.find(
      (c) => c[0] === 'CompleteOnboarding',
    );
    expect(completeCall[1].metaEventId).toBe(`${USER_ID}:onboarding_complete`);
  });

  it('does NOT re-fire CompleteOnboarding when already finished', async () => {
    const completedAt = new Date('2026-06-08T10:00:00.000Z');
    const prior = {
      email: EMAIL,
      name: 'Jane',
      onboardingCompletedSteps: [0, 1, 2, 3, 4],
      onboardingCompletedAt: completedAt,
    };
    const next = { ...prior, onboardingCurrentStep: 4 };
    const meta = mkMeta();
    const svc = new OnboardingService(mkPrisma(prior, next), meta);

    await svc.updateState(USER_ID, { currentStep: 4 });
    await flush();

    const names = (meta.sendCustomEvent as jest.Mock).mock.calls.map((c) => c[0]);
    expect(names).not.toContain('CompleteOnboarding');
  });

  it('threads client IP + user agent into the event params', async () => {
    const prior = {
      email: EMAIL,
      name: 'Jane',
      onboardingCompletedSteps: [],
      onboardingCompletedAt: null,
    };
    const next = {
      onboardingCurrentStep: 1,
      onboardingCompletedSteps: [0],
      onboardingCompletedAt: null,
    };
    const meta = mkMeta();
    const svc = new OnboardingService(mkPrisma(prior, next), meta);

    await svc.updateState(
      USER_ID,
      { completedSteps: [0] },
      { clientIp: '203.0.113.7', userAgent: 'UA/1.0' },
    );
    await flush();

    const params = (meta.sendCustomEvent as jest.Mock).mock.calls[0][1];
    expect(params.clientIp).toBe('203.0.113.7');
    expect(params.userAgent).toBe('UA/1.0');
  });

  it('returns normalized state and still persists when no funnel transition occurs', async () => {
    const prior = {
      email: EMAIL,
      name: 'Jane',
      onboardingCompletedSteps: [0],
      onboardingCompletedAt: null,
    };
    const next = {
      onboardingCurrentStep: 1,
      onboardingCompletedSteps: [0],
      onboardingCompletedAt: null,
    };
    const meta = mkMeta();
    const svc = new OnboardingService(mkPrisma(prior, next), meta);

    const state = await svc.updateState(USER_ID, { currentStep: 1 });
    await flush();

    expect(state).toEqual({ currentStep: 1, completedSteps: [0], completedAt: null });
    expect(meta.sendCustomEvent).not.toHaveBeenCalled();
  });
});
