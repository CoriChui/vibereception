import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  ChevronLeft,
  AlertTriangle,
  Pencil,
  Loader2,
  Instagram,
  Calendar,
  Store,
  Scissors,
  Bot,
} from 'lucide-react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { salonApi, instagramApi, calendlyApi, ApiClientError } from '@/lib/api-client';
import { useOnboarding } from '@/lib/hooks/use-onboarding';

// ── Constants ─────────────────────────────────────────────────────────────────

const ONBOARDING_STORAGE_KEY = 'onboarding-state';

// Steps that MUST be completed before activation (indices match useOnboarding steps)
const REQUIRED_STEPS = [0, 1, 2, 4] as const;

const STEP_LABELS: Record<number, string> = {
  0: 'Salon Profile',
  1: 'Services',
  2: 'Instagram',
  3: 'Calendly',
  4: 'AI Tone',
};

// ── Component props ───────────────────────────────────────────────────────────

interface ReviewActivateStepProps {
  onBack: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function ReviewActivateStep({ onBack }: ReviewActivateStepProps) {
  const navigate = useNavigate();
  const { completedSteps, salonId, goToStep, resetOnboarding } = useOnboarding();

  // ── Data queries ────────────────────────────────────────────────────────
  const { data: salon, isLoading: isSalonLoading } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
    retry: (failureCount, error) => {
      if (error instanceof ApiClientError && error.status === 404) return false;
      return failureCount < 2;
    },
  });

  const effectiveSalonId = salon?.id ?? salonId;

  const { data: instagramConnection, isLoading: isInstagramLoading } = useQuery({
    queryKey: ['instagram-status', effectiveSalonId],
    queryFn: () => instagramApi.getInstagramStatus(effectiveSalonId!),
    enabled: !!effectiveSalonId,
  });

  const { data: calendlyConnection, isLoading: isCalendlyLoading } = useQuery({
    queryKey: ['calendly-status', effectiveSalonId],
    queryFn: () => calendlyApi.getCalendlyStatus(effectiveSalonId!),
    enabled: !!effectiveSalonId,
  });

  const isLoading = isSalonLoading || isInstagramLoading || isCalendlyLoading;

  // ── Validation ───────────────────────────────────────────────────────────
  const missingRequired = REQUIRED_STEPS.filter((step) => !completedSteps.includes(step));
  const canActivate = missingRequired.length === 0;

  // ── Handlers ─────────────────────────────────────────────────────────────
  function handleActivate() {
    if (!canActivate) return;
    resetOnboarding();
    localStorage.removeItem(ONBOARDING_STORAGE_KEY);
    void navigate('/dashboard');
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  const services = salon?.services ?? [];

  function truncate(text: string | null | undefined, max = 80): string {
    if (!text) return '';
    return text.length > max ? `${text.slice(0, max)}…` : text;
  }

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Review &amp; Activate</CardTitle>
        <CardDescription>
          Check everything looks good, then activate your AI receptionist.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {isLoading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <>
            {/* ── Warning banner ─────────────────────────────────────────── */}
            {!canActivate && (
              <div className="flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="space-y-1">
                  <p className="font-medium">Some required steps are incomplete</p>
                  <p className="text-destructive/80">
                    Please complete:{' '}
                    {missingRequired.map((s) => STEP_LABELS[s]).join(', ')}
                  </p>
                </div>
              </div>
            )}

            {/* ── Summary sections ─────────────────────────────────────── */}
            <div className="space-y-4">
              {/* 1. Salon Profile */}
              <SummarySection
                icon={<Store className="h-4 w-4" />}
                title="Salon Profile"
                completed={completedSteps.includes(0)}
                onEdit={() => goToStep(0)}
              >
                {salon ? (
                  <ul className="space-y-0.5 text-sm text-muted-foreground">
                    <li>
                      <span className="font-medium text-foreground">{salon.name}</span>
                    </li>
                    {salon.phone && <li>Phone: {salon.phone}</li>}
                    {salon.timezone && <li>Timezone: {salon.timezone}</li>}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground italic">Not configured yet</p>
                )}
              </SummarySection>

              <Separator />

              {/* 2. Services */}
              <SummarySection
                icon={<Scissors className="h-4 w-4" />}
                title="Services"
                completed={completedSteps.includes(1)}
                onEdit={() => goToStep(1)}
              >
                {services.length > 0 ? (
                  <ul className="space-y-1 text-sm text-muted-foreground">
                    {services.map((service) => (
                      <li key={service.id} className="flex items-center justify-between">
                        <span className="font-medium text-foreground">{service.name}</span>
                        <span>${parseFloat(service.price).toFixed(2)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground italic">No services added</p>
                )}
              </SummarySection>

              <Separator />

              {/* 3. Instagram */}
              <SummarySection
                icon={<Instagram className="h-4 w-4" />}
                title="Instagram"
                completed={completedSteps.includes(2)}
                onEdit={() => goToStep(2)}
              >
                {instagramConnection ? (
                  <div className="flex items-center gap-2 text-sm">
                    <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />
                    <span className="text-muted-foreground">
                      Connected as{' '}
                      <span className="font-medium text-foreground">
                        @{instagramConnection.instagramUsername}
                      </span>
                    </span>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground italic">Not connected</p>
                )}
              </SummarySection>

              <Separator />

              {/* 4. Calendly */}
              <SummarySection
                icon={<Calendar className="h-4 w-4" />}
                title="Calendly"
                completed={completedSteps.includes(3)}
                onEdit={() => goToStep(3)}
                optional
              >
                {calendlyConnection ? (
                  <div className="flex items-center gap-2 text-sm">
                    <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />
                    <span className="text-muted-foreground">
                      Connected as{' '}
                      <span className="font-medium text-foreground">
                        {calendlyConnection.calendlyUsername}
                      </span>
                    </span>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground italic">Skipped</p>
                )}
              </SummarySection>

              <Separator />

              {/* 5. AI Tone */}
              <SummarySection
                icon={<Bot className="h-4 w-4" />}
                title="AI Tone"
                completed={completedSteps.includes(4)}
                onEdit={() => goToStep(4)}
              >
                {salon?.tone ? (
                  <p className="text-sm text-muted-foreground">{truncate(salon.tone)}</p>
                ) : (
                  <p className="text-sm text-muted-foreground italic">Using default tone</p>
                )}
              </SummarySection>
            </div>

            {/* ── Actions ───────────────────────────────────────────────── */}
            <div className="flex items-center justify-between pt-2">
              <Button variant="ghost" onClick={onBack} className="gap-1.5">
                <ChevronLeft className="h-4 w-4" />
                Back
              </Button>

              <Button
                onClick={handleActivate}
                disabled={!canActivate}
                size="lg"
                className="gap-2"
              >
                <CheckCircle2 className="h-4 w-4" />
                Activate AI Receptionist
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ── SummarySection sub-component ─────────────────────────────────────────────

interface SummarySectionProps {
  icon: React.ReactNode;
  title: string;
  completed: boolean;
  onEdit: () => void;
  optional?: boolean;
  children: React.ReactNode;
}

function SummarySection({
  icon,
  title,
  completed,
  onEdit,
  optional = false,
  children,
}: SummarySectionProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground">{icon}</span>
          <span className="text-sm font-semibold text-foreground">{title}</span>
          {optional && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              Optional
            </span>
          )}
          {completed && (
            <CheckCircle2 className="h-3.5 w-3.5 text-green-500" aria-label="Completed" />
          )}
        </div>

        <button
          type="button"
          onClick={onEdit}
          className="flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Pencil className="h-3 w-3" />
          Edit
        </button>
      </div>

      <div className="pl-6">{children}</div>
    </div>
  );
}
