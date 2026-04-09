import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import {
  EditorialField,
  EditorialInput,
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialTextarea,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import { bookingApi, salonApi, type SwitchProviderResult } from '@/lib/api-client';
import { useToast } from '@/components/ui/editorial-toast';
import { ServicesCatalog } from '@/components/salon/services-catalog';
import { cn } from '@/lib/utils';
import {
  BusinessHoursEditor,
  DEFAULT_BUSINESS_HOURS,
  type BusinessHours,
} from './business-hours-editor';

/*
 * BookingProviderStep — onboarding step where the salon picks ONE booking
 * provider. Five first-class tiles + Built-in default + Smart Import
 * fallback + Fresha docs flow.
 *
 * Calendly / Google Calendar / Square: OAuth redirect (uses
 * bookingApi.getAuthUrl, then full-page navigation back to onboarding).
 * Apple: inline ASP form (the wizard with screenshots is intentionally
 * minimal per HANDOFF.md — guided walkthrough can be a polish pass later).
 * Built-in: just calls bookingApi.switchProvider('BUILT_IN').
 * Fresha: documentation flow that captures the public booking URL +
 * routes the user to Google Calendar OAuth (Fresha → Google sync).
 * Smart Import: paste-text or CSV-text fallback for unsupported systems.
 */

const ONBOARDING_FLAG = 'onboarding-in-progress';

type ProviderId = 'CALENDLY' | 'GOOGLE_CALENDAR' | 'SQUARE' | 'APPLE_CALENDAR' | 'BUILT_IN';

interface ProviderTile {
  id: ProviderId | 'FRESHA' | 'SMART_IMPORT';
  title: string;
  blurb: string;
}

const TILES: ProviderTile[] = [
  {
    id: 'CALENDLY',
    title: 'Calendly',
    blurb: 'Send self-serve booking links from every conversation.',
  },
  {
    id: 'GOOGLE_CALENDAR',
    title: 'Google Calendar',
    blurb: 'Direct API booking with full availability sync.',
  },
  {
    id: 'SQUARE',
    title: 'Square Appointments',
    blurb: 'Two-way sync with Square Bookings + Customers.',
  },
  {
    id: 'APPLE_CALENDAR',
    title: 'Apple Calendar',
    blurb: 'iCloud sync via app-specific password.',
  },
  {
    id: 'FRESHA',
    title: 'Fresha',
    blurb: 'Bridge through Google Calendar (no Fresha API).',
  },
  {
    id: 'BUILT_IN',
    title: 'Built-in scheduler',
    blurb: 'Use VibeReception as your only calendar.',
  },
];

const PROVIDER_LABELS: Record<string, string> = Object.fromEntries(
  TILES.filter((t) => t.id !== 'FRESHA' && t.id !== 'SMART_IMPORT').map((t) => [t.id, t.title]),
);

interface BookingProviderStepProps {
  onCompleted: () => void;
  /**
   * Optional back handler. Omit when used inside onboarding (no backward
   * navigation). Provide when used inside Settings → Booking panel, where
   * "back" cancels the provider-switch view and returns to the summary.
   */
  onBack?: () => void;
}

export function BookingProviderStep({ onCompleted, onBack }: BookingProviderStepProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [pickedTile, setPickedTile] = useState<ProviderTile['id'] | null>(null);

  const { data: status, isLoading: isStatusLoading } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
  });

  // Auto-advance if a non-BUILT_IN provider is already connected.
  // Only in onboarding mode (no onBack handler) — in Settings the user
  // explicitly asked to switch providers, so we must render the grid
  // even when a connection already exists. Otherwise Switch/Disconnect
  // become inert (the step immediately fires onCompleted and unmounts).
  useEffect(() => {
    if (onBack) return;
    if (status?.connection && status.activeProvider !== 'BUILT_IN') {
      onCompleted();
    }
  }, [status?.connection, status?.activeProvider, onCompleted, onBack]);

  const oauthMutation = useMutation({
    mutationFn: async (provider: ProviderId) => {
      const { url } = await bookingApi.getAuthUrl(provider);
      localStorage.setItem(ONBOARDING_FLAG, 'true');
      window.location.href = url;
    },
  });

  const switchMutation = useMutation({
    mutationFn: (provider: ProviderId) => bookingApi.switchProvider(provider),
    onSuccess: (result: SwitchProviderResult) => {
      void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
      const label = PROVIDER_LABELS[result.activeProvider] ?? result.activeProvider;
      if (result.reactivatedCount > 0) {
        toast({
          message: `Your ${result.reactivatedCount} ${label} service${result.reactivatedCount === 1 ? '' : 's'} are active again.`,
        });
      } else if (result.needsImport) {
        toast({
          message: `Connected to ${label}. Import your services to start booking.`,
          action: { label: 'Import services', onClick: () => {} },
        });
      }
      onCompleted();
    },
  });

  function handleTileClick(id: ProviderTile['id']) {
    if (id === 'CALENDLY' || id === 'GOOGLE_CALENDAR' || id === 'SQUARE') {
      oauthMutation.mutate(id);
      return;
    }
    // BUILT_IN / APPLE_CALENDAR / FRESHA / SMART_IMPORT all use inline forms.
    // Built-in reveals the business hours editor below the grid because
    // the built-in scheduler needs hours to compute availability.
    setPickedTile(id);
  }

  const isLoading = isStatusLoading || oauthMutation.isPending || switchMutation.isPending;

  return (
    <div className="space-y-10">
      <header className="space-y-3">
        <h2
          className="font-display text-[28px] font-light leading-tight tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          Pick your booking system
        </h2>
        <div className="h-px w-8 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          VibeReception books appointments through whichever calendar you already use. Pick one. You
          can switch later from settings.
        </p>
      </header>

      {oauthMutation.isError && (
        <EditorialFormError>
          Could not start the connection — try again or pick a different provider.
        </EditorialFormError>
      )}

      {/* Provider tile grid */}
      <div className="grid grid-cols-2 gap-px bg-border">
        {TILES.map((tile) => (
          <button
            key={tile.id}
            type="button"
            onClick={() => handleTileClick(tile.id)}
            disabled={isLoading}
            className={cn(
              'group flex flex-col items-start gap-2 bg-background p-6 text-left transition-colors',
              'hover:bg-accent/[0.04] disabled:cursor-not-allowed disabled:opacity-50',
            )}
          >
            <div className="flex w-full items-start justify-between gap-4">
              <span className="text-[14px] font-medium text-foreground">{tile.title}</span>
              {status?.activeProvider === tile.id && (
                <span className="h-[7px] w-[7px] shrink-0 rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]" />
              )}
            </div>
            <p className="text-[12px] leading-relaxed text-muted-foreground">{tile.blurb}</p>
          </button>
        ))}
      </div>

      {/* Smart Import as a quieter fallback row */}
      <button
        type="button"
        onClick={() => setPickedTile('SMART_IMPORT')}
        disabled={isLoading}
        className="flex w-full items-center justify-between border-t border-border pt-6 text-left transition-colors hover:text-foreground"
      >
        <div className="space-y-1">
          <p className="text-[14px] font-medium text-foreground">
            Use a different system (Vagaro, Booksy, Mindbody, StyleSeat…)
          </p>
          <p className="text-[12px] text-muted-foreground">
            Paste a CSV or your client list — we'll import it via Smart Import.
          </p>
        </div>
        <span className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
          Smart Import →
        </span>
      </button>

      {/* Inline forms for picked tiles */}
      {pickedTile === 'BUILT_IN' && (
        <BuiltInConnectWithServices
          onCompleted={() => {
            void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
            void queryClient.invalidateQueries({ queryKey: ['salon', 'me'] });
            void queryClient.invalidateQueries({ queryKey: ['salon'] });
            onCompleted();
          }}
          onCancel={() => setPickedTile(null)}
        />
      )}
      {pickedTile === 'APPLE_CALENDAR' && (
        <AppleConnectForm
          onSuccess={() => {
            void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
            onCompleted();
          }}
          onCancel={() => setPickedTile(null)}
        />
      )}
      {pickedTile === 'FRESHA' && (
        <FreshaConnectForm
          onSuccess={() => {
            // Fresha routes through Google Calendar OAuth — kick that off after capture
            oauthMutation.mutate('GOOGLE_CALENDAR');
          }}
          onCancel={() => setPickedTile(null)}
        />
      )}
      {pickedTile === 'SMART_IMPORT' && (
        <SmartImportForm
          onSuccess={() => {
            void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
            onCompleted();
          }}
          onCancel={() => setPickedTile(null)}
        />
      )}

      <div className="flex items-center justify-between border-t border-border pt-8">
        {onBack ? (
          <EditorialCancelButton type="button" onClick={onBack}>
            ← Back
          </EditorialCancelButton>
        ) : (
          <span />
        )}
        <EditorialCancelButton type="button" onClick={onCompleted}>
          Skip for now
        </EditorialCancelButton>
      </div>
    </div>
  );
}

