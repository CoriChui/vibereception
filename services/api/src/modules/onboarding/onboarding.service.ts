import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ErrorCodes } from '@receptionist/shared';
import type { OnboardingState, UpdateOnboardingState } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MetaConversionsService } from '../meta/meta-conversions.service.js';

/*
 * OnboardingService — CRUD for a user's onboarding wizard progress.
 *
 * State lives on the User row (onboardingCurrentStep,
 * onboardingCompletedSteps, onboardingCompletedAt) so it survives
 * client-side resets and is consistent across devices. The values are
 * small enough that putting them on User avoids a separate table and
 * extra round-trip at bootstrap.
 *
 * Funnel analytics: each step the founder newly completes fires an
 * `OnboardingStep` Meta CAPI event, and finishing the wizard fires
 * `CompleteOnboarding`. This lets us see exactly where founders drop off.
 * Event ids are deterministic so a retried/duplicate PATCH never
 * double-counts (Meta dedupes on event_id + event_name).
 */

/** Step labels — mirror ONBOARDING_STEPS in apps/web onboarding-stepper. */
const ONBOARDING_STEP_NAMES = ['Profile', 'Booking', 'Setup', 'Voice', 'Review'] as const;

/** Optional request context for Meta CAPI match quality (IP + user agent). */
export interface OnboardingEventContext {
  clientIp?: string;
  userAgent?: string;
}

@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly metaConversions: MetaConversionsService,
  ) {}

  async getState(userId: string): Promise<OnboardingState> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        onboardingCurrentStep: true,
        onboardingCompletedSteps: true,
        onboardingCompletedAt: true,
      },
    });
    if (!user) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.AUTH.USER_NOT_FOUND, message: 'User not found' }],
      });
    }
    return {
      currentStep: user.onboardingCurrentStep,
      completedSteps: user.onboardingCompletedSteps,
      completedAt: user.onboardingCompletedAt ? user.onboardingCompletedAt.toISOString() : null,
    };
  }

  async updateState(
    userId: string,
    patch: UpdateOnboardingState,
    context?: OnboardingEventContext,
  ): Promise<OnboardingState> {
    // Normalize completedSteps so it's always a sorted unique array —
    // prevents drift if callers append the same step twice.
    const normalized =
      patch.completedSteps !== undefined
        ? Array.from(new Set(patch.completedSteps)).sort((a, b) => a - b)
        : undefined;

    // Read prior state + identity in one shot so we can diff what changed
    // (fire funnel events only on NEW completions) and have email/name to
    // hash for Meta CAPI user_data.
    const prior = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        name: true,
        onboardingCompletedSteps: true,
        onboardingCompletedAt: true,
      },
    });
    if (!prior) {
      throw new NotFoundException({
        errors: [{ code: ErrorCodes.AUTH.USER_NOT_FOUND, message: 'User not found' }],
      });
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(patch.currentStep !== undefined ? { onboardingCurrentStep: patch.currentStep } : {}),
        ...(normalized !== undefined ? { onboardingCompletedSteps: normalized } : {}),
        ...(patch.completedAt !== undefined
          ? {
              onboardingCompletedAt:
                patch.completedAt === null ? null : new Date(patch.completedAt),
            }
          : {}),
      },
      select: {
        onboardingCurrentStep: true,
        onboardingCompletedSteps: true,
        onboardingCompletedAt: true,
      },
    });

    // Fire-and-forget funnel events for whatever just transitioned. Never
    // block or fail the state update on analytics — the service itself
    // swallows send errors, and we guard the whole block defensively.
    this.emitFunnelEvents(
      { id: userId, email: prior.email, name: prior.name },
      {
        priorCompletedSteps: prior.onboardingCompletedSteps,
        priorCompletedAt: prior.onboardingCompletedAt,
        nextCompletedSteps: updated.onboardingCompletedSteps,
        nextCompletedAt: updated.onboardingCompletedAt,
      },
      context,
    );

    return {
      currentStep: updated.onboardingCurrentStep,
      completedSteps: updated.onboardingCompletedSteps,
      completedAt: updated.onboardingCompletedAt
        ? updated.onboardingCompletedAt.toISOString()
        : null,
    };
  }

  /**
   * Emit Meta CAPI funnel events for the transitions in a single update:
   *   - one `OnboardingStep` per step that is newly in completedSteps
   *   - one `CompleteOnboarding` when completedAt goes null → set
   * Deterministic event ids keep this idempotent across retried PATCHes.
   * Purely best-effort: the meta service is a no-op when unconfigured and
   * swallows its own network errors; this wrapper only logs.
   */
  private emitFunnelEvents(
    user: { id: string; email: string; name: string | null },
    transition: {
      priorCompletedSteps: number[];
      priorCompletedAt: Date | null;
      nextCompletedSteps: number[];
      nextCompletedAt: Date | null;
    },
    context?: OnboardingEventContext,
  ): void {
    try {
      const { firstName, lastName } = splitName(user.name);
      const baseParams = {
        email: user.email,
        userId: user.id,
        firstName,
        lastName,
        clientIp: context?.clientIp,
        userAgent: context?.userAgent,
      };

      const priorSet = new Set(transition.priorCompletedSteps);
      const newlyCompleted = transition.nextCompletedSteps.filter((s) => !priorSet.has(s));
      for (const step of newlyCompleted) {
        void this.metaConversions
          .sendCustomEvent(
            'OnboardingStep',
            { ...baseParams, metaEventId: `${user.id}:onboarding_step:${step}` },
            {
              step_index: step,
              step_number: step + 1,
              step_name: ONBOARDING_STEP_NAMES[step] ?? `Step ${step + 1}`,
              total_steps: ONBOARDING_STEP_NAMES.length,
            },
          )
          .catch(() => null);
      }

      const finishedNow =
        transition.priorCompletedAt === null && transition.nextCompletedAt !== null;
      if (finishedNow) {
        void this.metaConversions
          .sendCustomEvent(
            'CompleteOnboarding',
            { ...baseParams, metaEventId: `${user.id}:onboarding_complete` },
            { total_steps: ONBOARDING_STEP_NAMES.length },
          )
          .catch(() => null);
      }
    } catch (err) {
      this.logger.warn(
        `Failed to emit onboarding funnel events: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

/** Split a full name into first + last for Meta CAPI fn/ln user_data. */
function splitName(name: string | null): { firstName?: string; lastName?: string } {
  if (!name) return {};
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return {};
  if (parts.length === 1) return { firstName: parts[0] };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}
