import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Instagram, Loader2 } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { authApi } from '@/lib/api-client';
import { friendlyAuthError } from '@/lib/auth-errors';
import { LanguageSwitcher } from '@/components/ui/language-switcher';
import { cn } from '@/lib/utils';

/*
 * "The First Welcome" — cinematic editorial reveal.
 *
 * State-driven animation (inline styles + transitions).
 * Avoids CSS class detection issues with the Tailwind purger.
 */

const WORDMARK = 'VibeReception';

// Each phase is the elapsed time (ms from animation start) when that element appears.
const PHASES = {
  topMark: 80,
  topMarkRight: 160,
  topLine: 240,
  wordmarkStart: 400,
  letterStep: 28,
  bottomHairline: 900,
  tagline: 1050,
  cta: 1250,
  trustLine: 1400,
  bottomLine: 1500,
  footer: 1600,
} as const;

function toRoman(num: number): string {
  const map: [number, string][] = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let result = '';
  for (const [value, symbol] of map) {
    while (num >= value) {
      result += symbol;
      num -= value;
    }
  }
  return result;
}

export default function LoginPage() {
  const { isAuthenticated, isLoading, loginWithEmail } = useAuth();
  const { t } = useTranslation('auth');
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isExiting, setIsExiting] = useState(false);
  const [serial, setSerial] = useState<string>('001');

  // Email/password form state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // elapsed = ms since animation started; drives all reveal transitions
  const [elapsed, setElapsed] = useState(0);

  // Per-visitor serial number
  useEffect(() => {
    if (typeof localStorage === 'undefined' || localStorage === null) return;
    const stored = localStorage.getItem('receptionist:serial');
    const next = stored ? parseInt(stored, 10) + 1 : 1;
    localStorage.setItem('receptionist:serial', String(next));
    setSerial(String(next).padStart(3, '0'));
  }, []);

  // Run the animation timeline.
  // We MUST wait for fonts to be ready before starting. Our @font-face rules
  // use font-display: block, which keeps text invisible until the font loads.
  // If we start the animation before fonts are ready, the whole fade-in happens
  // behind invisible text and the user only sees the final frame. We race
  // fonts.ready against a 600ms timeout so we never stall indefinitely.
  useEffect(() => {
    let cancelled = false;
    let rafId: number | null = null;

    async function run() {
      try {
        await Promise.race([
          document.fonts.ready,
          new Promise<void>((resolve) => setTimeout(resolve, 600)),
        ]);
      } catch {
        // fall through — start animation anyway
      }

      if (cancelled) return;

      const start = performance.now();
      function tick() {
        if (cancelled) return;
        const e = performance.now() - start;
        setElapsed(e);
        if (e < 2100) {
          rafId = requestAnimationFrame(tick);
        }
      }
      rafId = requestAnimationFrame(tick);
    }

    run();

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  useEffect(() => {
    if (!isLoading && isAuthenticated) {
      navigate('/dashboard', { replace: true });
    }
  }, [isAuthenticated, isLoading, navigate]);

  useEffect(() => {
    if (typeof fbq === 'function') {
      fbq('track', 'ViewContent', { content_name: 'login_page' });
    }
  }, []);

  async function handleInstagramSignIn() {
    try {
      setError(null);
      setIsSubmitting(true);
      setIsExiting(true);
      const { url } = await authApi.getInstagramSignInUrl();
      setTimeout(() => {
        window.location.href = url;
      }, 400);
    } catch {
      setError(t('genericError'));
      setIsSubmitting(false);
      setIsExiting(false);
    }
  }

  async function handleEmailLogin(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      await loginWithEmail(email.trim(), password);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setFormError(friendlyAuthError(err, t('login.invalidCredentials')));
    } finally {
      setSubmitting(false);
    }
  }

  // Smooth easing curve for fade-rise
  const ease = (t: number) => 1 - Math.pow(1 - t, 3);

  // Returns 0..1 progress for an element that should reveal at `phase` ms
  // and finish revealing `duration` ms later
  const progress = (phase: number, duration = 400) => {
    const t = (elapsed - phase) / duration;
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return ease(t);
  };

  // Style helpers
  const fadeStyle = (phase: number, duration = 400): React.CSSProperties => {
    const p = progress(phase, duration);
    return { opacity: p };
  };

  const fadeRiseStyle = (phase: number, duration = 400): React.CSSProperties => {
    const p = progress(phase, duration);
    return {
      opacity: p,
      transform: `translateY(${(1 - p) * 8}px)`,
    };
  };

  const lineStyle = (phase: number, duration = 500): React.CSSProperties => {
    const p = progress(phase, duration);
    return {
      transformOrigin: 'left center',
      transform: `scaleX(${p})`,
    };
  };

  const letterStyle = (phase: number, duration = 400): React.CSSProperties => {
    const p = progress(phase, duration);
    return {
      display: 'inline-block',
      opacity: p,
      transform: `translateY(${(1 - p) * 0.35}em)`,
    };
  };

  return (
    <main
      className={cn(
        'vignette grain relative flex min-h-screen flex-col bg-background px-4 sm:px-8 md:px-12',
        isExiting && 'page-exit',
      )}
    >
      {/* Top hairline */}
      <div className="absolute inset-x-0 top-0 h-px bg-border" style={lineStyle(PHASES.topLine)} />

      {/* Header */}
      <header className="relative z-10 flex items-center justify-between pt-6 sm:pt-10">
        <span
          className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground"
          style={fadeStyle(PHASES.topMark)}
        >
          VibeReception
        </span>
        <span
          className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground tabular-nums"
          style={fadeStyle(PHASES.topMarkRight)}
        >
          № {serial}
        </span>
      </header>

      {/* Hero */}
      <section className="relative z-10 flex flex-1 items-center justify-center">
        <div className="w-full max-w-[640px] text-center">
          <h1
            className="wordmark-hover font-display text-[48px] font-light leading-[0.85] tracking-[-0.04em] text-foreground sm:text-[72px] md:text-[88px] lg:text-[128px]"
            style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 300" }}
          >
            {WORDMARK.split('').map((letter, i) => (
              <span key={i} style={letterStyle(PHASES.wordmarkStart + i * PHASES.letterStep)}>
                {letter}
              </span>
            ))}
          </h1>

          {/* Champagne hairline */}
          <div className="mx-auto mt-12 h-px w-12">
            <div className="h-full w-full bg-accent" style={lineStyle(PHASES.bottomHairline)} />
          </div>

          {/* Tagline */}
          <p
            className="mt-10 font-display text-xl font-light italic leading-snug text-muted-foreground sm:text-[26px]"
            style={fadeRiseStyle(PHASES.tagline)}
          >
            {t('tagline')}
          </p>

          {/* CTA — Instagram (primary) */}
          <div className="mx-auto mt-16 max-w-[340px]" style={fadeRiseStyle(PHASES.cta)}>
            <button
              type="button"
              onClick={handleInstagramSignIn}
              disabled={isSubmitting}
              className="cta-button group relative flex h-14 w-full items-center justify-center gap-3 rounded-sm bg-primary text-[12px] font-medium uppercase tracking-[0.2em] text-primary-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-60"
            >
              {isSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Instagram className="h-[18px] w-[18px]" strokeWidth={1.25} />
              )}
              <span>{t('instagram.cta')}</span>
              <span className="cta-line absolute inset-x-0 -bottom-2 mx-auto h-px w-3/4 bg-accent" />
            </button>

            <p
              className="mt-6 text-[10px] uppercase tracking-[0.2em] text-muted-foreground"
              style={fadeStyle(PHASES.trustLine)}
            >
              {t('instagram.trust')}
            </p>

            {/* Divider */}
            <div className="my-8 flex items-center gap-4">
              <div className="h-px flex-1 bg-border" />
              <span className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                {t('or')}
              </span>
              <div className="h-px flex-1 bg-border" />
            </div>

            {/* Email / password form */}
            <form onSubmit={handleEmailLogin} noValidate>
              <div className="mb-4 text-left">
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

              <div className="mb-2 text-left">
                <label
                  htmlFor="password"
                  className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground"
                >
                  {t('fields.password')}
                </label>
                <input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="h-11 w-full rounded-sm border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/50 focus:border-accent focus:outline-none"
                />
              </div>

              <div className="mb-5 text-right">
                <Link
                  to="/forgot-password"
                  className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground transition-colors hover:text-foreground"
                >
                  {t('login.forgotPassword')}
                </Link>
              </div>

              {formError && (
                <p role="alert" className="mb-4 text-xs text-destructive">
                  {formError}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-sm border border-border bg-background text-[12px] font-medium uppercase tracking-[0.2em] text-foreground transition-colors hover:border-accent hover:text-accent disabled:opacity-60"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {t('login.submit')}
              </button>
            </form>

            <p className="mt-6 text-center text-[11px] uppercase tracking-[0.2em] text-muted-foreground">
              {t('login.newHere')}{' '}
              <Link to="/signup" className="text-foreground transition-colors hover:text-accent">
                {t('login.createAccount')}
              </Link>
            </p>
          </div>

          {error && <p className="mt-6 text-xs text-destructive">{error}</p>}
        </div>
      </section>

      {/* Bottom hairline */}
      <div
        className="absolute inset-x-0 bottom-[68px] h-px bg-border"
        style={lineStyle(PHASES.bottomLine)}
      />

      {/* Footer */}
      <footer
        className="relative z-10 flex items-center justify-between pb-4 pt-6 text-[10px] uppercase tracking-[0.25em] text-muted-foreground sm:pb-8"
        style={fadeStyle(PHASES.footer)}
      >
        <div className="flex items-center gap-6">
          <span>© {toRoman(2026)} VibeReception</span>
          <LanguageSwitcher />
        </div>
        <div className="flex items-center gap-8">
          <Link to="/privacy" className="transition-colors hover:text-foreground">
            {t('footer.privacy')}
          </Link>
          <Link to="/terms" className="transition-colors hover:text-foreground">
            {t('footer.terms')}
          </Link>
          <Link to="/data-deletion" className="transition-colors hover:text-foreground">
            {t('footer.dataDeletion')}
          </Link>
        </div>
      </footer>
    </main>
  );
}
