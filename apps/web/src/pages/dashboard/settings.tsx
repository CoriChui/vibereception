import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, ExternalLink } from 'lucide-react';

import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { SalonProfileForm } from '@/components/salon/salon-profile-form';
import { ServicesCatalog } from '@/components/salon/services-catalog';
import { AiToneForm } from '@/components/salon/ai-tone-form';
import { OAuthConnectionCard } from '@/components/onboarding/steps/oauth-connection-card';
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
    <div className="p-6 space-y-6 max-w-3xl">
      <h1 className="text-2xl font-bold">Settings</h1>

      <Tabs defaultValue="profile">
        <TabsList>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="services">Services</TabsTrigger>
          <TabsTrigger value="integrations">Integrations</TabsTrigger>
          <TabsTrigger value="ai">AI</TabsTrigger>
          <TabsTrigger value="billing">Billing</TabsTrigger>
        </TabsList>

        {/* ── Profile ── */}
        <TabsContent value="profile" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Salon Profile</CardTitle>
              <CardDescription>
                Update your salon information, business hours, and contact details.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {salonLoading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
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
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Services ── */}
        <TabsContent value="services" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Services Catalog</CardTitle>
              <CardDescription>
                Manage the services your salon offers. These are used by the AI to answer booking
                questions.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {salonLoading || !salon ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : (
                <ServicesCatalog salonId={salon.id} />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Integrations ── */}
        <TabsContent value="integrations" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Instagram</CardTitle>
              <CardDescription>
                Connect your Instagram account so the AI can respond to DMs on your behalf.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {salonLoading || instagramLoading ? (
                <div className="flex items-center justify-center py-6">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : (
                <OAuthConnectionCard
                  platform="Instagram"
                  description="Allow the AI Receptionist to read and reply to Instagram Direct Messages."
                  connected={!!instagramStatus}
                  username={instagramStatus?.instagramUsername ?? null}
                  onConnect={() => void handleInstagramConnect()}
                  onDisconnect={() => instagramDisconnectMutation.mutate()}
                  isLoading={instagramDisconnectMutation.isPending}
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Calendly</CardTitle>
              <CardDescription>
                Connect Calendly so the AI can share booking links and check appointment
                availability.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {salonLoading || calendlyLoading ? (
                <div className="flex items-center justify-center py-6">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : (
                <OAuthConnectionCard
                  platform="Calendly"
                  description="Allow the AI Receptionist to access your Calendly scheduling links."
                  connected={!!calendlyStatus}
                  username={calendlyStatus?.calendlyUsername ?? null}
                  onConnect={() => void handleCalendlyConnect()}
                  onDisconnect={() => calendlyDisconnectMutation.mutate()}
                  isLoading={calendlyDisconnectMutation.isPending}
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── AI ── */}
        <TabsContent value="ai" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>AI Tone</CardTitle>
              <CardDescription>
                Customise the personality and communication style your AI Receptionist uses.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {salonLoading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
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
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Billing ── */}
        <TabsContent value="billing" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Subscription</CardTitle>
              <CardDescription>Manage your plan and billing information.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {isTrialing && (
                <div className="flex items-start justify-between gap-4 rounded-lg border border-border bg-muted/30 p-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary">Trial</Badge>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      Your free trial ends in{' '}
                      <span className="font-medium text-foreground">{daysRemaining} day{daysRemaining !== 1 ? 's' : ''}</span>.
                      {subscription?.trialEnd && (
                        <> Trial expires on {formatDate(subscription.trialEnd)}.</>
                      )}
                    </p>
                  </div>
                </div>
              )}

              {isActive && !isTrialing && (
                <div className="flex items-start justify-between gap-4 rounded-lg border border-border bg-muted/30 p-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Badge className="bg-green-500/15 text-green-700 border-green-300">Active</Badge>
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
                <div className="flex items-start justify-between gap-4 rounded-lg border border-border bg-muted/30 p-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Badge variant="destructive">Inactive</Badge>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      You don&apos;t have an active subscription. Upgrade to unlock all features.
                    </p>
                  </div>
                </div>
              )}
            </CardContent>
            <CardFooter className="flex gap-3 flex-wrap">
              {(isActive || isTrialing) && (
                <Button
                  variant="outline"
                  onClick={() => billingPortalMutation.mutate()}
                  disabled={billingPortalMutation.isPending}
                  className="gap-2"
                >
                  {billingPortalMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ExternalLink className="h-4 w-4" />
                  )}
                  Manage Billing
                </Button>
              )}
              {!isActive && !isTrialing && (
                <Button
                  onClick={() => billingPortalMutation.mutate()}
                  disabled={billingPortalMutation.isPending}
                  className="gap-2"
                >
                  {billingPortalMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ExternalLink className="h-4 w-4" />
                  )}
                  Upgrade Plan
                </Button>
              )}
            </CardFooter>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
