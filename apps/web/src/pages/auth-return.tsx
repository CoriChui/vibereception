import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';

/*
 * AuthReturnPage — neutral OAuth-return bounce.
 *
 * Every booking-provider OAuth callback (Calendly, Google Calendar,
 * Square, and any future adapter) redirects here with
 * `?provider=<slug>&status=<connected|error>`. We read the
 * `onboarding-in-progress` flag from localStorage, clear it, and
 * forward the user to either:
 *   - /onboarding?connected=<slug> if they initiated the connect mid-
 *     onboarding (the onboarding page picks up the hint, invalidates
 *     the booking-status query, and the BookingProviderStep
 *     auto-advances).
 *   - /dashboard/settings?connected=<slug> otherwise.
 *
 * The branching lives here (client-side) instead of in the Nest
 * callback controller because the server can't see localStorage — it
 * has no way to know which entry point the user came from.
 */

const ONBOARDING_FLAG = 'onboarding-in-progress';

export default function AuthReturnPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    const provider = searchParams.get('provider') ?? '';
    const status = searchParams.get('status') ?? 'connected';
    const inOnboarding = localStorage.getItem(ONBOARDING_FLAG) === 'true';

    if (inOnboarding) {
      localStorage.removeItem(ONBOARDING_FLAG);
    }

    const target = inOnboarding ? '/onboarding' : '/dashboard/settings';
    const params = new URLSearchParams();
    if (status === 'error') {
      params.set('error', provider || 'oauth');
    } else {
      params.set('connected', provider);
      // Forward reactivation hints from the callback so the landing page
      // can show the right toast without an extra API call.
      const reactivated = searchParams.get('reactivated');
      const needsImport = searchParams.get('needsImport');
      if (reactivated) params.set('reactivated', reactivated);
      if (needsImport) params.set('needsImport', needsImport);
    }
    navigate(`${target}?${params.toString()}`, { replace: true });
  }, [searchParams, navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center">
      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
    </div>
  );
}
