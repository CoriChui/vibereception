import { useCallback, useEffect, useState } from 'react';

export const ONBOARDING_TOTAL_STEPS = 6;

const STORAGE_KEY = 'onboarding-state';

interface OnboardingState {
  currentStep: number;
  completedSteps: number[];
  salonId: string | null;
}

const DEFAULT_STATE: OnboardingState = {
  currentStep: 0,
  completedSteps: [],
  salonId: null,
};

function loadState(): OnboardingState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATE;
    const parsed = JSON.parse(raw) as Partial<OnboardingState>;
    return {
      currentStep: typeof parsed.currentStep === 'number' ? parsed.currentStep : 0,
      completedSteps: Array.isArray(parsed.completedSteps) ? parsed.completedSteps : [],
      salonId: typeof parsed.salonId === 'string' ? parsed.salonId : null,
    };
  } catch {
    return DEFAULT_STATE;
  }
}

function saveState(state: OnboardingState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore write errors (e.g. private browsing quota)
  }
}

interface UseOnboardingReturn {
  currentStep: number;
  completedSteps: number[];
  salonId: string | null;
  goToStep: (step: number) => void;
  nextStep: () => void;
  prevStep: () => void;
  markCompleted: (step: number) => void;
  setSalonId: (id: string) => void;
  resetOnboarding: () => void;
}

export function useOnboarding(): UseOnboardingReturn {
  const [state, setState] = useState<OnboardingState>(loadState);

  useEffect(() => {
    saveState(state);
  }, [state]);

  const goToStep = useCallback((step: number) => {
    setState((prev) => {
      const isCompleted = prev.completedSteps.includes(step);
      const isCurrent = step === prev.currentStep;
      // Allow jumping back to completed steps or staying on current; block skipping forward
      if (!isCompleted && !isCurrent && step > prev.currentStep) return prev;
      return { ...prev, currentStep: step };
    });
  }, []);

  const nextStep = useCallback(() => {
    setState((prev) => {
      const next = prev.currentStep + 1;
      if (next >= ONBOARDING_TOTAL_STEPS) return prev;
      return { ...prev, currentStep: next };
    });
  }, []);

  const prevStep = useCallback(() => {
    setState((prev) => {
      const prev_ = prev.currentStep - 1;
      if (prev_ < 0) return prev;
      return { ...prev, currentStep: prev_ };
    });
  }, []);

  const markCompleted = useCallback((step: number) => {
    setState((prev) => {
      if (prev.completedSteps.includes(step)) return prev;
      return { ...prev, completedSteps: [...prev.completedSteps, step] };
    });
  }, []);

  const setSalonId = useCallback((id: string) => {
    setState((prev) => ({ ...prev, salonId: id }));
  }, []);

  const resetOnboarding = useCallback(() => {
    setState(DEFAULT_STATE);
  }, []);

  return {
    currentStep: state.currentStep,
    completedSteps: state.completedSteps,
    salonId: state.salonId,
    goToStep,
    nextStep,
    prevStep,
    markCompleted,
    setSalonId,
    resetOnboarding,
  };
}
