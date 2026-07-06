import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { authApi } from '@/lib/api-client';

export default function ForgotPasswordPage() {
  const { t } = useTranslation('auth');
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await authApi.forgotPassword(email.trim());
      setSubmitted(true);
    } catch {
      setError(t('genericError'));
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
          <h1 className="mb-2 font-display text-2xl font-light tracking-tight text-foreground">
            {t('forgot.title')}
          </h1>
          <p className="mb-8 text-sm text-muted-foreground">{t('forgot.subtitle')}</p>

          {submitted ? (
            <div className="space-y-6">
              <p className="text-sm text-foreground">{t('forgot.sent')}</p>
              <Link
                to="/login"
                className="block text-[10px] uppercase tracking-[0.2em] text-muted-foreground transition-colors hover:text-foreground"
              >
                {t('forgot.backToLoginArrow')}
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              <div>
                <label
                  htmlFor="email"
                  className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground"
                >
                  {t('fields.email')}
                </label>
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="h-11 w-full rounded-sm border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/50 focus:border-accent focus:outline-none"
                />
              </div>

              {error && (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-sm border border-border bg-background text-[12px] font-medium uppercase tracking-[0.2em] text-foreground transition-colors hover:border-accent hover:text-accent disabled:opacity-60"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {t('forgot.submit')}
              </button>

              <div className="pt-2 text-center">
                <Link
                  to="/login"
                  className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground transition-colors hover:text-foreground"
                >
                  {t('forgot.backToLogin')}
                </Link>
              </div>
            </form>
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
            {t('footer.privacy')}
          </Link>
          <Link to="/terms" className="transition-colors hover:text-foreground">
            {t('footer.terms')}
          </Link>
        </div>
      </footer>
    </main>
  );
}
