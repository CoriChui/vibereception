import { OnboardingLayout } from '@/components/onboarding/onboarding-layout';
import { ONBOARDING_STEPS } from '@/components/onboarding/onboarding-stepper';
import { useOnboarding } from '@/lib/hooks/use-onboarding';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export default function OnboardingPage() {
  const { currentStep, completedSteps, goToStep, nextStep, prevStep, markCompleted } =
    useOnboarding();

  const stepLabel = ONBOARDING_STEPS[currentStep]?.label ?? 'Unknown';
  const isFirstStep = currentStep === 0;
  const isLastStep = currentStep === ONBOARDING_STEPS.length - 1;

  function handleNext() {
    markCompleted(currentStep);
    nextStep();
  }

  return (
    <OnboardingLayout
      currentStep={currentStep}
      completedSteps={completedSteps}
      onStepClick={goToStep}
    >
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
    </OnboardingLayout>
  );
}
