import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { OnboardingStepper } from './onboarding-stepper';

interface OnboardingLayoutProps {
  currentStep: number;
  completedSteps: number[];
  onStepClick?: (step: number) => void;
  children: React.ReactNode;
}

export function OnboardingLayout({
  currentStep,
  completedSteps,
  onStepClick,
  children,
}: OnboardingLayoutProps) {
  return (
    <div className="flex min-h-screen bg-background">
      {/* Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-border lg:flex lg:flex-col">
        <div className="flex flex-col flex-1 px-4 py-8">
          {/* Logo */}
          <div className="mb-8 px-3">
            <Link
              to="/dashboard"
              className="inline-flex items-center gap-2 text-lg font-bold tracking-tight"
            >
              <img src="/logo.png" alt="" width={24} height={24} />
              Receptionist
            </Link>
          </div>

          <div className="mb-4 px-3">
            <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
              Setup
            </p>
          </div>

          <OnboardingStepper
            currentStep={currentStep}
            completedSteps={completedSteps}
            onStepClick={onStepClick}
          />
        </div>
      </aside>

      {/* Main content */}
      <div className="flex flex-1 flex-col">
        {/* Top bar */}
        <header className="flex h-14 items-center justify-between border-b border-border px-6">
          {/* Mobile logo */}
          <Link
            to="/dashboard"
            className="inline-flex items-center gap-2 text-base font-bold tracking-tight lg:hidden"
          >
            <img src="/logo.png" alt="" width={20} height={20} />
            Receptionist
          </Link>
          <div className="hidden lg:block" />

          <Button variant="ghost" size="sm" asChild>
            <Link to="/dashboard">
              <X className="mr-1.5 h-4 w-4" />
              Save &amp; Exit
            </Link>
          </Button>
        </header>

        {/* Page content */}
        <main className="flex flex-1 flex-col items-center px-4 py-10">
          <div className="w-full max-w-2xl">{children}</div>
        </main>
      </div>
    </div>
  );
}
