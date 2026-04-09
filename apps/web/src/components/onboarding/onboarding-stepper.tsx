import { cn } from '@/lib/utils';

/*
 * Editorial onboarding stepper — a horizontal timeline you'd find in a fine
 * playbill. A hairline runs through dotted markers, each labelled with a Roman
 * numeral and a name. Active is filled champagne, completed is hollow champagne,
 * upcoming is hollow muted.
 */

export const ONBOARDING_STEPS = [
  { label: 'Salon Profile' },
  { label: 'Services' },
  { label: 'Booking' },
  { label: 'AI Tone' },
  { label: 'Review' },
] as const;

const ROMAN = ['I', 'II', 'III', 'IV', 'V'] as const;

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
    <nav aria-label="Onboarding progress" className="relative w-full">
      {/* Hairline that runs behind all the markers */}
      <div aria-hidden="true" className="absolute left-0 right-0 top-[28px] h-px bg-border" />

      <ol className="relative grid grid-cols-5 gap-x-2">
        {ONBOARDING_STEPS.map((step, index) => {
          const status = getStepStatus(index, currentStep, completedSteps);
          // Dots are only interactive when a parent explicitly opts into
          // step-click navigation by passing onStepClick. Onboarding is
          // forward-only and leaves it undefined, so the dots become
          // read-only progress indicators.
          const canNavigate =
            onStepClick !== undefined && (status === 'completed' || status === 'current');

          return (
            <li key={step.label} className="flex flex-col items-center">
              <button
                type="button"
                onClick={() => canNavigate && onStepClick?.(index)}
                disabled={!canNavigate}
                aria-current={status === 'current' ? 'step' : undefined}
                aria-label={`${step.label}, step ${index + 1} of ${ONBOARDING_STEPS.length}`}
                className={cn(
                  'group flex w-full flex-col items-center focus:outline-none',
                  canNavigate ? 'cursor-pointer' : 'cursor-default',
                )}
              >
                {/* Roman numeral above the dot */}
                <span
                  className={cn(
                    'mb-3 font-display text-[11px] italic leading-none transition-colors',
                    status === 'current' && 'text-accent',
                    status === 'completed' && 'text-muted-foreground',
                    status === 'upcoming' && 'text-muted-foreground/40',
                  )}
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
                >
                  {ROMAN[index]}
                </span>

                {/* Dot marker — sits on the hairline */}
                <span
                  className={cn(
                    'relative z-10 flex items-center justify-center bg-background transition-all duration-300 ease-out',
                    status === 'current' && 'h-[10px] w-[10px]',
                    status !== 'current' && 'h-[8px] w-[8px]',
                  )}
                >
                  <span
                    className={cn(
                      'h-full w-full rounded-full transition-all duration-300 ease-out',
                      status === 'current' &&
                        'bg-accent shadow-[0_0_0_4px_hsl(var(--accent)/0.15)]',
                      status === 'completed' && 'bg-accent',
                      status === 'upcoming' && 'border border-muted-foreground/40',
                    )}
                  />
                </span>

                {/* Step label */}
                <span
                  className={cn(
                    'mt-4 text-center text-[10px] font-medium uppercase tracking-[0.22em] transition-colors',
                    status === 'current' && 'text-foreground',
                    status === 'completed' && 'text-muted-foreground',
                    status === 'upcoming' && 'text-muted-foreground/50',
                  )}
                >
                  {step.label}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
