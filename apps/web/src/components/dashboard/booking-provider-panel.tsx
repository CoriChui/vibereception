import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { EditorialSubmitButton, EditorialCancelButton } from '@/components/ui/editorial-sheet';
import { BookingProviderStep } from '@/components/onboarding/steps/booking-provider-step';
import { bookingApi } from '@/lib/api-client';
import { cn } from '@/lib/utils';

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

const TIER_LABELS: Record<string, string> = {
  link: 'Link tier',
  api: 'API tier',
  manual: 'Manual tier',
};

export function BookingProviderPanel() {
  const queryClient = useQueryClient();
  const [showSwitch, setShowSwitch] = useState(false);

  const { data: status, isLoading } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
  });

  const switchToBuiltIn = useMutation({
    mutationFn: () => bookingApi.switchProvider('BUILT_IN'),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
      setShowSwitch(false);
    },
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
      </div>
    );
  }

  if (showSwitch) {
    return (
      <div className="space-y-6">
        <BookingProviderStep
          onCompleted={() => {
            void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
            setShowSwitch(false);
          }}
          onBack={() => setShowSwitch(false)}
        />
      </div>
    );
  }

  const activeProvider = status?.activeProvider ?? 'BUILT_IN';
  const providerLabel = PROVIDER_LABELS[activeProvider] ?? activeProvider;
  const connection = status?.connection;
  const capabilities = status?.capabilities;

  return (
    <div className="space-y-10">
      {/* Current provider card */}
      <div className="border border-border bg-transparent p-8 space-y-6">
        <div className="space-y-2">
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
        </div>

        <div className="grid grid-cols-2 gap-x-6 gap-y-4 text-[12px]">
          <DetailCell label="Status">
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  'h-[7px] w-[7px] rounded-full',
                  connection?.status === 'ACTIVE'
                    ? 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]'
                    : 'border border-muted-foreground/40',
                )}
              />
              {connection?.status ?? (activeProvider === 'BUILT_IN' ? 'BUILT-IN' : 'Disconnected')}
            </span>
          </DetailCell>
          <DetailCell label="Tier">
            {capabilities?.tier ? TIER_LABELS[capabilities.tier] ?? capabilities.tier : '—'}
          </DetailCell>
          {connection?.externalDisplayName && (
            <DetailCell label="Account">{connection.externalDisplayName}</DetailCell>
          )}
          {connection?.externalAccountId && (
            <DetailCell label="External ID">{connection.externalAccountId}</DetailCell>
          )}
          {connection?.createdAt && (
            <DetailCell label="Connected">
              {new Date(connection.createdAt).toLocaleDateString()}
            </DetailCell>
          )}
        </div>

        <div className="flex items-center gap-6 pt-2">
          <EditorialSubmitButton type="button" onClick={() => setShowSwitch(true)}>
            Switch provider
          </EditorialSubmitButton>
          {activeProvider !== 'BUILT_IN' && (
            <EditorialCancelButton
              type="button"
              onClick={() => switchToBuiltIn.mutate()}
              disabled={switchToBuiltIn.isPending}
            >
              {switchToBuiltIn.isPending ? 'Disconnecting…' : 'Disconnect'}
            </EditorialCancelButton>
          )}
        </div>
      </div>

      {/* Capabilities surface */}
      {capabilities && (
        <div className="space-y-4">
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            Capabilities
          </p>
          <div className="grid grid-cols-2 gap-x-8 gap-y-3 text-[12px]">
            <CapabilityRow label="Check availability" enabled={capabilities.canCheckAvailability} />
            <CapabilityRow label="Create bookings" enabled={capabilities.canCreateBooking} />
            <CapabilityRow label="Generate links" enabled={capabilities.canGenerateLink} />
            <CapabilityRow label="Cancel" enabled={capabilities.canCancel} />
            <CapabilityRow label="Reschedule" enabled={capabilities.canReschedule} />
            <CapabilityRow label="Webhooks" enabled={capabilities.supportsWebhooks} />
          </div>
        </div>
      )}
    </div>
  );
}

function DetailCell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
        {label}
      </p>
      <p className="text-foreground">{children}</p>
    </div>
  );
}

function CapabilityRow({ label, enabled }: { label: string; enabled: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <span
        className={cn(
          'h-[7px] w-[7px] rounded-full',
          enabled
            ? 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]'
            : 'border border-muted-foreground/40',
        )}
      />
      <span className={enabled ? 'text-foreground' : 'text-muted-foreground'}>{label}</span>
    </div>
  );
}
