import { useCallback, useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  onboardingApi,
  type OnboardingStateDto,
  type UpdateOnboardingStateDto,
} from '@/lib/api-client';

/*
 * useOnboarding — server-backed onboarding wizard state.
 *
 * Replaces the previous localStorage-backed implementation. The state
 * lives on the User row (onboardingCurrentStep, onboardingCompletedSteps,
 * onboardingCompletedAt) and is fetched via /api/onboarding. Mutations
 * optimistically update the TanStack Query cache so the UI stays
 * responsive without waiting for a server round-trip.
 *
 * Note: salonId is no longer part of this hook. Pages should read it
 * directly from the salon query (salonApi.getSalon) — the onboarding
 * hook only owns "which step" and "what's been completed".
 */

export const ONBOARDING_TOTAL_STEPS = 5;

const QUERY_KEY = ['onboarding', 'state'] as const;

const DEFAULT_STATE: OnboardingStateDto = {
  currentStep: 0,
  completedSteps: [],
  completedAt: null,
};

interface UseOnboardingReturn {
  currentStep: number;
  completedSteps: number[];
  isLoading: boolean;
  goToStep: (step: number) => void;
  /**
   * Mark the current step complete AND advance to the next one in a
   * single PUT. Prefer this over calling `markCompleted(n) + nextStep()`
   * back-to-back — those are two racing mutations and create a visible
   * flicker as the server responses land out of order.
   */
  advance: () => void;
  nextStep: () => void;
  prevStep: () => void;
  markCompleted: (step: number) => void;
  markAllCompleted: () => void;
  resetOnboarding: () => void;
}

export function useOnboarding(): UseOnboardingReturn {
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => onboardingApi.getState(),
    staleTime: 30_000,
  });

  const state = data ?? DEFAULT_STATE;

  const mutation = useMutation({
    mutationFn: (patch: UpdateOnboardingStateDto) => onboardingApi.updateState(patch),
    // Optimistic update: write the next state into the cache immediately so
    // the stepper reacts without a round-trip. The server call reconciles
    // the cache on success (or rolls back on error).
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });
      const previous = queryClient.getQueryData<OnboardingStateDto>(QUERY_KEY) ?? DEFAULT_STATE;
      const next: OnboardingStateDto = {
        currentStep: patch.currentStep ?? previous.currentStep,
        completedSteps:
          patch.completedSteps !== undefined
            ? Array.from(new Set(patch.completedSteps)).sort((a, b) => a - b)
            : previous.completedSteps,
        completedAt: patch.completedAt !== undefined ? patch.completedAt : previous.completedAt,
      };
      queryClient.setQueryData<OnboardingStateDto>(QUERY_KEY, next);
      return { previous };
    },
    onError: (_err, _patch, context) => {
      if (context?.previous) {
        queryClient.setQueryData(QUERY_KEY, context.previous);
      }
    },
    onSuccess: (fresh) => {
      // Merge the server response into the current cache instead of
      // overwriting. If another mutation is in flight, a naïve overwrite
      // would clobber its optimistic update and cause the UI to flicker
      // back to a stale state before the second response lands.
      // We always take the "most forward" values:
      //   - currentStep: whichever is larger (mutations only advance)
      //   - completedSteps: union
      //   - completedAt: whichever is non-null
      queryClient.setQueryData<OnboardingStateDto>(QUERY_KEY, (current) => {
        if (!current) return fresh;
        return {
          currentStep: Math.max(current.currentStep, fresh.currentStep),
          completedSteps: Array.from(
            new Set([...current.completedSteps, ...fresh.completedSteps]),
          ).sort((a, b) => a - b),
          completedAt: fresh.completedAt ?? current.completedAt,
        };
      });
    },
  });

  const mutate = mutation.mutate;

  const goToStep = useCallback(
    (step: number) => {
      const current = queryClient.getQueryData<OnboardingStateDto>(QUERY_KEY) ?? DEFAULT_STATE;
      const isCompleted = current.completedSteps.includes(step);
      const isCurrent = step === current.currentStep;
      // Allow jumping back to completed steps or staying on current; block skipping forward
      if (!isCompleted && !isCurrent && step > current.currentStep) return;
      mutate({ currentStep: step });
    },
    [mutate, queryClient],
  );

  const nextStep = useCallback(() => {
    const current = queryClient.getQueryData<OnboardingStateDto>(QUERY_KEY) ?? DEFAULT_STATE;
    const next = current.currentStep + 1;
    if (next >= ONBOARDING_TOTAL_STEPS) return;
    mutate({ currentStep: next });
  }, [mutate, queryClient]);

  const advance = useCallback(() => {
    const current = queryClient.getQueryData<OnboardingStateDto>(QUERY_KEY) ?? DEFAULT_STATE;
    const completedSteps = current.completedSteps.includes(current.currentStep)
      ? current.completedSteps
      : [...current.completedSteps, current.currentStep];
    const nextStepIndex = current.currentStep + 1;
    if (nextStepIndex >= ONBOARDING_TOTAL_STEPS) {
      // Already on the final step — just mark it complete, don't bump.
      mutate({ completedSteps });
      return;
    }
    mutate({ currentStep: nextStepIndex, completedSteps });
  }, [mutate, queryClient]);

  const prevStep = useCallback(() => {
    const current = queryClient.getQueryData<OnboardingStateDto>(QUERY_KEY) ?? DEFAULT_STATE;
    const previous = current.currentStep - 1;
    if (previous < 0) return;
    mutate({ currentStep: previous });
  }, [mutate, queryClient]);

  const markCompleted = useCallback(
    (step: number) => {
      const current = queryClient.getQueryData<OnboardingStateDto>(QUERY_KEY) ?? DEFAULT_STATE;
      if (current.completedSteps.includes(step)) return;
      mutate({ completedSteps: [...current.completedSteps, step] });
    },
    [mutate, queryClient],
  );

  const markAllCompleted = useCallback(() => {
    mutate({
      completedSteps: Array.from({ length: ONBOARDING_TOTAL_STEPS }, (_, i) => i),
      completedAt: new Date().toISOString(),
    });
  }, [mutate]);

  const resetOnboarding = useCallback(() => {
    mutate({ currentStep: 0, completedSteps: [], completedAt: null });
  }, [mutate]);

  return useMemo(
    () => ({
      currentStep: state.currentStep,
      completedSteps: state.completedSteps,
      isLoading,
      goToStep,
      advance,
      nextStep,
      prevStep,
      markCompleted,
      markAllCompleted,
      resetOnboarding,
    }),
    [
      state.currentStep,
      state.completedSteps,
      isLoading,
      goToStep,
      advance,
      nextStep,
      prevStep,
      markCompleted,
      markAllCompleted,
      resetOnboarding,
    ],
  );
}
