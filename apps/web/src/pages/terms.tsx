import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

export default function TermsPage() {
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
          Terms of Service
        </h1>

        <p className="mt-4 text-xs uppercase tracking-[0.2em] text-muted-foreground">
          Last updated: April 2026
        </p>

        <div className="mt-12 space-y-10 text-[15px] leading-relaxed text-muted-foreground">
          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              1. Agreement to Terms
            </h2>
            <p>
              These Terms of Service (&quot;Terms&quot;) govern your access to and use of
              VibeReception (&quot;we,&quot; &quot;us,&quot; or &quot;our&quot;), an AI-powered
              receptionist platform for beauty salons, available at vibereception.com (the
              &quot;Service&quot;).
            </p>
            <p className="mt-3">
              By creating an account or using the Service, you agree to be bound by these Terms. If
              you do not agree, do not use the Service.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              2. Service Description
            </h2>
            <p>VibeReception provides:</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>
                An AI receptionist that reads and responds to Instagram Direct Messages on behalf of
                your beauty salon
              </li>
              <li>
                Automated appointment booking and management through Google Calendar integration
              </li>
              <li>Customer relationship management including lead tracking and customer records</li>
              <li>Staff management with per-staff booking assignment</li>
              <li>A dashboard for monitoring conversations, bookings, and salon performance</li>
            </ul>
            <p className="mt-3">
              AI-generated responses are produced by Anthropic&apos;s Claude language model. While
              we strive for accuracy, AI responses may occasionally contain errors. You are
              responsible for monitoring and reviewing conversations handled by the Service.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              3. Account Terms
            </h2>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                You must have a valid Instagram Business or Creator account to use the Service.
              </li>
              <li>Each account is intended for a single salon or business location.</li>
              <li>
                You must provide accurate and complete information during registration and keep your
                account information up to date.
              </li>
              <li>
                You are responsible for maintaining the security of your account and for all
                activities that occur under it.
              </li>
              <li>
                You must be at least 18 years old and have the legal authority to bind the business
                entity you represent.
              </li>
              <li>
                You must not share your account credentials or allow others to access your account
                without authorization.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              4. Acceptable Use
            </h2>
            <p>You agree not to use the Service to:</p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>
                Send spam, unsolicited messages, or bulk automated messages outside the scope of
                replying to incoming customer inquiries
              </li>
              <li>
                Manipulate, abuse, or exploit the AI system to generate harmful, misleading, or
                inappropriate content
              </li>
              <li>
                Transmit or store content that is illegal, defamatory, threatening, or violates the
                rights of others
              </li>
              <li>Impersonate another person or entity or misrepresent your affiliation</li>
              <li>Interfere with or disrupt the Service, its servers, or connected networks</li>
              <li>Attempt to gain unauthorized access to other accounts, systems, or data</li>
              <li>
                Use the Service for any purpose other than managing your beauty salon&apos;s
                customer communications and bookings
              </li>
              <li>
                Violate Meta&apos;s Platform Terms, Instagram&apos;s Terms of Use, or any applicable
                laws and regulations
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              5. Subscription &amp; Billing
            </h2>
            <ul className="list-inside list-disc space-y-1.5 pl-2">
              <li>
                The Service is offered as a monthly subscription at $29 per month, billed through
                Stripe.
              </li>
              <li>
                New accounts receive a 14-day free trial. No payment method is required to start a
                trial.
              </li>
              <li>
                After the trial period, you must subscribe to continue using the Service. AI-powered
                responses and real booking creation require an active subscription.
              </li>
              <li>
                Subscriptions renew automatically each billing cycle unless cancelled before the
                renewal date.
              </li>
              <li>
                You may cancel your subscription at any time through the Stripe Customer Portal
                accessible from your account settings. Cancellation takes effect at the end of the
                current billing period.
              </li>
              <li>
                We do not offer refunds for partial billing periods. If you cancel mid-cycle, you
                retain access until the end of that period.
              </li>
              <li>
                We reserve the right to change pricing with 30 days&apos; notice. Existing
                subscribers will be notified via email before any price changes take effect.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              6. Your Data &amp; Content
            </h2>
            <p>
              You retain ownership of all content you provide to the Service, including salon
              information, service listings, and business data. You grant us a limited license to
              use this content solely for the purpose of providing and improving the Service.
            </p>
            <p className="mt-3">
              Customer data (names, contact information, booking history, and conversation content)
              processed through the Service remains under your control. You are responsible for
              ensuring you have appropriate consent from your customers to process their data
              through the Service.
            </p>
            <p className="mt-3">
              For details on how we handle personal data, please review our{' '}
              <Link
                to="/privacy"
                className="text-foreground underline underline-offset-4 transition-colors hover:text-accent"
              >
                Privacy Policy
              </Link>
              .
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              7. Intellectual Property
            </h2>
            <p>
              The Service, including its design, code, branding, AI system prompts, and
              documentation, is owned by VibeReception and protected by intellectual property laws.
              These Terms do not grant you any rights to our trademarks, logos, or brand elements.
            </p>
            <p className="mt-3">
              AI-generated responses created by the Service on behalf of your salon may be used
              freely by you in the context of your business communications. We claim no ownership
              over AI-generated replies to your customers.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              8. Third-Party Integrations
            </h2>
            <p>
              The Service integrates with third-party platforms including Meta (Instagram), Google
              Calendar, Stripe, and Anthropic. Your use of these integrations is also subject to the
              respective terms and policies of those providers. We are not responsible for the
              availability, accuracy, or practices of third-party services.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              9. Service Availability &amp; Modifications
            </h2>
            <p>
              We strive to maintain high availability but do not guarantee uninterrupted service. We
              may modify, suspend, or discontinue any part of the Service at any time with
              reasonable notice. Scheduled maintenance will be communicated in advance when
              possible.
            </p>
            <p className="mt-3">
              We reserve the right to update these Terms at any time. Material changes will be
              communicated via email or in-app notification. Continued use of the Service after
              changes constitutes acceptance of the updated Terms.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              10. Limitation of Liability
            </h2>
            <p>
              To the maximum extent permitted by law, VibeReception and its officers, employees, and
              affiliates shall not be liable for any indirect, incidental, special, consequential,
              or punitive damages, including but not limited to loss of profits, revenue, data, or
              business opportunities, arising from your use of or inability to use the Service.
            </p>
            <p className="mt-3">
              Our total aggregate liability for any claims arising from these Terms or the Service
              shall not exceed the amount you paid to us in the 12 months preceding the claim.
            </p>
            <p className="mt-3">
              We are not liable for any damages resulting from AI-generated responses, including
              incorrect information provided to your customers, missed or double-booked
              appointments, or customer dissatisfaction with automated replies. You are responsible
              for monitoring the Service&apos;s performance and intervening when necessary.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              11. Disclaimer of Warranties
            </h2>
            <p>
              The Service is provided &quot;as is&quot; and &quot;as available&quot; without
              warranties of any kind, whether express or implied, including but not limited to
              implied warranties of merchantability, fitness for a particular purpose, and
              non-infringement.
            </p>
            <p className="mt-3">
              We do not warrant that AI-generated responses will be accurate, appropriate, or free
              from errors. The AI system is a tool to assist your salon&apos;s operations, not a
              replacement for human judgment and oversight.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              12. Termination
            </h2>
            <p>
              You may terminate your account at any time by cancelling your subscription and
              contacting us to request account deletion.
            </p>
            <p className="mt-3">
              We may suspend or terminate your account immediately if you violate these Terms,
              engage in fraudulent activity, or use the Service in a manner that could harm other
              users or our infrastructure. We will provide notice of termination when reasonably
              possible.
            </p>
            <p className="mt-3">
              Upon termination, your right to use the Service ceases immediately. We will retain
              your data in accordance with our{' '}
              <Link
                to="/privacy"
                className="text-foreground underline underline-offset-4 transition-colors hover:text-accent"
              >
                Privacy Policy
              </Link>{' '}
              retention schedule and delete it within 30 days unless required by law to retain it.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              13. Indemnification
            </h2>
            <p>
              You agree to indemnify and hold harmless VibeReception from any claims, losses, or
              damages (including legal fees) arising from your use of the Service, your violation of
              these Terms, or your violation of any third-party rights.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              14. Governing Law &amp; Disputes
            </h2>
            <p>
              These Terms are governed by and construed in accordance with the laws of England and
              Wales, without regard to conflict of law principles. Any disputes arising from these
              Terms or the Service shall be resolved in the courts of England and Wales.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              15. Severability
            </h2>
            <p>
              If any provision of these Terms is found to be unenforceable, the remaining provisions
              will continue in full force and effect.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              16. Contact
            </h2>
            <p>For questions about these Terms, contact us at:</p>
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
              <Link to="/privacy" className="transition-colors hover:text-foreground">
                Privacy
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
