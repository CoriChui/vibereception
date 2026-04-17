import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

export default function DataDeletionPage() {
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
          Back
        </Link>

        <h1
          className="font-display text-[36px] font-light leading-tight tracking-[-0.02em] text-foreground sm:text-[48px]"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 300" }}
        >
          Data Deletion
        </h1>

        <p className="mt-4 text-xs uppercase tracking-[0.2em] text-muted-foreground">
          Last updated: April 2026
        </p>

        {confirmationCode && (
          <div className="mt-8 rounded-md border border-border bg-muted/50 p-6">
            <p className="text-sm font-medium text-foreground">Deletion Request Confirmed</p>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">
              Your data deletion request has been received and is being processed. Your confirmation
              code is:
            </p>
            <p className="mt-2 font-mono text-sm text-foreground">{confirmationCode}</p>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">
              Please save this code for your records. Deletion will be completed within 30 days. A
              confirmation email will be sent when the process is complete.
            </p>
          </div>
        )}

        <div className="mt-12 space-y-10 text-[15px] leading-relaxed text-muted-foreground">
          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              Overview
            </h2>
            <p>
              VibeReception allows you to request deletion of all data associated with your
              Instagram connection. You can do this automatically by disconnecting our app from your
              Instagram account, or manually by contacting us via email.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              Method 1: Automatic Deletion
            </h2>
            <p>
              If you disconnect VibeReception from your Instagram account through Instagram&apos;s
              settings, we will automatically receive a notification from Meta and immediately
              delete all data associated with your account.
            </p>
            <p className="mt-3">To disconnect:</p>
            <ul className="mt-2 list-inside list-disc space-y-1.5 pl-2">
              <li>Open the Instagram app and go to your profile</li>
              <li>Navigate to Settings &rarr; Website Permissions &rarr; Apps and Websites</li>
              <li>Find VibeReception and select Remove</li>
            </ul>
            <p className="mt-3">
              Upon deauthorization, all associated data is deleted immediately from our systems.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              Method 2: Manual Request
            </h2>
            <p>
              You can also request data deletion by sending an email to{' '}
              <a
                href="mailto:kaonstudio@gmail.com?subject=Data%20Deletion%20Request"
                className="text-foreground underline underline-offset-4 transition-colors hover:text-accent"
              >
                kaonstudio@gmail.com
              </a>{' '}
              with the subject line &quot;Data Deletion Request.&quot; Please include your Instagram
              username or salon name so we can locate your account.
            </p>
            <p className="mt-3">
              We will process your request and complete the deletion within 30 days. A confirmation
              email will be sent to you when the deletion is complete.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              What Gets Deleted
            </h2>
            <p>
              When we process a data deletion request, the following data is permanently removed:
            </p>
            <ul className="mt-3 list-inside list-disc space-y-1.5 pl-2">
              <li>Instagram connection details (account ID, access tokens)</li>
              <li>Conversation history with your salon&apos;s customers</li>
              <li>All messages (both customer and AI-generated)</li>
              <li>Booking records created through the platform</li>
              <li>Customer records associated with your salon</li>
              <li>Lead records captured from Instagram conversations</li>
            </ul>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              Data Retention
            </h2>
            <p>
              Some anonymized and aggregated data may be retained for legal, compliance, or
              legitimate business purposes (such as financial records required by law or anonymized
              analytics). This retained data cannot be used to identify you or your customers.
            </p>
            <p className="mt-3">
              Payment records processed through Stripe may be retained for up to 7 years as required
              by applicable tax and financial regulations.
            </p>
          </section>

          <section>
            <h2 className="mb-4 text-sm font-medium uppercase tracking-[0.15em] text-foreground">
              Contact
            </h2>
            <p>If you have questions about data deletion or need assistance, contact us at:</p>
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
              <Link to="/terms" className="transition-colors hover:text-foreground">
                Terms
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
