import { Link } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';

const LINK = 'text-foreground underline underline-offset-4 transition-colors hover:text-accent';
const CODE = 'font-mono text-[12px] text-foreground';

export default function PrivacyPage() {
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
          {t('privacy.title')}
        </h1>

        <p className="mt-4 text-xs uppercase tracking-[0.2em] text-muted-foreground">
          {t('lastUpdated', { date: 'May 2026' })}
        </p>

        <div className="mt-12 space-y-10 text-[15px] leading-relaxed text-muted-foreground">
          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.intro.heading')}
            </h2>
            <p>{t('privacy.sections.intro.p1')}</p>
            <p className="mt-3">{t('privacy.sections.intro.p2')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.collect.heading')}
            </h2>
            <p className="mb-3">{t('privacy.sections.collect.lead')}</p>

            <p className="mt-3 font-medium text-foreground">
              {t('privacy.sections.collect.account.label')}
            </p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              {(
                t('privacy.sections.collect.account.items', {
                  returnObjects: true,
                }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>

            <p className="mt-4 font-medium text-foreground">
              {t('privacy.sections.collect.customer.label')}
            </p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              {(
                t('privacy.sections.collect.customer.items', {
                  returnObjects: true,
                }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>

            <p className="mt-4 font-medium text-foreground">
              {t('privacy.sections.collect.conversation.label')}
            </p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              {(
                t('privacy.sections.collect.conversation.items', {
                  returnObjects: true,
                }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>

            <p className="mt-4 font-medium text-foreground">
              {t('privacy.sections.collect.payment.label')}
            </p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              {(
                t('privacy.sections.collect.payment.items', {
                  returnObjects: true,
                }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>

            <p className="mt-4 font-medium text-foreground">
              {t('privacy.sections.collect.usage.label')}
            </p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              {(
                t('privacy.sections.collect.usage.items', {
                  returnObjects: true,
                }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.howWeUse.heading')}
            </h2>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.howWeUse.items.ai.label')}
                </span>{' '}
                {t('privacy.sections.howWeUse.items.ai.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.howWeUse.items.booking.label')}
                </span>{' '}
                {t('privacy.sections.howWeUse.items.booking.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.howWeUse.items.payment.label')}
                </span>{' '}
                {t('privacy.sections.howWeUse.items.payment.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.howWeUse.items.emails.label')}
                </span>{' '}
                {t('privacy.sections.howWeUse.items.emails.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.howWeUse.items.improvement.label')}
                </span>{' '}
                {t('privacy.sections.howWeUse.items.improvement.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.howWeUse.items.support.label')}
                </span>{' '}
                {t('privacy.sections.howWeUse.items.support.body')}
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.thirdParty.heading')}
            </h2>
            <p className="mb-3">{t('privacy.sections.thirdParty.lead')}</p>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.thirdParty.items.anthropic.label')}
                </span>{' '}
                {t('privacy.sections.thirdParty.items.anthropic.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.thirdParty.items.stripe.label')}
                </span>{' '}
                {t('privacy.sections.thirdParty.items.stripe.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.thirdParty.items.resend.label')}
                </span>{' '}
                {t('privacy.sections.thirdParty.items.resend.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.thirdParty.items.googleCalendar.label')}
                </span>{' '}
                {t('privacy.sections.thirdParty.items.googleCalendar.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.thirdParty.items.meta.label')}
                </span>{' '}
                {t('privacy.sections.thirdParty.items.meta.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.thirdParty.items.ga4.label')}
                </span>{' '}
                {t('privacy.sections.thirdParty.items.ga4.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.thirdParty.items.metaPixel.label')}
                </span>{' '}
                {t('privacy.sections.thirdParty.items.metaPixel.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.thirdParty.items.googleAds.label')}
                </span>{' '}
                {t('privacy.sections.thirdParty.items.googleAds.body')}
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.cookies.heading')}
            </h2>
            <p>{t('privacy.sections.cookies.lead')}</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.cookies.items.essential.label')}
                </span>{' '}
                {t('privacy.sections.cookies.items.essential.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.cookies.items.analytics.label')}
                </span>{' '}
                {t('privacy.sections.cookies.items.analytics.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.cookies.items.advertising.label')}
                </span>{' '}
                {t('privacy.sections.cookies.items.advertising.body')}
              </li>
            </ul>
            <p className="mt-3">{t('privacy.sections.cookies.note')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.retention.heading')}
            </h2>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.retention.items.account.label')}
                </span>{' '}
                {t('privacy.sections.retention.items.account.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.retention.items.conversation.label')}
                </span>{' '}
                {t('privacy.sections.retention.items.conversation.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.retention.items.customer.label')}
                </span>{' '}
                {t('privacy.sections.retention.items.customer.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.retention.items.payment.label')}
                </span>{' '}
                {t('privacy.sections.retention.items.payment.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.retention.items.analytics.label')}
                </span>{' '}
                {t('privacy.sections.retention.items.analytics.body')}
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.rights.heading')}
            </h2>
            <p>{t('privacy.sections.rights.lead')}</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.rights.items.access.label')}
                </span>{' '}
                {t('privacy.sections.rights.items.access.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.rights.items.correction.label')}
                </span>{' '}
                {t('privacy.sections.rights.items.correction.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.rights.items.deletion.label')}
                </span>{' '}
                {t('privacy.sections.rights.items.deletion.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.rights.items.portability.label')}
                </span>{' '}
                {t('privacy.sections.rights.items.portability.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.rights.items.objection.label')}
                </span>{' '}
                {t('privacy.sections.rights.items.objection.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.rights.items.restriction.label')}
                </span>{' '}
                {t('privacy.sections.rights.items.restriction.body')}
              </li>
            </ul>
            <p className="mt-3">
              <Trans
                t={t}
                i18nKey="privacy.sections.rights.contact"
                components={{ email: <a href="mailto:kaonstudio@gmail.com" className={LINK} /> }}
              />
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.dataDeletion.heading')}
            </h2>
            <p>
              <Trans
                t={t}
                i18nKey="privacy.sections.dataDeletion.p1"
                components={{
                  ddlink: <Link to="/data-deletion" className={LINK} />,
                  email: <a href="mailto:kaonstudio@gmail.com" className={LINK} />,
                }}
              />
            </p>
            <p className="mt-3">{t('privacy.sections.dataDeletion.p2')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.gdpr.heading')}
            </h2>
            <p>{t('privacy.sections.gdpr.lead')}</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.gdpr.items.contract.label')}
                </span>{' '}
                {t('privacy.sections.gdpr.items.contract.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.gdpr.items.legitimate.label')}
                </span>{' '}
                {t('privacy.sections.gdpr.items.legitimate.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.gdpr.items.consent.label')}
                </span>{' '}
                {t('privacy.sections.gdpr.items.consent.body')}
              </li>
              <li>
                <span className="font-medium text-foreground">
                  {t('privacy.sections.gdpr.items.legal.label')}
                </span>{' '}
                {t('privacy.sections.gdpr.items.legal.body')}
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.transfers.heading')}
            </h2>
            <p>{t('privacy.sections.transfers.body')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.ccpa.heading')}
            </h2>
            <p>{t('privacy.sections.ccpa.lead')}</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              {(
                t('privacy.sections.ccpa.items', { returnObjects: true }) as unknown as string[]
              ).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
            <p className="mt-3">
              <Trans
                t={t}
                i18nKey="privacy.sections.ccpa.note"
                components={{ email: <a href="mailto:kaonstudio@gmail.com" className={LINK} /> }}
              />
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.security.heading')}
            </h2>
            <p>{t('privacy.sections.security.body')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.googleApi.heading')}
            </h2>
            <p className="mb-3">
              <Trans
                t={t}
                i18nKey="privacy.sections.googleApi.intro"
                components={{
                  policyLink: (
                    <a
                      href="https://developers.google.com/terms/api-services-user-data-policy"
                      target="_blank"
                      rel="noopener noreferrer"
                      className={LINK}
                    />
                  ),
                }}
              />
            </p>

            <h3 className="mt-6 mb-3 text-[13px] font-medium text-foreground">
              {t('privacy.sections.googleApi.scopesHeading')}
            </h3>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                <Trans
                  t={t}
                  i18nKey="privacy.sections.googleApi.scopes.email"
                  components={{ code: <span className={CODE} /> }}
                />
              </li>
              <li>
                <Trans
                  t={t}
                  i18nKey="privacy.sections.googleApi.scopes.profile"
                  components={{ code: <span className={CODE} /> }}
                />
              </li>
              <li>
                <Trans
                  t={t}
                  i18nKey="privacy.sections.googleApi.scopes.calendar"
                  components={{
                    code1: <span className={CODE} />,
                    code2: <span className={CODE} />,
                  }}
                />
              </li>
            </ul>

            <h3 className="mt-6 mb-3 text-[13px] font-medium text-foreground">
              {t('privacy.sections.googleApi.limitedUseHeading')}
            </h3>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                <Trans
                  t={t}
                  i18nKey="privacy.sections.googleApi.limitedUse.item1"
                  components={{ b: <span className="font-medium text-foreground" /> }}
                />
              </li>
              <li>
                <Trans
                  t={t}
                  i18nKey="privacy.sections.googleApi.limitedUse.item2"
                  components={{ b: <span className="font-medium text-foreground" /> }}
                />
              </li>
              <li>
                <Trans
                  t={t}
                  i18nKey="privacy.sections.googleApi.limitedUse.item3"
                  components={{ b: <span className="font-medium text-foreground" /> }}
                />
              </li>
              <li>
                <Trans
                  t={t}
                  i18nKey="privacy.sections.googleApi.limitedUse.item4"
                  components={{ b: <span className="font-medium text-foreground" /> }}
                />
              </li>
              <li>
                <Trans
                  t={t}
                  i18nKey="privacy.sections.googleApi.limitedUse.item5"
                  components={{ b: <span className="font-medium text-foreground" /> }}
                />
              </li>
            </ul>

            <h3 className="mt-6 mb-3 text-[13px] font-medium text-foreground">
              {t('privacy.sections.googleApi.revokeHeading')}
            </h3>
            <p>
              <Trans
                t={t}
                i18nKey="privacy.sections.googleApi.revoke"
                components={{
                  link: (
                    <a
                      href="https://myaccount.google.com/permissions"
                      target="_blank"
                      rel="noopener noreferrer"
                      className={LINK}
                    />
                  ),
                  b: <span className="font-medium text-foreground" />,
                }}
              />
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.children.heading')}
            </h2>
            <p>{t('privacy.sections.children.body')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.changes.heading')}
            </h2>
            <p>{t('privacy.sections.changes.body')}</p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              {t('privacy.sections.contact.heading')}
            </h2>
            <p>{t('privacy.sections.contact.body')}</p>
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
              <Link to="/terms" className="transition-colors hover:text-foreground">
                {t('nav.terms')}
              </Link>
              <Link to="/data-deletion" className="transition-colors hover:text-foreground">
                {t('nav.dataDeletion')}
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
