import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

export const ONBOARDING_STEPS = [
  { label: 'Salon Profile' },
  { label: 'Services' },
  { label: 'Instagram' },
  { label: 'Calendly' },
  { label: 'AI Tone' },
  { label: 'Review' },
] as const;

type StepStatus = 'completed' | 'current' | 'upcoming';

function getStepStatus(index: number, currentStep: number, completedSteps: number[]): StepStatus {
  if (completedSteps.includes(index)) return 'completed';
  if (index === currentStep) return 'current';
  return 'upcoming';
}

interface OnboardingStepperProps {
  currentStep: number;
  completedSteps: number[];
  onStepClick?: (step: number) => void;
}

export function OnboardingStepper({
  currentStep,
  completedSteps,
  onStepClick,
}: OnboardingStepperProps) {
  return (
    <nav aria-label="Onboarding progress" className="flex flex-col gap-1">
      {ONBOARDING_STEPS.map((step, index) => {
        const status = getStepStatus(index, currentStep, completedSteps);
        const isClickable = status === 'completed' || status === 'current';

        return (
          <button
            key={step.label}
            type="button"
            onClick={() => isClickable && onStepClick?.(index)}
            disabled={!isClickable}
            aria-current={status === 'current' ? 'step' : undefined}
            className={cn(
              'flex items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors',
              status === 'current' && 'bg-accent text-accent-foreground',
              status === 'completed' && 'cursor-pointer hover:bg-accent/50 text-muted-foreground',
              status === 'upcoming' && 'cursor-default text-muted-foreground/50',
            )}
          >
            {/* Step indicator circle */}
            <span
              className={cn(
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold',
                status === 'completed' &&
                  'border-primary bg-primary text-primary-foreground',
                status === 'current' &&
                  'border-primary text-primary',
                status === 'upcoming' && 'border-muted-foreground/30 text-muted-foreground/40',
              )}
            >
              {status === 'completed' ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <span>{index + 1}</span>
              )}
            </span>

            {/* Step label */}
            <span
              className={cn(
                'text-sm font-medium',
                status === 'current' && 'text-foreground',
                status === 'completed' && 'text-muted-foreground',
                status === 'upcoming' && 'text-muted-foreground/50',
              )}
            >
              {step.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
