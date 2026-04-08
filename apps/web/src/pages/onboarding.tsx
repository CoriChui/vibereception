import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { OnboardingLayout } from '@/components/onboarding/onboarding-layout';
import { ONBOARDING_STEPS } from '@/components/onboarding/onboarding-stepper';
import { SalonProfileStep } from '@/components/onboarding/steps/salon-profile-step';
import { ServicesStep } from '@/components/onboarding/steps/services-step';
import { InstagramStep } from '@/components/onboarding/steps/instagram-step';
import { CalendlyStep } from '@/components/onboarding/steps/calendly-step';
import { AiToneStep } from '@/components/onboarding/steps/ai-tone-step';
import { ReviewActivateStep } from '@/components/onboarding/steps/review-activate-step';
import { useOnboarding } from '@/lib/hooks/use-onboarding';
import { salonApi, instagramApi } from '@/lib/api-client';
import {
  EditorialCancelButton,
  EditorialFormError,
  EditorialSubmitButton,
} from '@/components/ui/editorial-sheet';

const ONBOARDING_FLAG = 'onboarding-in-progress';
const INSTAGRAM_STEP = 2;
const CALENDLY_STEP = 3;
const AI_TONE_STEP = 4;
const REVIEW_STEP = 5;

export default function OnboardingPage() {
  const {
    currentStep,
    completedSteps,
    goToStep,
    nextStep,
    prevStep,
    markCompleted,
    salonId,
    setSalonId,
  } = useOnboarding();

  const [searchParams, setSearchParams] = useSearchParams();

  // Sync salon ID and Instagram connection status from the server.
  // If the user signed up via Instagram OAuth, their salon + IG connection already exist —
  // we use this to populate state and auto-skip Step 3.
  const { data: salon } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
    retry: false,
  });

  useEffect(() => {
    if (salon?.id && salon.id !== salonId) {
      setSalonId(salon.id);
    }
  }, [salon?.id, salonId, setSalonId]);

  const { data: instagramConnection } = useQuery({
    queryKey: ['instagram', 'status', salon?.id],
    queryFn: () => (salon?.id ? instagramApi.getInstagramStatus(salon.id) : null),
    enabled: !!salon?.id,
    retry: false,
  });

  // If Instagram is already connected (e.g. user signed up via Instagram OAuth), auto-mark
  // Step 3 as completed and skip past it the first time we land on the page.
  useEffect(() => {
    if (instagramConnection && !completedSteps.includes(INSTAGRAM_STEP)) {
      markCompleted(INSTAGRAM_STEP);
      // If user is currently on Step 3, advance them past it
      if (currentStep === INSTAGRAM_STEP) {
        nextStep();
      }
    }
  }, [instagramConnection, completedSteps, currentStep, markCompleted, nextStep]);

  // Handle OAuth redirect: if URL has ?connected=true and we were mid-onboarding,
  // clean up and stay on onboarding (connection status queries will auto-detect + mark completed).
  useEffect(() => {
    const connected = searchParams.get('connected');
    const inProgress = localStorage.getItem(ONBOARDING_FLAG);

    if (connected === 'true' && inProgress) {
      localStorage.removeItem(ONBOARDING_FLAG);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('connected');
          return next;
        },
        { replace: true },
      );
    }
  }, [searchParams, setSearchParams]);

  const stepLabel = ONBOARDING_STEPS[currentStep]?.label ?? 'Unknown';
  const isFirstStep = currentStep === 0;
  const isLastStep = currentStep === ONBOARDING_STEPS.length - 1;

  function handleNext() {
    markCompleted(currentStep);
    nextStep();
  }

  function handleInstagramCompleted() {
    markCompleted(INSTAGRAM_STEP);
    nextStep();
  }

  function handleCalendlyCompleted() {
    markCompleted(CALENDLY_STEP);
    nextStep();
  }

  function handleCalendlySkip() {
    markCompleted(CALENDLY_STEP);
    nextStep();
  }

  function handleAiToneCompleted() {
    markCompleted(AI_TONE_STEP);
    nextStep();
  }

  function renderStep() {
    switch (currentStep) {
      case 0:
        return <SalonProfileStep onNext={handleNext} onBack={prevStep} />;

      case 1:
        return (
          <ServicesStep
            onNext={() => {
              markCompleted(1);
              nextStep();
            }}
            onBack={prevStep}
            isFirst={isFirstStep}
            isLast={isLastStep}
          />
        );

      case INSTAGRAM_STEP:
        return (
          <div className="space-y-10">
            {salonId ? (
              <InstagramStep salonId={salonId} onCompleted={handleInstagramCompleted} />
            ) : (
              <EditorialFormError>
                Salon not found. Please complete step 1 first.
              </EditorialFormError>
            )}
            <div className="flex items-center border-t border-border pt-8">
              <EditorialCancelButton onClick={prevStep}>← Back</EditorialCancelButton>
            </div>
          </div>
        );

      case CALENDLY_STEP:
        return (
          <div className="space-y-10">
            {salonId ? (
              <CalendlyStep
                salonId={salonId}
                onCompleted={handleCalendlyCompleted}
                onSkip={handleCalendlySkip}
              />
            ) : (
              <EditorialFormError>
                Salon not found. Please complete step 1 first.
              </EditorialFormError>
            )}
            <div className="flex items-center border-t border-border pt-8">
              <EditorialCancelButton onClick={prevStep}>← Back</EditorialCancelButton>
            </div>
          </div>
        );

      case AI_TONE_STEP:
        return <AiToneStep onNext={handleAiToneCompleted} onBack={prevStep} />;

      case REVIEW_STEP:
        return <ReviewActivateStep onBack={prevStep} />;

      default:
        return (
          <div className="space-y-10">
            <header className="space-y-6">
              <h2
                className="font-display text-[40px] font-light leading-[0.95] tracking-[-0.02em] text-foreground"
                style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
              >
                {stepLabel}
              </h2>
              <div className="h-px w-12 bg-accent" />
              <p
                className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
                style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
              >
                Configure your {stepLabel.toLowerCase()} settings below.
              </p>
            </header>

            <div className="flex items-center justify-between border-t border-border pt-8">
              <EditorialCancelButton onClick={prevStep} disabled={isFirstStep}>
                ← Back
              </EditorialCancelButton>
              <EditorialSubmitButton type="button" onClick={handleNext}>
                {isLastStep ? 'Finish' : 'Continue'}
              </EditorialSubmitButton>
            </div>
          </div>
        );
    }
  }

  return (
    <OnboardingLayout
      currentStep={currentStep}
      completedSteps={completedSteps}
      onStepClick={goToStep}
    >
      {renderStep()}
    </OnboardingLayout>
  );
}
