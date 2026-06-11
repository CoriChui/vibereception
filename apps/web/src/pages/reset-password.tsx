import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { authApi } from '@/lib/api-client';
import { friendlyAuthError } from '@/lib/auth-errors';

export default function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  // No token on mount — show invalid state immediately
  if (!token) {
    return (
      <main className="vignette grain relative flex min-h-screen flex-col bg-background px-4 sm:px-8 md:px-12">
        <div className="absolute inset-x-0 top-0 h-px bg-border" />
        <header className="relative z-10 flex items-center justify-between pt-6 sm:pt-10">
          <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            VibeReception
          </span>
        </header>
        <section className="relative z-10 flex flex-1 items-center justify-center">
          <div className="w-full max-w-[340px] space-y-6">
            <p className="text-sm text-destructive">This reset link is invalid or has expired.</p>
            <Link
              to="/forgot-password"
              className="block text-[10px] uppercase tracking-[0.2em] text-muted-foreground transition-colors hover:text-foreground"
            >
              Request a new link
            </Link>
          </div>
        </section>
        <div className="absolute inset-x-0 bottom-[68px] h-px bg-border" />
      </main>
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setValidationError(null);
    setApiError(null);

    if (password.length < 8) {
      setValidationError('Password must be at least 8 characters.');
      return;
    }

    setSubmitting(true);
    try {
      await authApi.resetPassword(token, password);
      setSuccess(true);
    } catch (err) {
      setApiError(friendlyAuthError(err, 'This reset link is invalid or has expired.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="vignette grain relative flex min-h-screen flex-col bg-background px-4 sm:px-8 md:px-12">
      {/* Top hairline */}
      <div className="absolute inset-x-0 top-0 h-px bg-border" />

      {/* Header */}
      <header className="relative z-10 flex items-center justify-between pt-6 sm:pt-10">
        <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          VibeReception
        </span>
      </header>

      {/* Content */}
      <section className="relative z-10 flex flex-1 items-center justify-center">
        <div className="w-full max-w-[340px]">
          {success ? (
            <div className="space-y-6">
              <h1 className="font-display text-2xl font-light tracking-tight text-foreground">
                Password updated
              </h1>
              <p className="text-sm text-muted-foreground">
                Your password has been reset successfully.
              </p>
              <Link
                to="/login"
                className="block text-[10px] uppercase tracking-[0.2em] text-muted-foreground transition-colors hover:text-foreground"
              >
                Back to log in
              </Link>
            </div>
          ) : (
            <>
              <h1 className="mb-2 font-display text-2xl font-light tracking-tight text-foreground">
                Set a new password
              </h1>
              <p className="mb-8 text-sm text-muted-foreground">Choose a strong password.</p>

              {apiError ? (
                <div className="space-y-6">
                  <p role="alert" className="text-sm text-destructive">
                    {apiError}
                  </p>
                  <Link
                    to="/forgot-password"
                    className="block text-[10px] uppercase tracking-[0.2em] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    Request a new link
                  </Link>
                </div>
              ) : (
                <form onSubmit={handleSubmit} noValidate className="space-y-4">
                  <div>
                    <label
                      htmlFor="new-password"
                      className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground"
                    >
                      New password
                    </label>
                    <input
                      id="new-password"
                      type="password"
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="h-11 w-full rounded-sm border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/50 focus:border-accent focus:outline-none"
                    />
                  </div>

                  {validationError && (
                    <p role="alert" className="text-xs text-destructive">
                      {validationError}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-sm border border-border bg-background text-[12px] font-medium uppercase tracking-[0.2em] text-foreground transition-colors hover:border-accent hover:text-accent disabled:opacity-60"
                  >
                    {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    Reset password
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </section>

      {/* Bottom hairline */}
      <div className="absolute inset-x-0 bottom-[68px] h-px bg-border" />

      {/* Footer */}
      <footer className="relative z-10 flex items-center justify-between pb-4 pt-6 text-[10px] uppercase tracking-[0.25em] text-muted-foreground sm:pb-8">
        <span>© MMXXVI VibeReception</span>
        <div className="flex items-center gap-8">
          <Link to="/privacy" className="transition-colors hover:text-foreground">
            Privacy
          </Link>
          <Link to="/terms" className="transition-colors hover:text-foreground">
            Terms
          </Link>
        </div>
      </footer>
    </main>
  );
}
