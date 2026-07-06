import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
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
  const { t } = useTranslation(['onboarding', 'common']);

  async function handleSignOut() {
    await logout();
    navigate('/login', { replace: true });
  }

  return (
    <div className="vignette grain relative min-h-screen bg-background">
      {/* Top hairline */}
      <div className="absolute inset-x-0 top-0 h-px bg-border" />

      {/* Top bar — wordmark + sign out */}
      <header className="relative z-10 flex items-center justify-between px-4 pt-6 sm:px-8 sm:pt-10 md:px-12">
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
          {t('layout.signOut')}
        </button>
      </header>

      {/* Content column */}
      <main className="relative z-10 mx-auto w-full max-w-[760px] px-4 pb-12 pt-8 sm:px-8 sm:pb-16 sm:pt-12 md:px-12 md:pb-24 md:pt-16">
        {/* Editorial horizontal stepper */}
        <OnboardingStepper
          currentStep={currentStep}
          completedSteps={completedSteps}
          onStepClick={onStepClick}
        />

        {/* Champagne hairline separator between stepper and form */}
        <div className="mx-auto mt-8 h-px w-12 bg-accent sm:mt-12 md:mt-16" />

        <div className="mt-8 sm:mt-12 md:mt-16">{children}</div>
      </main>
    </div>
  );
}
