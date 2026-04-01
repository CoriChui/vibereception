import { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { GoogleLogin, type CredentialResponse } from '@react-oauth/google';
import { useAuth } from '@/lib/auth-context';
import { ApiClientError } from '@/lib/api-client';
import { CONVERSION_LABELS, GA4_ID } from '@/lib/tracking';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';

export default function SignupPage() {
  const { register, loginWithGoogle, isAuthenticated, isLoading } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isLoading && isAuthenticated) {
      navigate('/dashboard', { replace: true });
    }
  }, [isAuthenticated, isLoading, navigate]);

  // ViewContent event for retargeting audiences
  useEffect(() => {
    fbq('track', 'ViewContent', { content_name: 'signup_page' });
  }, []);

  async function handleGoogleSuccess(response: CredentialResponse) {
    const idToken = response.credential;
    if (!idToken) {
      setError('No credential received from Google');
      return;
    }

    try {
      setError(null);
      setIsSubmitting(true);
      const { isNewUser, metaEventId } = await loginWithGoogle(idToken);
      if (isNewUser) {
        fbq('track', 'CompleteRegistration', {}, { eventID: metaEventId });
        gtag('event', 'sign_up', { send_to: GA4_ID, method: 'google' });
        gtag('event', 'conversion', {
          send_to: CONVERSION_LABELS.SIGNUP,
          value: 1.5,
          currency: 'USD',
        });
      } else {
        fbq('track', 'Lead', { content_name: 'returning_login' }, { eventID: metaEventId });
        gtag('event', 'login', { send_to: GA4_ID, method: 'google' });
      }
      navigate('/dashboard', { replace: true });
    } catch {
      setError('Failed to sign in. Please try again.');
      setIsSubmitting(false);
    }
  }

  function handleGoogleError() {
    setError('Google Sign-In failed. Please try again.');
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const name = formData.get('name') as string;
    const email = formData.get('email') as string;
    const password = formData.get('password') as string;

    if (!email || !password) {
      setError('Please enter your email and password.');
      return;
    }

    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    try {
      setError(null);
      setIsSubmitting(true);
      const { metaEventId } = await register(email, password, name || undefined);
      fbq('track', 'CompleteRegistration', {}, { eventID: metaEventId });
      gtag('event', 'sign_up', { send_to: GA4_ID, method: 'email' });
      gtag('event', 'conversion', {
        send_to: CONVERSION_LABELS.SIGNUP,
        value: 1.5,
        currency: 'USD',
      });
      navigate('/dashboard', { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to create account. Please try again.');
      }
      setIsSubmitting(false);
    }
  }

  if (isLoading || isAuthenticated) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm">
        {/* Logo */}
        <div className="mb-10 text-center">
          <a
            href="https://receptionist.ai"
            className="inline-flex items-center gap-2 text-2xl font-bold tracking-tight"
          >
            <img src="/logo.png" alt="" width={28} height={28} />
            Receptionist
          </a>
          <p className="mt-2 text-[14px] text-muted-foreground">
            Create your account to get started
          </p>
        </div>

        <Card>
          <CardHeader className="pb-4">
            <h1 className="text-lg font-semibold tracking-tight">Create account</h1>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* Registration form */}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="name">
                  Name <span className="text-muted-foreground font-normal">(optional)</span>
                </Label>
                <Input
                  id="name"
                  name="name"
                  type="text"
                  placeholder="John Doe"
                  autoComplete="name"
                  disabled={isSubmitting}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  placeholder="you@example.com"
                  autoComplete="email"
                  required
                  disabled={isSubmitting}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  placeholder="••••••••"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  disabled={isSubmitting}
                />
                <p className="text-xs text-muted-foreground">Minimum 8 characters</p>
              </div>
              <Button type="submit" className="w-full" disabled={isSubmitting}>
                {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Create account
              </Button>
            </form>

            {/* Divider */}
            <div className="relative">
              <Separator />
              <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-card px-2 text-xs text-muted-foreground">
                or continue with
              </span>
            </div>

            {/* Google OAuth */}
            <div className="flex justify-center">
              <GoogleLogin
                onSuccess={handleGoogleSuccess}
                onError={handleGoogleError}
                theme="filled_black"
                size="large"
                width="100%"
                shape="rectangular"
              />
            </div>

            {/* Error */}
            {error && <p className="text-center text-sm text-destructive">{error}</p>}
          </CardContent>
        </Card>

        {/* Footer links */}
        <p className="mt-6 text-center text-sm text-muted-foreground">
          Already have an account?{' '}
          <Link
            to="/login"
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