// ── Built-in inline business hours form ───────────────────────────

/**
 * When the user picks "Built-in scheduler", reveal this inline editor
 * instead of switching immediately. The built-in scheduler needs working
 * hours to compute free slots — without them, availability queries
 * return empty and the AI can never offer a time.
 *
 * On submit we:
 *   1. PATCH the salon with the new businessHours
 *   2. call /api/booking/switch with provider='BUILT_IN' (which now
 *      validates that businessHours is set — step 1 must happen first)
 *   3. fire onSuccess() which invalidates queries + advances the step
 *
 * Exported because the Settings → Booking panel renders it directly as
 * the Disconnect flow: clicking Disconnect should land the user on the
 * hours editor, not on the full provider grid.
 */
export function BuiltInConnectForm({
  onSuccess,
  onCancel,
}: {
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const [hours, setHours] = useState<BusinessHours>(DEFAULT_BUSINESS_HOURS);

  // Prefill from the salon row if hours were already set previously
  // (e.g. user went through this flow before and is revisiting).
  const { data: salon } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
  });
  useEffect(() => {
    const saved = salon?.businessHours as BusinessHours | null | undefined;
    if (saved && Object.keys(saved).length > 0) {
      setHours(saved);
    }
  }, [salon?.businessHours]);

  const { toast } = useToast();
  const mutation = useMutation({
    mutationFn: async () => {
      if (!salon?.id) throw new Error('Salon not loaded');
      await salonApi.updateSalon(salon.id, { businessHours: hours });
      return bookingApi.switchProvider('BUILT_IN');
    },
    onSuccess: () => {
      toast({ message: 'Switched to built-in scheduler.' });
      onSuccess();
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  const errorMessage = mutation.error instanceof Error ? mutation.error.message : null;

  return (
    <form onSubmit={handleSubmit} className="space-y-6 border border-border bg-transparent p-8">
      <div className="space-y-2">
        <h3
          className="font-display text-[22px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          Set your working hours
        </h3>
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          VibeReception's built-in scheduler will offer appointments only inside these hours. You
          can change them later from Settings → Booking.
        </p>
      </div>

      <EditorialField label="Weekly hours">
        <BusinessHoursEditor value={hours} onChange={setHours} />
      </EditorialField>

      {errorMessage && <EditorialFormError>{errorMessage}</EditorialFormError>}

      <div className="flex items-center justify-end gap-6 pt-2">
        <EditorialCancelButton type="button" onClick={onCancel}>
          Cancel
        </EditorialCancelButton>
        <EditorialSubmitButton type="submit" loading={mutation.isPending} loadingText="Saving">
          Use Built-in scheduler
        </EditorialSubmitButton>
      </div>
    </form>
  );
}

// ── Built-in: business hours + services in one flow ──────────────

function BuiltInConnectWithServices({
  onCompleted,
  onCancel,
}: {
  onCompleted: () => void;
  onCancel: () => void;
}) {
  const [phase, setPhase] = useState<'hours' | 'services'>('hours');

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
    enabled: phase === 'services',
  });

  if (phase === 'hours') {
    return <BuiltInConnectForm onSuccess={() => setPhase('services')} onCancel={onCancel} />;
  }

  const salonId = salon?.id ?? '';
  const serviceCount = salon?.services?.length ?? 0;

  return (
    <div className="space-y-6 border border-border bg-transparent p-8">
      <div className="space-y-2">
        <h3
          className="font-display text-[22px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          Add your services
        </h3>
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          These are the services your AI receptionist will offer. Add at least one.
        </p>
      </div>

      {salonId && <ServicesCatalog salonId={salonId} />}

      <div className="flex items-center justify-end gap-3 border-t border-border pt-6">
        <EditorialCancelButton type="button" onClick={() => setPhase('hours')}>
          Back
        </EditorialCancelButton>
        <EditorialSubmitButton type="button" onClick={onCompleted} disabled={serviceCount === 0}>
          Continue
        </EditorialSubmitButton>
      </div>
    </div>
  );
}

