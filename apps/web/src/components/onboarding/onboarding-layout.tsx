import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { OnboardingStepper } from './onboarding-stepper';

interface OnboardingLayoutProps {
  currentStep: number;
  completedSteps: number[];
  onStepClick?: (step: number) => void;
  children: React.ReactNode;
}

/*
 * Onboarding layout — full-bleed editorial spread, no sidebar.
 *
 * The top bar carries the wordmark on the left and a quiet "Save & Exit" link
 * on the right. Below, a horizontal stepper sits inside the same content
 * column as the form, so the eye flows down a single axis.
 */
export function OnboardingLayout({
  currentStep,
  completedSteps,
  onStepClick,
  children,
}: OnboardingLayoutProps) {
  return (
    <div className="vignette grain relative min-h-screen bg-background">
      {/* Top hairline */}
      <div className="absolute inset-x-0 top-0 h-px bg-border" />

      {/* Top bar — wordmark + save/exit */}
      <header className="relative z-10 flex items-center justify-between px-8 pt-10 sm:px-12">
        <Link
          to="/dashboard"
          className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground"
        >
          VibeReception
        </Link>
        <Link
          to="/dashboard"
          className="flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground"
        >
          <X className="h-3 w-3" strokeWidth={1.5} />
          Save &amp; Exit
        </Link>
      </header>

      {/* Content column */}
      <main className="relative z-10 mx-auto w-full max-w-[760px] px-8 pb-24 pt-16 sm:px-12">
        {/* Editorial horizontal stepper */}
        <OnboardingStepper
          currentStep={currentStep}
          completedSteps={completedSteps}
          onStepClick={onStepClick}
        />

        {/* Champagne hairline separator between stepper and form */}
        <div className="mx-auto mt-16 h-px w-12 bg-accent" />

        {/* Step content */}
        <div className="mt-16">{children}</div>
      </main>
    </div>
  );
}
