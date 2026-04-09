import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/lib/auth-context';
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
 * Top bar: the wordmark on the left (non-interactive, it's just a mark)
 * and a "Sign Out" affordance on the right. The previous "Save & Exit"
 * button linked to /dashboard, but /dashboard is now gated on completed
 * onboarding — so it would bounce the user straight back here. The only
 * honest escape from mid-onboarding is to log out and sign back in later.
 */
export function OnboardingLayout({
  currentStep,
  completedSteps,
  onStepClick,
  children,
}: OnboardingLayoutProps) {
  const navigate = useNavigate();
  const { logout } = useAuth();

  async function handleSignOut() {
    await logout();
    navigate('/login', { replace: true });
  }

  return (
    <div className="vignette grain relative min-h-screen bg-background">
      {/* Top hairline */}
      <div className="absolute inset-x-0 top-0 h-px bg-border" />

      {/* Top bar — wordmark + sign out */}
      <header className="relative z-10 flex items-center justify-between px-8 pt-10 sm:px-12">
        <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          VibeReception
        </span>
        <button
          type="button"
          onClick={() => {
            void handleSignOut();
          }}
          className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground focus:outline-none"
        >
          Sign Out
        </button>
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
