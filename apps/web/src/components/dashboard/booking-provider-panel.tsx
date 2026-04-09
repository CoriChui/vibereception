import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { EditorialSubmitButton, EditorialCancelButton } from '@/components/ui/editorial-sheet';
import { useToast } from '@/components/ui/editorial-toast';
import {
  BookingProviderStep,
  BuiltInConnectForm,
} from '@/components/onboarding/steps/booking-provider-step';
import { bookingApi } from '@/lib/api-client';

/*
 * BookingProviderPanel — Settings → Booking tab.
 *
 * Shows the current active provider, lets the salon switch to a different
 * one (re-using the onboarding BookingProviderStep grid), exposes a
 * "re-import historical data" button for OAuth providers, and lists the
 * recent ImportJob history.
 *
 * MVP scope per HANDOFF.md: no inline ImportJob detail view — just a
 * summary list. The Smart Import flow already lives inside the
 * BookingProviderStep grid, so re-imports happen there.
 */

const PROVIDER_LABELS: Record<string, string> = {
  CALENDLY: 'Calendly',
  GOOGLE_CALENDAR: 'Google Calendar',
  SQUARE: 'Square Appointments',
  APPLE_CALENDAR: 'Apple Calendar',
  BUILT_IN: 'Built-in scheduler',
};

/**
 * Per-provider summary sentences shown in the settings panel in place of
 * the old developer-facing capabilities matrix. These describe, in plain
 * language, what the integration actually does for the salon — no jargon
 * about tiers, webhooks, or API capabilities.
 */
const PROVIDER_SUMMARIES: Record<string, string> = {
  CALENDLY:
    'Customers receive a one-time scheduling link in their DM and book through Calendly\u2019s own interface. Availability is managed on Calendly\u2019s side; your dashboard reflects bookings once they\u2019re confirmed.',
  GOOGLE_CALENDAR:
    'The AI checks your Google Calendar for real-time availability and creates events directly when customers book. Customers get a Google Calendar invite automatically.',
  SQUARE:
    'The AI checks Square Appointments for real-time availability and creates bookings directly in your Square catalog. Existing customer records sync across both systems.',
  APPLE_CALENDAR:
    'The AI reads your iCloud calendar via CalDAV to check availability and writes new events when customers book. No invite emails \u2014 you\u2019ll see the event appear in your Apple Calendar apps.',
  BUILT_IN:
    'VibeReception\u2019s own scheduler uses your configured working hours to offer free slots and stores bookings in the dashboard. No external calendar is involved.',
};

type PanelView = 'summary' | 'switch' | 'disconnect';

const REFRESHABLE_PROVIDERS = new Set(['CALENDLY', 'GOOGLE_CALENDAR', 'SQUARE']);

