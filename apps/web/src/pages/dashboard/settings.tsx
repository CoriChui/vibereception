import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { EditorialSubmitButton } from '@/components/ui/editorial-sheet';
import { SalonProfileForm } from '@/components/salon/salon-profile-form';
import { ServicesCatalog } from '@/components/salon/services-catalog';
import { AiToneForm } from '@/components/salon/ai-tone-form';
import { OAuthConnectionCard } from '@/components/onboarding/steps/oauth-connection-card';
import { BookingProviderPanel } from '@/components/dashboard/booking-provider-panel';
import { salonApi, instagramApi, calendlyApi, billingApi } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { SalonProfileFormValues } from '@/components/salon/salon-profile-form';
import type { BusinessHours } from '@/components/onboarding/steps/business-hours-editor';

// ── Helpers ──────────────────────────────────────────────────────────────────

function getDaysRemaining(dateStr: string | null): number {
  if (!dateStr) return 0;
  const end = new Date(dateStr).getTime();
  const now = Date.now();
  return Math.max(0, Math.ceil((end - now) / (1000 * 60 * 60 * 24)));
}

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

// ── Settings page ─────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  // ── Salon query ──────────────────────────────────────────────────────────

  const { data: salon, isLoading: salonLoading } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  // ── Instagram ────────────────────────────────────────────────────────────

  const { data: instagramStatus, isLoading: instagramLoading } = useQuery({
    queryKey: ['instagram-status', salon?.id],
    queryFn: () => instagramApi.getInstagramStatus(salon!.id),
    enabled: !!salon?.id,
  });

  const instagramDisconnectMutation = useMutation({
    mutationFn: () => instagramApi.disconnectInstagram(salon!.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['instagram-status', salon?.id] });
    },
  });

  async function handleInstagramConnect() {
    if (!salon) return;
    const { url } = await instagramApi.getInstagramAuthUrl(salon.id);
    window.location.href = url;
  }

  // ── Calendly ─────────────────────────────────────────────────────────────

  const { data: calendlyStatus, isLoading: calendlyLoading } = useQuery({
    queryKey: ['calendly-status', salon?.id],
    queryFn: () => calendlyApi.getCalendlyStatus(salon!.id),
    enabled: !!salon?.id,
  });

  const calendlyDisconnectMutation = useMutation({
    mutationFn: () => calendlyApi.disconnectCalendly(salon!.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['calendly-status', salon?.id] });
    },
  });

  async function handleCalendlyConnect() {
    if (!salon) return;
    const { url } = await calendlyApi.getCalendlyAuthUrl(salon.id);
    window.location.href = url;
  }

  // ── Profile save ─────────────────────────────────────────────────────────

  const profileMutation = useMutation({
    mutationFn: (values: SalonProfileFormValues) =>
      salonApi.updateSalon(salon!.id, {
        name: values.name,
        description: values.description,
        phone: values.phone,
        address: values.address,
        timezone: values.timezone,
        businessHours: values.businessHours,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
    },
  });

  async function handleProfileSave(values: SalonProfileFormValues): Promise<void> {
    await profileMutation.mutateAsync(values);
  }

  // ── AI tone save ─────────────────────────────────────────────────────────

  const toneMutation = useMutation({
    mutationFn: (tone: string) => salonApi.updateSalon(salon!.id, { tone }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
    },
  });

  async function handleToneSave(tone: string): Promise<void> {
    await toneMutation.mutateAsync(tone);
  }

  // ── Billing ──────────────────────────────────────────────────────────────

  const billingPortalMutation = useMutation({
    mutationFn: () => billingApi.createPortalSession(),
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
  });

  // ── Subscription state ───────────────────────────────────────────────────

  const subscription = user?.subscriptions?.[0] ?? null;
  const subStatus = subscription?.status ?? null;
  const isTrialing = subStatus === 'trialing';
  const isActive = subStatus === 'active';
  const daysRemaining = isTrialing ? getDaysRemaining(subscription?.trialEnd ?? null) : 0;

  // ── Profile default values ───────────────────────────────────────────────

  const profileDefaultValues: Partial<SalonProfileFormValues> | undefined = salon
    ? {
        name: salon.name,
        description: salon.description ?? '',
        phone: salon.phone ?? '',
        address: salon.address ?? '',
        timezone: salon.timezone,
        businessHours: (salon.businessHours as BusinessHours) ?? undefined,
      }
    : undefined;

  // ── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="p-10 space-y-10 max-w-4xl">
      <header className="space-y-6">
        <h1
          className="font-display text-[44px] font-light leading-[0.9] tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          Settings
        </h1>
        <div className="h-px w-12 bg-accent" />
      </header>

      <Tabs defaultValue="profile">
        <TabsList>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="services">Services</TabsTrigger>
          <TabsTrigger value="integrations">Integrations</TabsTrigger>
          <TabsTrigger value="booking">Booking</TabsTrigger>
          <TabsTrigger value="ai">AI</TabsTrigger>
          <TabsTrigger value="billing">Billing</TabsTrigger>
        </TabsList>

        {/* ── Profile ── */}
        <TabsContent value="profile" className="mt-10 space-y-10">
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            Update your salon information, business hours, and contact details.
          </p>
          {salonLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
            </div>
          ) : (
            <SalonProfileForm
              defaultValues={profileDefaultValues}
              onSubmit={handleProfileSave}
              isPending={profileMutation.isPending}
              submitLabel="Save changes"
              error={profileMutation.error instanceof Error ? profileMutation.error : null}
            />
          )}
        </TabsContent>

        {/* ── Services ── */}
        <TabsContent value="services" className="mt-10 space-y-10">
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            Manage the services your salon offers. These are used by VibeReception to answer booking
            questions.
          </p>
          {salonLoading || !salon ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
            </div>
          ) : (
            <ServicesCatalog salonId={salon.id} />
          )}
        </TabsContent>

        {/* ── Integrations ── */}
        <TabsContent value="integrations" className="mt-10 space-y-10">
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            Connect the tools VibeReception needs to read DMs and book appointments.
          </p>
          <div className="space-y-6">
            {salonLoading || instagramLoading ? (
              <div className="flex items-center justify-center py-6">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
              </div>
            ) : (
              <OAuthConnectionCard
                platform="Instagram"
                description="Allow VibeReception to read and reply to Instagram Direct Messages."
                connected={!!instagramStatus}
                username={instagramStatus?.instagramUsername ?? null}
                onConnect={() => void handleInstagramConnect()}
                onDisconnect={() => instagramDisconnectMutation.mutate()}
                isLoading={instagramDisconnectMutation.isPending}
              />
            )}

            {salonLoading || calendlyLoading ? (
              <div className="flex items-center justify-center py-6">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
              </div>
            ) : (
              <OAuthConnectionCard
                platform="Calendly"
                description="Allow VibeReception to access your Calendly scheduling links."
                connected={!!calendlyStatus}
                username={calendlyStatus?.calendlyUsername ?? null}
                onConnect={() => void handleCalendlyConnect()}
                onDisconnect={() => calendlyDisconnectMutation.mutate()}
                isLoading={calendlyDisconnectMutation.isPending}
              />
            )}
          </div>
        </TabsContent>

        {/* ── Booking ── */}
        <TabsContent value="booking" className="mt-10 space-y-10">
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            Switch booking providers, re-import historical data, and review past Smart Imports.
          </p>
          <BookingProviderPanel />
        </TabsContent>

        {/* ── AI ── */}
        <TabsContent value="ai" className="mt-10 space-y-10">
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            Shape how VibeReception speaks on your behalf.
          </p>
          {salonLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
            </div>
          ) : (
            <AiToneForm
              defaultTone={salon?.tone ?? ''}
              salonName={salon?.name ?? ''}
              onSubmit={handleToneSave}
              isPending={toneMutation.isPending}
              submitLabel="Save changes"
            />
          )}
        </TabsContent>

        {/* ── Billing ── */}
        <TabsContent value="billing" className="mt-10 space-y-10">
          <p
            className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            Manage your plan and billing information.
          </p>

          <div className="space-y-6">
            {isTrialing && (
              <div className="flex items-start justify-between gap-4 border border-border p-4">
                <div className="space-y-2">
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="block h-1.5 w-1.5 rounded-full border border-muted-foreground/40"
                    />
                    <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                      Trial
                    </span>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Your free trial ends in{' '}
                    <span className="font-medium text-foreground">
                      {daysRemaining} day{daysRemaining !== 1 ? 's' : ''}
                    </span>
                    .
                    {subscription?.trialEnd && (
                      <> Trial expires on {formatDate(subscription.trialEnd)}.</>
                    )}
                  </p>
                </div>
              </div>
            )}

            {isActive && !isTrialing && (
              <div className="flex items-start justify-between gap-4 border border-border p-4">
                <div className="space-y-2">
                  <div className="flex items-center gap-3">
                    <span aria-hidden="true" className="block h-1.5 w-1.5 rounded-full bg-accent" />
                    <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                      Active
                    </span>
                  </div>
                  {subscription?.currentPeriodEnd && (
                    <p className="text-sm text-muted-foreground">
                      Current period ends on{' '}
                      <span className="font-medium text-foreground">
                        {formatDate(subscription.currentPeriodEnd)}
                      </span>
                      .
                    </p>
                  )}
                  {subscription?.cancelAtPeriodEnd && (
                    <p className="text-sm text-destructive">
                      Your subscription will cancel at the end of the billing period.
                    </p>
                  )}
                </div>
              </div>
            )}

            {!isTrialing && !isActive && (
              <div className="flex items-start justify-between gap-4 border border-border p-4">
                <div className="space-y-2">
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="block h-1.5 w-1.5 rounded-full border border-destructive"
                    />
                    <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                      Inactive
                    </span>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    You don&apos;t have an active subscription. Upgrade to unlock all features.
                  </p>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center border-t border-border pt-8">
            {(isActive || isTrialing) && (
              <EditorialSubmitButton
                type="button"
                onClick={() => billingPortalMutation.mutate()}
                loading={billingPortalMutation.isPending}
              >
                Manage billing
              </EditorialSubmitButton>
            )}
            {!isActive && !isTrialing && (
              <EditorialSubmitButton
                type="button"
                onClick={() => billingPortalMutation.mutate()}
                loading={billingPortalMutation.isPending}
              >
                Upgrade plan
              </EditorialSubmitButton>
            )}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
