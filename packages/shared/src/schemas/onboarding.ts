import { z } from 'zod';

/*
 * Onboarding state — server-persisted progress through the onboarding
 * wizard. Replaces the previous localStorage-backed client state so that
 * a dev reset (or a fresh device) starts from the real current state
 * without stale client cache.
 *
 * Step indices are 0-based and mirror the ONBOARDING_STEPS array on the
 * frontend. `completedAt` being non-null means the wizard was finished.
 */

export const OnboardingStateSchema = z.object({
  currentStep: z.number().int().min(0).max(4),
  completedSteps: z.array(z.number().int().min(0).max(4)),
  completedAt: z.string().nullable(),
});

export const UpdateOnboardingStateSchema = z
  .object({
    currentStep: z.number().int().min(0).max(4).optional(),
    completedSteps: z.array(z.number().int().min(0).max(4)).optional(),
    completedAt: z.string().nullable().optional(),
  })
  .refine(
    (value) =>
      value.currentStep !== undefined ||
      value.completedSteps !== undefined ||
      value.completedAt !== undefined,
    { message: 'At least one field must be provided' },
  );

export type OnboardingState = z.infer<typeof OnboardingStateSchema>;
export type UpdateOnboardingState = z.infer<typeof UpdateOnboardingStateSchema>;
