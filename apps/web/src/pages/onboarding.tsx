import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { OnboardingLayout } from '@/components/onboarding/onboarding-layout';
import { ONBOARDING_STEPS } from '@/components/onboarding/onboarding-stepper';
import { SalonProfileStep } from '@/components/onboarding/steps/salon-profile-step';
import { ServicesStep } from '@/components/onboarding/steps/services-step';
import { InstagramStep } from '@/components/onboarding/steps/instagram-step';
import { CalendlyStep } from '@/components/onboarding/steps/calendly-step';
import { AiToneStep } from '@/components/onboarding/steps/ai-tone-step';
import { ReviewActivateStep } from '@/components/onboarding/steps/review-activate-step';
import { useOnboarding } from '@/lib/hooks/use-onboarding';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ChevronLeft, ChevronRight } from 'lucide-react';

const ONBOARDING_FLAG = 'onboarding-in-progress';
const INSTAGRAM_STEP = 2;
const CALENDLY_STEP = 3;
const AI_TONE_STEP = 4;
const REVIEW_STEP = 5;

export default function OnboardingPage() {
  const { currentStep, completedSteps, goToStep, nextStep, prevStep, markCompleted, salonId } =
    useOnboarding();

  const [searchParams, setSearchParams] = useSearchParams();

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
          <Card>
            <CardHeader>
              <CardTitle className="text-xl">Step 3: Connect Instagram</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              {salonId ? (
                <InstagramStep salonId={salonId} onCompleted={handleInstagramCompleted} />
              ) : (
                <p className="text-sm text-destructive">
                  Salon not found. Please complete step 1 first.
                </p>
              )}
              <div className="flex items-center pt-2">
                <Button variant="ghost" onClick={prevStep} className="gap-1.5">
                  <ChevronLeft className="h-4 w-4" />
                  Back
                </Button>
              </div>
            </CardContent>
          </Card>
        );

      case CALENDLY_STEP:
        return (
          <Card>
            <CardHeader>
              <CardTitle className="text-xl">Step 4: Connect Calendly</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              {salonId ? (
                <CalendlyStep
                  salonId={salonId}
                  onCompleted={handleCalendlyCompleted}
                  onSkip={handleCalendlySkip}
                />
              ) : (
                <p className="text-sm text-destructive">
                  Salon not found. Please complete step 1 first.
                </p>
              )}
              <div className="flex items-center pt-2">
                <Button variant="ghost" onClick={prevStep} className="gap-1.5">
                  <ChevronLeft className="h-4 w-4" />
                  Back
                </Button>
              </div>
            </CardContent>
          </Card>
        );

      case AI_TONE_STEP:
        return <AiToneStep onNext={handleAiToneCompleted} onBack={prevStep} />;

      case REVIEW_STEP:
        return <ReviewActivateStep onBack={prevStep} />;

      default:
        return (
          <Card>
            <CardHeader>
              <CardTitle className="text-xl">
                Step {currentStep + 1}: {stepLabel}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              {/* Placeholder content — individual step forms will be built here */}
              <p className="text-muted-foreground">
                Configure your {stepLabel.toLowerCase()} settings below.
              </p>

              <div className="flex items-center justify-between pt-2">
                <Button
                  variant="ghost"
                  onClick={prevStep}
                  disabled={isFirstStep}
                  className="gap-1.5"
                >
                  <ChevronLeft className="h-4 w-4" />
                  Back
                </Button>

                <Button onClick={handleNext} className="gap-1.5">
                  {isLastStep ? 'Finish' : 'Continue'}
                  {!isLastStep && <ChevronRight className="h-4 w-4" />}
                </Button>
              </div>
            </CardContent>
          </Card>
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
