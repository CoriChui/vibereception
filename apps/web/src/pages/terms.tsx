import { Link } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';

const LINK = 'text-foreground underline underline-offset-4 transition-colors hover:text-accent';

export default function TermsPage() {
  const { t } = useTranslation('legal');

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
          {t('terms.title')}
        </h1>

        <p className="mt-4 text-xs uppercase tracking-[0.2em] text-muted-foreground">
          {t('lastUpdated', { date: 'May 2026' })}
        </p>

        <div className="mt-12 space-y-10 text-[15px] leading-relaxed text-muted-foreground">
          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.agreement.heading')}
            </h2>
            <p>{t('terms.sections.agreement.p1')}</p>
            <p className="mt-3">{t('terms.sections.agreement.p2')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.service.heading')}
            </h2>
            <p>{t('terms.sections.service.lead')}</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              {(
                t('terms.sections.service.items', { returnObjects: true }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
            <p className="mt-3">{t('terms.sections.service.note')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.account.heading')}
            </h2>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              {(
                t('terms.sections.account.items', { returnObjects: true }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.acceptableUse.heading')}
            </h2>
            <p>{t('terms.sections.acceptableUse.lead')}</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              {(
                t('terms.sections.acceptableUse.items', {
                  returnObjects: true,
                }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.billing.heading')}
            </h2>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              {(
                t('terms.sections.billing.items', { returnObjects: true }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.data.heading')}
            </h2>
            <p>{t('terms.sections.data.p1')}</p>
            <p className="mt-3">{t('terms.sections.data.p2')}</p>
            <p className="mt-3">
              <Trans
                t={t}
                i18nKey="terms.sections.data.p3"
                components={{ link: <Link to="/privacy" className={LINK} /> }}
              />
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.ip.heading')}
            </h2>
            <p>{t('terms.sections.ip.p1')}</p>
            <p className="mt-3">{t('terms.sections.ip.p2')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.thirdParty.heading')}
            </h2>
            <p>{t('terms.sections.thirdParty.intro')}</p>

            <h3 className="mb-2 mt-6 text-xs font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.thirdParty.meta.heading')}
            </h3>
            <p>{t('terms.sections.thirdParty.meta.body')}</p>

            <h3 className="mb-2 mt-6 text-xs font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.thirdParty.google.heading')}
            </h3>
            <p>{t('terms.sections.thirdParty.google.intro')}</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>
                <Trans
                  t={t}
                  i18nKey="terms.sections.thirdParty.google.scopes.item1"
                  components={{
                    code1: <code className="text-foreground" />,
                    code2: <code className="text-foreground" />,
                  }}
                />
              </li>
              <li>
                <Trans
                  t={t}
                  i18nKey="terms.sections.thirdParty.google.scopes.item2"
                  components={{
                    code1: <code className="text-foreground" />,
                    code2: <code className="text-foreground" />,
                  }}
                />
              </li>
            </ul>
            <p className="mt-3">
              <Trans
                t={t}
                i18nKey="terms.sections.thirdParty.google.para"
                components={{
                  policyLink: (
                    <a
                      href="https://developers.google.com/terms/api-services-user-data-policy"
                      target="_blank"
                      rel="noopener noreferrer"
                      className={LINK}
                    />
                  ),
                  revokeLink: (
                    <a
                      href="https://myaccount.google.com/permissions"
                      target="_blank"
                      rel="noopener noreferrer"
                      className={LINK}
                    />
                  ),
                }}
              />
            </p>

            <h3 className="mb-2 mt-6 text-xs font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.thirdParty.stripe.heading')}
            </h3>
            <p>{t('terms.sections.thirdParty.stripe.body')}</p>

            <h3 className="mb-2 mt-6 text-xs font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.thirdParty.anthropic.heading')}
            </h3>
            <p>{t('terms.sections.thirdParty.anthropic.body')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.availability.heading')}
            </h2>
            <p>{t('terms.sections.availability.p1')}</p>
            <p className="mt-3">{t('terms.sections.availability.p2')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.liability.heading')}
            </h2>
            <p>{t('terms.sections.liability.p1')}</p>
            <p className="mt-3">{t('terms.sections.liability.p2')}</p>
            <p className="mt-3">{t('terms.sections.liability.p3')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.disclaimer.heading')}
            </h2>
            <p>{t('terms.sections.disclaimer.p1')}</p>
            <p className="mt-3">{t('terms.sections.disclaimer.p2')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.termination.heading')}
            </h2>
            <p>{t('terms.sections.termination.p1')}</p>
            <p className="mt-3">{t('terms.sections.termination.p2')}</p>
            <p className="mt-3">
              <Trans
                t={t}
                i18nKey="terms.sections.termination.p3"
                components={{ link: <Link to="/privacy" className={LINK} /> }}
              />
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.indemnification.heading')}
            </h2>
            <p>{t('terms.sections.indemnification.body')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.governingLaw.heading')}
            </h2>
            <p>{t('terms.sections.governingLaw.body')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.severability.heading')}
            </h2>
            <p>{t('terms.sections.severability.body')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('terms.sections.contact.heading')}
            </h2>
            <p>{t('terms.sections.contact.lead')}</p>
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