// ── Apple inline ASP form ──────────────────────────────────────────

function AppleConnectForm({
  onSuccess,
  onCancel,
}: {
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const [appleId, setAppleId] = useState('');
  const [asp, setAsp] = useState('');

  const mutation = useMutation({
    mutationFn: () => bookingApi.connectApple(appleId, asp),
    onSuccess,
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6 border border-border bg-transparent p-8">
      <div className="space-y-2">
        <h3
          className="font-display text-[22px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          Connect Apple Calendar
        </h3>
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          Apple Calendar uses an app-specific password instead of OAuth. Generate one at{' '}
          <a
            href="https://appleid.apple.com/account/manage"
            target="_blank"
            rel="noreferrer"
            className="text-accent underline underline-offset-2"
          >
            appleid.apple.com
          </a>{' '}
          → Sign-In and Security → App-Specific Passwords. Label it "VibeReception".
        </p>
      </div>

      <EditorialField label="Apple ID" htmlFor="apple-id">
        <EditorialInput
          id="apple-id"
          type="email"
          value={appleId}
          onChange={(e) => setAppleId(e.target.value)}
          placeholder="you@icloud.com"
          required
        />
      </EditorialField>

      <EditorialField label="App-specific password" htmlFor="apple-asp">
        <EditorialInput
          id="apple-asp"
          type="password"
          value={asp}
          onChange={(e) => setAsp(e.target.value)}
          placeholder="xxxx-xxxx-xxxx-xxxx"
          required
        />
      </EditorialField>

      {mutation.isError && (
        <EditorialFormError>
          Apple did not accept those credentials. Double-check the password.
        </EditorialFormError>
      )}

      <div className="flex items-center justify-end gap-6 pt-2">
        <EditorialCancelButton type="button" onClick={onCancel}>
          Cancel
        </EditorialCancelButton>
        <EditorialSubmitButton type="submit" loading={mutation.isPending} loadingText="Connecting">
          Connect Apple
        </EditorialSubmitButton>
      </div>
    </form>
  );
}

// ── Fresha capture form ────────────────────────────────────────────

function FreshaConnectForm({
  onSuccess,
  onCancel,
}: {
  onSuccess: () => void;
  onCancel: () => void;
}) {
  // Fresha doesn't expose a public API for third parties — the connection is
  // a documentation flow. We capture the user's public booking URL so the AI
  // can hand off to it, then we redirect them through Google Calendar OAuth
  // (Fresha → native Google sync → us).
  const [bookingUrl, setBookingUrl] = useState('');

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!bookingUrl.trim()) return;
    // We deliberately don't persist the Fresha URL for MVP — Settings has a
    // dedicated panel for that. Just chain into Google OAuth so the user
    // ends up on the correct provider.
    onSuccess();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6 border border-border bg-transparent p-8">
      <div className="space-y-2">
        <h3
          className="font-display text-[22px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          Connect Fresha
        </h3>
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          Fresha doesn't have a public API for third parties. To use it with VibeReception:
        </p>
        <ol className="ml-4 list-decimal space-y-1 text-[12px] text-muted-foreground">
          <li>Open Fresha → Settings → Integrations → Google Calendar</li>
          <li>Enable two-way sync to your business Google account</li>
          <li>Paste your Fresha public booking page URL below</li>
          <li>Then click Continue — we'll connect Google Calendar next</li>
        </ol>
      </div>

      <EditorialField label="Fresha booking URL" htmlFor="fresha-url">
        <EditorialInput
          id="fresha-url"
          type="url"
          value={bookingUrl}
          onChange={(e) => setBookingUrl(e.target.value)}
          placeholder="https://www.fresha.com/your-salon"
          required
        />
      </EditorialField>

      <div className="flex items-center justify-end gap-6 pt-2">
        <EditorialCancelButton type="button" onClick={onCancel}>
          Cancel
        </EditorialCancelButton>
        <EditorialSubmitButton type="submit">Continue → Google Calendar</EditorialSubmitButton>
      </div>
    </form>
  );
}

