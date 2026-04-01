import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, ArrowLeft, CheckCircle2 } from 'lucide-react';
import { authApi, ApiClientError } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader } from '@/components/ui/card';

export default function ForgotPasswordPage() {
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const email = formData.get('email') as string;

    if (!email) {
      setError('Please enter your email address.');
      return;
    }

    try {
      setError(null);
      setIsSubmitting(true);
      await authApi.forgotPassword(email);
      setIsSuccess(true);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Something went wrong. Please try again.');
      }
      setIsSubmitting(false);
    }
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
          <p className="mt-2 text-[14px] text-muted-foreground">Reset your password</p>
        </div>

        <Card>
          {!isSuccess && (
            <CardHeader className="pb-4">
              <h1 className="text-lg font-semibold tracking-tight">Forgot password</h1>
            </CardHeader>
          )}
          <CardContent className={`space-y-6${isSuccess ? ' pt-6' : ''}`}>
            {isSuccess ? (
              <div className="flex flex-col items-center gap-3 py-2 text-center">
                <CheckCircle2 className="h-10 w-10 text-green-500" />
                <p className="text-sm text-muted-foreground">
                  If an account exists with that email, we sent a password reset link. Check your
                  inbox and spam folder.
                </p>
              </div>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  Enter your email address and we'll send you a link to reset your password.
                </p>
                <form onSubmit={handleSubmit} className="space-y-4">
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
                  <Button type="submit" className="w-full" disabled={isSubmitting}>
                    {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                    Send reset link
                  </Button>
                </form>
              </>
            )}

            {/* Error */}
            {error && <p className="text-center text-sm text-destructive">{error}</p>}
          </CardContent>
        </Card>

        {/* Back to login */}
        <p className="mt-6 text-center">
          <Link
            to="/login"
            className="inline-flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