export function BookingProviderPanel({ tz }: { tz?: string }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [view, setView] = useState<PanelView>('summary');

  const { data: status, isLoading } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
  });

  const refreshMutation = useMutation({
    mutationFn: () => bookingApi.refreshBookings(),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      toast({
        message:
          result.imported > 0
            ? `Synced ${result.imported} booking${result.imported !== 1 ? 's' : ''}.`
            : 'Already up to date.',
      });
    },
  });

  // Two entry points land the user on different views:
  //
  // - "Switch provider" → full BookingProviderStep grid, so the user can
  //   pick any other provider (OAuth or inline form).
  // - "Disconnect" → BuiltInConnectForm directly, because disconnecting
  //   an OAuth provider necessarily means falling back to Built-in, and
  //   Built-in requires business hours. Showing the hours editor is the
  //   honest "what's really happening" — a bare disconnect would hit
  //   MISSING_BUSINESS_HOURS on the backend with no recovery path.
  //
  // The BuiltInConnectForm's mutation already calls switchProvider('BUILT_IN')
  // on submit, which deletes the stale external connection row server-side
  // (see booking.service.ts switchProvider rule 3). So this flow is a true
  // disconnect — the Calendly/Google/Square row is removed.

  const backToSummary = () => setView('summary');
  const onProviderMutated = () => {
    void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
    backToSummary();
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
      </div>
    );
  }

  if (view === 'switch') {
    return (
      <div className="space-y-6">
        <BookingProviderStep onCompleted={onProviderMutated} onBack={backToSummary} />
      </div>
    );
  }

  if (view === 'disconnect') {
    const currentLabel =
      PROVIDER_LABELS[status?.activeProvider ?? 'BUILT_IN'] ?? 'the current provider';
    return (
      <div className="space-y-10">
        <div className="space-y-4">
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            Disconnect
          </p>
          <h2
            className="font-display text-[32px] font-light italic leading-tight text-foreground"
            style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
          >
            Disconnect {currentLabel}
          </h2>
          <div className="h-px w-12 bg-accent" />
          <p className="max-w-[520px] text-[13px] leading-relaxed text-muted-foreground">
            Disconnecting will remove the {currentLabel} connection and fall back to
            VibeReception&apos;s built-in scheduler. Confirm your working hours below &mdash; the
            built-in scheduler uses them to compute availability.
          </p>
        </div>
        <BuiltInConnectForm onSuccess={onProviderMutated} onCancel={backToSummary} />
      </div>
    );
  }

  const activeProvider = status?.activeProvider ?? 'BUILT_IN';
  const providerLabel = PROVIDER_LABELS[activeProvider] ?? activeProvider;
  const providerSummary = PROVIDER_SUMMARIES[activeProvider];
  const connection = status?.connection;
  // No "Status: Active" indicator here anymore — a salon can only have
  // one booking provider active at a time (enforced via the unique
  // constraint on BookingConnection.salonId), so showing it is
  // redundant. If a token goes bad (expired/revoked) we'll surface a
  // targeted warning callout instead of keeping a permanent dot on the
  // happy path. For now the backend auto-refreshes tokens before they
  // expire, so the "broken connection" state is rare in practice.

  return (
    <div className="space-y-10">
      {/* Current provider card */}
      <div className="space-y-8 border border-border bg-transparent p-8">
        {/* Title block follows the canonical editorial pattern used by
            PageHeader, OAuthConnectionCard, and EditorialSheetContent:
            kicker → serif title → accent hairline → italic subtitle.
            Keeping the order consistent across the app means every
            card/page reads with the same rhythm. */}
        <div className="space-y-3">
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            Active provider
          </p>
          <p
            className="font-display text-[26px] font-light italic leading-tight text-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
          >
            {providerLabel}
          </p>
          <div className="h-px w-12 bg-accent" />
          {providerSummary && (
            <p
              className="max-w-[480px] font-display text-[13px] font-light italic leading-relaxed text-muted-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
            >
              {providerSummary}
            </p>
          )}
        </div>

        {(connection?.externalDisplayName || connection?.createdAt) && (
          <div className="grid grid-cols-2 gap-x-6 gap-y-5">
            {connection?.externalDisplayName && (
              <DetailCell label="Account">{connection.externalDisplayName}</DetailCell>
            )}
            {connection?.createdAt && (
              <DetailCell label="Connected">
                {new Date(connection.createdAt).toLocaleDateString(undefined, {
                  year: 'numeric',
                  month: 'long',
                  day: 'numeric',
                  ...(tz && { timeZone: tz }),
                })}
              </DetailCell>
            )}
          </div>
        )}

        <div className="flex items-center gap-6 pt-2">
          <EditorialSubmitButton type="button" onClick={() => setView('switch')}>
            Switch provider
          </EditorialSubmitButton>
          {REFRESHABLE_PROVIDERS.has(activeProvider) && (
            <EditorialCancelButton
              type="button"
              onClick={() => refreshMutation.mutate()}
              disabled={refreshMutation.isPending}
            >
              {refreshMutation.isPending ? 'Refreshing...' : 'Refresh bookings'}
            </EditorialCancelButton>
          )}
          {activeProvider !== 'BUILT_IN' && (
            <EditorialCancelButton type="button" onClick={() => setView('disconnect')}>
              Disconnect
            </EditorialCancelButton>
          )}
        </div>
      </div>
    </div>
  );
}

function DetailCell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
        {label}
      </p>
      <p
        className="font-display text-[16px] font-light italic leading-snug text-foreground"
        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 340" }}
      >
        {children}
      </p>
    </div>
  );
}