// ── Smart Import paste form ────────────────────────────────────────

function SmartImportForm({ onSuccess, onCancel }: { onSuccess: () => void; onCancel: () => void }) {
  const [text, setText] = useState('');
  const [source, setSource] = useState<'SMART_IMPORT_CSV' | 'SMART_IMPORT_PASTE'>(
    'SMART_IMPORT_PASTE',
  );
  const [jobId, setJobId] = useState<string | null>(null);

  const uploadMutation = useMutation({
    mutationFn: () => bookingApi.smartImportUpload({ source, rawText: text }),
    onSuccess: (job) => setJobId(job.jobId),
  });

  // Poll for the staged preview
  const { data: job } = useQuery({
    queryKey: ['smart-import', jobId],
    queryFn: () => (jobId ? bookingApi.smartImportJob(jobId) : null),
    enabled: !!jobId,
    refetchInterval: (q) => {
      const status = (q.state.data as { status?: string } | null)?.status;
      return status === 'AWAITING_PREVIEW' || status === 'COMPLETED' || status === 'FAILED'
        ? false
        : 2000;
    },
  });

  const commitMutation = useMutation({
    mutationFn: () => (jobId ? bookingApi.smartImportCommit(jobId) : Promise.reject()),
    onSuccess,
  });

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setText(String(reader.result ?? ''));
      setSource('SMART_IMPORT_CSV');
    };
    reader.readAsText(file);
  }

  const previewBookings = (job?.preview as { bookings?: unknown[] } | null)?.bookings ?? [];

  return (
    <div className="space-y-6 border border-border bg-transparent p-8">
      <div className="space-y-2">
        <h3
          className="font-display text-[22px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          Smart Import
        </h3>
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          Upload a CSV exported from Vagaro / Booksy / Mindbody / StyleSeat / etc., or paste a
          plain-text appointment list. We'll extract bookings via AI and show you a preview before
          anything is saved.
        </p>
      </div>

      {!jobId && (
        <>
          <EditorialField label="CSV file" htmlFor="csv-file" optional>
            <input
              id="csv-file"
              type="file"
              accept=".csv,text/csv,text/plain"
              onChange={handleFileChange}
              className="block text-[12px] text-muted-foreground file:mr-4 file:border-0 file:bg-transparent file:text-[10px] file:font-medium file:uppercase file:tracking-[0.22em] file:text-foreground hover:file:text-accent"
            />
          </EditorialField>
          <EditorialField label="Or paste appointments" htmlFor="paste">
            <EditorialTextarea
              id="paste"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setSource('SMART_IMPORT_PASTE');
              }}
              placeholder="Sarah Smith, haircut, Thursday 2pm, sarah@example.com&#10;..."
              rows={6}
            />
          </EditorialField>
          {uploadMutation.isError && (
            <EditorialFormError>Upload failed — please try again.</EditorialFormError>
          )}
          <div className="flex items-center justify-end gap-6">
            <EditorialCancelButton type="button" onClick={onCancel}>
              Cancel
            </EditorialCancelButton>
            <EditorialSubmitButton
              type="button"
              onClick={() => uploadMutation.mutate()}
              loading={uploadMutation.isPending}
              loadingText="Uploading"
            >
              Upload
            </EditorialSubmitButton>
          </div>
        </>
      )}

      {jobId && job && (
        <div className="space-y-4">
          <p className="text-[12px] text-muted-foreground">
            Status:{' '}
            <span className="text-foreground">{job.status.replace('_', ' ').toLowerCase()}</span>
          </p>
          {job.status === 'RUNNING' || job.status === 'PENDING' ? (
            <div className="flex items-center gap-3 text-[12px] text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
              Extracting bookings…
            </div>
          ) : null}
          {job.status === 'AWAITING_PREVIEW' && (
            <>
              <p className="text-[12px] text-foreground">
                Found {previewBookings.length} booking{previewBookings.length !== 1 ? 's' : ''}.
                Review and confirm below.
              </p>
              <p className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
                By committing you consent to importing these records into your Customer + Booking
                tables.
              </p>
              <div className="flex items-center justify-end gap-6">
                <EditorialCancelButton type="button" onClick={onCancel}>
                  Discard
                </EditorialCancelButton>
                <EditorialSubmitButton
                  type="button"
                  onClick={() => commitMutation.mutate()}
                  loading={commitMutation.isPending}
                  loadingText="Importing"
                >
                  Import {previewBookings.length}
                </EditorialSubmitButton>
              </div>
            </>
          )}
          {job.status === 'FAILED' && (
            <EditorialFormError>{job.errorMessage ?? 'Import failed'}</EditorialFormError>
          )}
        </div>
      )}
    </div>
  );
}
