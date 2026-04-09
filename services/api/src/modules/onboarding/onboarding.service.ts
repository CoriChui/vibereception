import { Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCodes } from '@receptionist/shared';
import type { OnboardingState, UpdateOnboardingState } from '@receptionist/shared';
import { PrismaService } from '../../prisma/prisma.service.js';

/*
 * OnboardingService — CRUD for a user's onboarding wizard progress.
 *
 * State lives on the User row (onboardingCurrentStep,
 * onboardingCompletedSteps, onboardingCompletedAt) so it survives
 * client-side resets and is consistent across devices. The values are
 * small enough that putting them on User avoids a separate table and
 * extra round-trip at bootstrap.
 */

@Injectable()
export class OnboardingService {
  constructor(private readonly prisma: PrismaService) {}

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

  async updateState(userId: string, patch: UpdateOnboardingState): Promise<OnboardingState> {
    // Normalize completedSteps so it's always a sorted unique array —
    // prevents drift if callers append the same step twice.
    const normalized =
      patch.completedSteps !== undefined
        ? Array.from(new Set(patch.completedSteps)).sort((a, b) => a - b)
        : undefined;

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

    return {
      currentStep: updated.onboardingCurrentStep,
      completedSteps: updated.onboardingCompletedSteps,
      completedAt: updated.onboardingCompletedAt
        ? updated.onboardingCompletedAt.toISOString()
        : null,
    };
  }
}
