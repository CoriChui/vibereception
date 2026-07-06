import { Link, useSearchParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';

const LINK = 'text-foreground underline underline-offset-4 transition-colors hover:text-accent';

export default function DataDeletionPage() {
  const { t } = useTranslation('legal');
  const [searchParams] = useSearchParams();
  const confirmationCode = searchParams.get('confirmation');

  return (
    <main className="min-h-screen bg-background px-4 py-12 sm:px-8 md:px-12">
      <div className="mx-auto max-w-[720px]">
        <Link
          to="/login"
          className="mb-12 inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-3 w-3" strokeWidth={1.5} />
          {t('nav.back')}
        </Link>

        <h1
          className="font-display text-[36px] font-light leading-tight tracking-[-0.02em] text-foreground sm:text-[48px]"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 300" }}
        >
          {t('dataDeletion.title')}
        </h1>

        <p className="mt-4 text-xs uppercase tracking-[0.2em] text-muted-foreground">
          {t('lastUpdated', { date: 'April 2026' })}
        </p>

        {confirmationCode && (
          <div className="mt-8 rounded-md border border-border bg-muted/50 p-6">
            <p className="text-sm font-medium text-foreground">
              {t('dataDeletion.confirmation.heading')}
            </p>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">
              {t('dataDeletion.confirmation.body1')}
            </p>
            <p className="mt-2 font-mono text-sm text-foreground">{confirmationCode}</p>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">
              {t('dataDeletion.confirmation.body2')}
            </p>
          </div>
        )}

        <div className="mt-12 space-y-10 text-[15px] leading-relaxed text-muted-foreground">
          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('dataDeletion.sections.overview.heading')}
            </h2>
            <p>{t('dataDeletion.sections.overview.body')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('dataDeletion.sections.method1.heading')}
            </h2>
            <p>{t('dataDeletion.sections.method1.p1')}</p>
            <p className="mt-3">{t('dataDeletion.sections.method1.listLead')}</p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              {(
                t('dataDeletion.sections.method1.steps', {
                  returnObjects: true,
                }) as unknown as string[]
              ).map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ul>
            <p className="mt-3">{t('dataDeletion.sections.method1.p2')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('dataDeletion.sections.method2.heading')}
            </h2>
            <p>
              <Trans
                t={t}
                i18nKey="dataDeletion.sections.method2.p1"
                components={{
                  email: (
                    <a
                      href="mailto:kaonstudio@gmail.com?subject=Data%20Deletion%20Request"
                      className={LINK}
                    />
                  ),
                }}
              />
            </p>
            <p className="mt-3">{t('dataDeletion.sections.method2.p2')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('dataDeletion.sections.whatGetsDeleted.heading')}
            </h2>
            <p>{t('dataDeletion.sections.whatGetsDeleted.lead')}</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              {(
                t('dataDeletion.sections.whatGetsDeleted.items', {
                  returnObjects: true,
                }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('dataDeletion.sections.retention.heading')}
            </h2>
            <p>{t('dataDeletion.sections.retention.p1')}</p>
            <p className="mt-3">{t('dataDeletion.sections.retention.p2')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('dataDeletion.sections.contact.heading')}
            </h2>
            <p>{t('dataDeletion.sections.contact.lead')}</p>
            <p className="mt-3">
              <a href="mailto:kaonstudio@gmail.com" className={LINK}>
                kaonstudio@gmail.com
              </a>
            </p>
          </section>
        </div>

        <footer className="mt-16 border-t border-border pt-6 text-[10px] uppercase tracking-[0.25em] text-muted-foreground">
          <div className="flex items-center justify-between">
            <span>VibeReception</span>
            <div className="flex items-center gap-8">
              <Link to="/privacy" className="transition-colors hover:text-foreground">
                {t('nav.privacy')}
              </Link>
              <Link to="/terms" className="transition-colors hover:text-foreground">
                {t('nav.terms')}
              </Link>
              <Link to="/login" className="transition-colors hover:text-foreground">
                {t('nav.signIn')}
              </Link>
            </div>
          </div>
        </footer>
      </div>
    </main>
  );
}
