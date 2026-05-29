import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-background px-4 py-12 sm:px-8 md:px-12">
      <div className="mx-auto max-w-[720px]">
        <Link
          to="/login"
          className="mb-12 inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-3 w-3" strokeWidth={1.5} />
          Back
        </Link>

        <h1
          className="font-display text-[36px] font-light leading-tight tracking-[-0.02em] text-foreground sm:text-[48px]"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 300" }}
        >
          Privacy Policy
        </h1>

        <p className="mt-4 text-xs uppercase tracking-[0.2em] text-muted-foreground">
          Last updated: April 2026
        </p>

        <div className="mt-12 space-y-10 text-[15px] leading-relaxed text-muted-foreground">
          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              1. Introduction
            </h2>
            <p>
              VibeReception (&quot;we,&quot; &quot;us,&quot; or &quot;our&quot;) provides an
              AI-powered receptionist service for beauty salons. This Privacy Policy explains how we
              collect, use, share, and protect personal information when you use our platform at
              vibereception.com (the &quot;Service&quot;).
            </p>
            <p className="mt-3">
              By using the Service, you agree to the practices described in this policy. If you do
              not agree, please discontinue use of the Service.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              2. Information We Collect
            </h2>
            <p className="mb-3">We collect the following categories of personal information:</p>
            <p className="mt-3 font-medium text-foreground">Account Information</p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              <li>Instagram account details (username, profile information) via Instagram Login</li>
              <li>Email address and name associated with your Instagram account</li>
              <li>Salon business information (name, address, services, operating hours)</li>
            </ul>
            <p className="mt-4 font-medium text-foreground">Customer Data</p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              <li>Names, phone numbers, and email addresses of your salon&apos;s customers</li>
              <li>Instagram handles of customers who message your salon</li>
              <li>Booking history and appointment details</li>
            </ul>
            <p className="mt-4 font-medium text-foreground">Conversation Data</p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              <li>
                Instagram Direct Message content exchanged between your salon and its customers
              </li>
              <li>AI-generated responses produced by the Service</li>
            </ul>
            <p className="mt-4 font-medium text-foreground">Payment Information</p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              <li>
                Billing details processed through Stripe (we do not store full credit card numbers
                on our servers)
              </li>
              <li>Subscription status and payment history</li>
            </ul>
            <p className="mt-4 font-medium text-foreground">Usage &amp; Analytics Data</p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              <li>Device information, browser type, and IP address</li>
              <li>Pages visited, features used, and interaction patterns</li>
              <li>Referral source and marketing attribution data</li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              3. How We Use Your Information
            </h2>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">AI-Powered Conversations:</span>{' '}
                Instagram DM content is sent to Anthropic&apos;s Claude API to generate intelligent
                replies on behalf of your salon. Messages are processed in real time and are not
                used by Anthropic to train their models.
              </li>
              <li>
                <span className="font-medium text-foreground">Appointment Booking:</span> Customer
                information and booking requests are used to create, reschedule, and manage
                appointments via Google Calendar integration.
              </li>
              <li>
                <span className="font-medium text-foreground">Payment Processing:</span>{' '}
                Subscription billing is handled through Stripe to manage your account and process
                monthly payments.
              </li>
              <li>
                <span className="font-medium text-foreground">Transactional Emails:</span> We use
                Resend to deliver account-related notifications such as booking confirmations and
                account updates.
              </li>
              <li>
                <span className="font-medium text-foreground">Service Improvement:</span> Analytics
                data helps us understand usage patterns and improve the Service.
              </li>
              <li>
                <span className="font-medium text-foreground">Customer Support:</span> We use your
                information to respond to inquiries and resolve issues.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              4. Third-Party Services
            </h2>
            <p className="mb-3">
              We share personal information with the following third-party service providers, each
              acting as a data processor on our behalf:
            </p>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">Anthropic</span> — AI language model
                provider. Receives DM conversation content to generate replies.
              </li>
              <li>
                <span className="font-medium text-foreground">Stripe</span> — Payment processing.
                Receives billing and payment information.
              </li>
              <li>
                <span className="font-medium text-foreground">Resend</span> — Email delivery.
                Receives email addresses for transactional emails.
              </li>
              <li>
                <span className="font-medium text-foreground">Google Calendar</span> — Appointment
                management. Receives booking details and customer names.
              </li>
              <li>
                <span className="font-medium text-foreground">Meta (Instagram)</span> — Platform
                integration. We access Instagram DMs via Meta&apos;s Messaging API.
              </li>
              <li>
                <span className="font-medium text-foreground">Google Analytics (GA4)</span> —
                Website analytics. Collects anonymized usage data via cookies.
              </li>
              <li>
                <span className="font-medium text-foreground">Meta Pixel</span> — Advertising
                analytics. Tracks conversions for ad optimization.
              </li>
              <li>
                <span className="font-medium text-foreground">Google Ads</span> — Server-side
                conversion tracking for advertising performance measurement.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              5. Cookies &amp; Tracking
            </h2>
            <p>We use cookies and similar technologies for the following purposes:</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">Essential Cookies:</span>{' '}
                Authentication tokens and session management required for the Service to function.
              </li>
              <li>
                <span className="font-medium text-foreground">Analytics Cookies:</span> Google
                Analytics (GA4) cookies to understand how visitors use our site.
              </li>
              <li>
                <span className="font-medium text-foreground">Advertising Cookies:</span> Meta Pixel
                and Google Ads cookies for conversion tracking and ad measurement.
              </li>
            </ul>
            <p className="mt-3">
              You can control cookie preferences through your browser settings. Disabling essential
              cookies may prevent you from using the Service.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              6. Data Retention
            </h2>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">Account Data:</span> Retained for as
                long as your account is active, plus 30 days after deletion to allow for account
                recovery.
              </li>
              <li>
                <span className="font-medium text-foreground">Conversation Data:</span> Instagram DM
                content and AI-generated replies are retained for the duration of your active
                subscription. Conversations are deleted within 30 days of account closure.
              </li>
              <li>
                <span className="font-medium text-foreground">Customer Records:</span> Customer
                names, contact details, and booking history are retained for as long as your account
                is active and deleted within 30 days of account closure.
              </li>
              <li>
                <span className="font-medium text-foreground">Payment Records:</span> Transaction
                records may be retained for up to 7 years as required by applicable tax and
                financial regulations.
              </li>
              <li>
                <span className="font-medium text-foreground">Analytics Data:</span> Anonymized
                analytics data may be retained indefinitely for aggregate trend analysis.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              7. Your Rights
            </h2>
            <p>
              Depending on your jurisdiction, you may have the following rights regarding your
              personal information:
            </p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">Access:</span> Request a copy of the
                personal data we hold about you.
              </li>
              <li>
                <span className="font-medium text-foreground">Correction:</span> Request correction
                of inaccurate or incomplete data.
              </li>
              <li>
                <span className="font-medium text-foreground">Deletion:</span> Request deletion of
                your personal data, subject to legal retention requirements.
              </li>
              <li>
                <span className="font-medium text-foreground">Portability:</span> Request a
                machine-readable export of your data.
              </li>
              <li>
                <span className="font-medium text-foreground">Objection:</span> Object to processing
                of your data for certain purposes, including direct marketing.
              </li>
              <li>
                <span className="font-medium text-foreground">Restriction:</span> Request that we
                limit processing of your data in certain circumstances.
              </li>
            </ul>
            <p className="mt-3">
              To exercise any of these rights, contact us at{' '}
              <a
                href="mailto:kaonstudio@gmail.com"
                className="text-foreground underline underline-offset-4 transition-colors hover:text-accent"
              >
                kaonstudio@gmail.com
              </a>
              . We will respond within 30 days.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              8. Data Deletion
            </h2>
            <p>
              You may request deletion of your data at any time. For Instagram-specific data
              deletion requests, please visit our{' '}
              <Link
                to="/data-deletion"
                className="text-foreground underline underline-offset-4 transition-colors hover:text-accent"
              >
                Data Deletion
              </Link>{' '}
              page. You can also request full account and data deletion by emailing{' '}
              <a
                href="mailto:kaonstudio@gmail.com"
                className="text-foreground underline underline-offset-4 transition-colors hover:text-accent"
              >
                kaonstudio@gmail.com
              </a>
              .
            </p>
            <p className="mt-3">
              Upon receiving a valid deletion request, we will delete or anonymize your personal
              data within 30 days, except where retention is required by law.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              9. Legal Basis for Processing (GDPR)
            </h2>
            <p>
              If you are in the European Economic Area (EEA) or United Kingdom, we process your
              personal data under the following lawful bases:
            </p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-medium text-foreground">Contract Performance:</span>{' '}
                Processing necessary to provide the Service you have subscribed to (account
                management, AI conversations, booking).
              </li>
              <li>
                <span className="font-medium text-foreground">Legitimate Interest:</span> Analytics
                and service improvement, fraud prevention, and customer support.
              </li>
              <li>
                <span className="font-medium text-foreground">Consent:</span> Marketing
                communications and non-essential cookies. You may withdraw consent at any time.
              </li>
              <li>
                <span className="font-medium text-foreground">Legal Obligation:</span> Retaining
                financial records as required by applicable law.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              10. International Data Transfers
            </h2>
            <p>
              Our Service and third-party providers operate primarily in the United States. If you
              are located outside the US, your personal data will be transferred to and processed in
              the US and other countries where our service providers operate. We ensure appropriate
              safeguards are in place for such transfers, including Standard Contractual Clauses
              where required under GDPR.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              11. California Privacy Rights (CCPA)
            </h2>
            <p>
              If you are a California resident, you have additional rights under the California
              Consumer Privacy Act (CCPA):
            </p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>The right to know what personal information we collect and how it is used.</li>
              <li>The right to request deletion of your personal information.</li>
              <li>The right to opt out of the sale of your personal information.</li>
              <li>The right to non-discrimination for exercising your privacy rights.</li>
            </ul>
            <p className="mt-3">
              We do not sell personal information. To exercise your rights, contact us at{' '}
              <a
                href="mailto:kaonstudio@gmail.com"
                className="text-foreground underline underline-offset-4 transition-colors hover:text-accent"
              >
                kaonstudio@gmail.com
              </a>
              .
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              12. Data Security
            </h2>
            <p>
              We implement industry-standard security measures to protect your personal information,
              including encryption in transit (TLS), secure credential storage, and access controls.
              However, no method of transmission or storage is 100% secure, and we cannot guarantee
              absolute security.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              13. Google API Services User Data Policy
            </h2>
            <p className="mb-3">
              VibeReception&apos;s use and transfer of information received from Google APIs to any
              other app will adhere to the{' '}
              <a
                href="https://developers.google.com/terms/api-services-user-data-policy"
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground underline underline-offset-4 transition-colors hover:text-accent"
              >
                Google API Services User Data Policy
              </a>
              , including the Limited Use requirements.
            </p>

            <h3 className="mt-6 mb-3 text-[13px] font-medium text-foreground">
              OAuth scopes we request
            </h3>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                <span className="font-mono text-[12px] text-foreground">.../auth/userinfo.email</span>{' '}
                — to identify your account during sign-in.
              </li>
              <li>
                <span className="font-mono text-[12px] text-foreground">
                  .../auth/userinfo.profile
                </span>{' '}
                — to show your name in the dashboard and on customer-facing confirmations.
              </li>
              <li>
                <span className="font-mono text-[12px] text-foreground">.../auth/calendar</span> and{' '}
                <span className="font-mono text-[12px] text-foreground">
                  .../auth/calendar.events
                </span>{' '}
                — only requested when you explicitly choose Google Calendar as your booking provider.
                Used to read your availability and write appointment events on your behalf so the AI
                receptionist can schedule and reschedule for you.
              </li>
            </ul>

            <h3 className="mt-6 mb-3 text-[13px] font-medium text-foreground">
              Limited Use commitments
            </h3>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                We use Google user data <span className="font-medium text-foreground">only</span> to
                provide and improve the user-facing features of VibeReception (sign-in, calendar
                read/write for booking, profile display).
              </li>
              <li>
                We do <span className="font-medium text-foreground">not</span> transfer Google user
                data to third parties except as necessary to provide the user-facing features (e.g.,
                hosting infrastructure), to comply with applicable law, or as part of a merger,
                acquisition, or sale of assets with notice to users.
              </li>
              <li>
                We do <span className="font-medium text-foreground">not</span> use Google user data
                for serving advertisements, including retargeting, personalized, or
                interest-based advertising.
              </li>
              <li>
                We do <span className="font-medium text-foreground">not</span> allow humans to read
                Google user data, except: (a) with your affirmative consent for specific messages,
                (b) when required for security purposes such as investigating abuse, (c) to comply
                with applicable law, or (d) for the limited purpose of internal operations where
                the data has been aggregated and anonymized.
              </li>
              <li>
                We do <span className="font-medium text-foreground">not</span> use Google user data
                to develop, improve, or train generalized AI or machine learning models. The
                Anthropic Claude API used for AI receptionist replies receives Instagram DM content
                only, not Google Calendar data.
              </li>
            </ul>

            <h3 className="mt-6 mb-3 text-[13px] font-medium text-foreground">Revoking access</h3>
            <p>
              You can revoke VibeReception&apos;s access to your Google account at any time at{' '}
              <a
                href="https://myaccount.google.com/permissions"
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground underline underline-offset-4 transition-colors hover:text-accent"
              >
                myaccount.google.com/permissions
              </a>{' '}
              or by disconnecting Google Calendar from{' '}
              <span className="font-medium text-foreground">Settings → Booking → Disconnect</span> in
              the dashboard. Revoking access does not delete the bookings already stored in
              VibeReception — see Section 12 (Your Rights) for deletion options.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              14. Children&apos;s Privacy
            </h2>
            <p>
              The Service is not directed to individuals under 16 years of age. We do not knowingly
              collect personal information from children. If we become aware that we have collected
              data from a child under 16, we will delete it promptly.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              15. Changes to This Policy
            </h2>
            <p>
              We may update this Privacy Policy from time to time. We will notify you of material
              changes by posting the updated policy on this page and updating the &quot;Last
              updated&quot; date. Continued use of the Service after changes constitutes acceptance
              of the updated policy.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              16. Contact Us
            </h2>
            <p>
              If you have questions about this Privacy Policy or wish to exercise your data rights,
              please contact us at:
            </p>
            <p className="mt-3">
              <a
                href="mailto:kaonstudio@gmail.com"
                className="text-foreground underline underline-offset-4 transition-colors hover:text-accent"
              >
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
                Terms
              </Link>
              <Link to="/data-deletion" className="transition-colors hover:text-foreground">
                Data Deletion
              </Link>
              <Link to="/login" className="transition-colors hover:text-foreground">
                Sign In
              </Link>
            </div>
          </div>
        </footer>
      </div>
    </main>
  );
}
