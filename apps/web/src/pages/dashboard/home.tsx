import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  insightsApi,
  salonApi,
  type HomeSummaryData,
  type Recommendation,
  type RecommendationsData,
} from '@/lib/api-client';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard, StatCardSkeleton } from '@/components/dashboard/stat-card';
import { UpgradeBanner } from '@/components/dashboard/upgrade-gate';

/*
 * Home page — the single-screen "what do I need to know right now?"
 * Replaces the previous Insights-as-home pattern. Detailed analytics
 * live at /dashboard/analytics.
 *
 * Layout:
 *   ─ Today (4 stat tiles)
 *   ─ This Week (4 stat tiles)
 *   ─ Needs You (up-to-3 conversation entries)
 *   ─ Insights (side panel on lg+, stacked below on mobile)
 */

const REFETCH_INTERVAL = 30_000;

export default function HomePage() {
  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const { data: summary, isLoading: summaryLoading } = useQuery({
    queryKey: ['home-summary'],
    queryFn: () => insightsApi.getHomeSummary(),
    refetchInterval: REFETCH_INTERVAL,
  });

  const { data: recs, isLoading: recsLoading } = useQuery({
    queryKey: ['recommendations'],
    queryFn: () => insightsApi.getRecommendations(),
    staleTime: 60_000,
  });

  return (
    <div className="p-4 sm:p-6 md:p-10 max-w-6xl">
      <PageHeader
        title={salon ? `Hi, ${salon.name}` : 'Overview'}
        description="Everything VibeReception is handling for you, at a glance."
      />

      <UpgradeBanner feature="AI receptionist" />

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_320px] lg:gap-8 xl:gap-10">
        {/* ─ Main column ───────────────────────────────────────────── */}
        <div className="space-y-6 sm:space-y-8 md:space-y-10">
          <TodaySection data={summary} loading={summaryLoading} />
          <ThisWeekSection data={summary} loading={summaryLoading} />
          <NeedsYouSection data={summary} loading={summaryLoading} />
        </div>

        {/* ─ Insights panel ────────────────────────────────────────── */}
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <InsightsPanel data={recs} loading={recsLoading} />
        </aside>
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// Sections
// ────────────────────────────────────────────────────────────────────

function TodaySection({ data, loading }: { data?: HomeSummaryData; loading: boolean }) {
  return (
    <section className="space-y-3 sm:space-y-4">
      <SectionTitle>Today</SectionTitle>
      <div className="grid gap-px border border-border bg-border grid-cols-2 sm:grid-cols-4">
        {loading || !data ? (
          <>
            <StatCardSkeleton />
            <StatCardSkeleton />
            <StatCardSkeleton />
            <StatCardSkeleton />
          </>
        ) : (
          <>
            <StatCard label="New DMs" value={data.today.dms} description="Received today" />
            <StatCard label="AI replied" value={data.today.aiReplies} description="Sent today" />
            <StatCard
              label="New bookings"
              value={data.today.bookings}
              description="Created today"
            />
            <StatCard
              label="Needs attention"
              value={data.today.needsAttention}
              description="Awaiting handoff"
              variant="warning"
            />
          </>
        )}
      </div>
    </section>
  );
}

function ThisWeekSection({ data, loading }: { data?: HomeSummaryData; loading: boolean }) {
  const wow = data ? wowDelta(data.thisWeek.bookings, data.thisWeek.bookingsLastWeek) : null;
  const conversionRate =
    data && data.thisWeek.conversations > 0
      ? Math.round((data.thisWeek.bookings / data.thisWeek.conversations) * 100)
      : 0;

  return (
    <section className="space-y-3 sm:space-y-4">
      <SectionTitle>This week</SectionTitle>
      <div className="grid gap-px border border-border bg-border grid-cols-2 sm:grid-cols-4">
        {loading || !data ? (
          <>
            <StatCardSkeleton />
            <StatCardSkeleton />
            <StatCardSkeleton />
            <StatCardSkeleton />
          </>
        ) : (
          <>
            <StatCard
              label="Conversations"
              value={data.thisWeek.conversations}
              description="Last 7 days"
            />
            <StatCard
              label="Bookings"
              value={data.thisWeek.bookings}
              description={wow ?? 'No prior week to compare'}
            />
            <StatCard label="Conversion" value={`${conversionRate}%`} description="DM → booking" />
            <StatCard label="Handoffs" value={data.thisWeek.handoffs} description="Passed to you" />
          </>
        )}
      </div>
    </section>
  );
}

function NeedsYouSection({ data, loading }: { data?: HomeSummaryData; loading: boolean }) {
  return (
    <section className="space-y-3 sm:space-y-4">
      <SectionTitle>Needs you</SectionTitle>
      <div className="border border-border bg-background">
        {loading || !data ? (
          <NeedsYouSkeleton />
        ) : data.needsYou.length === 0 ? (
          <div className="px-6 py-8 text-center">
            <p
              className="font-display text-[14px] font-light italic text-muted-foreground sm:text-[15px]"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
            >
              You're all caught up — AI is handling everything.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {data.needsYou.map((item) => (
              <li key={item.id}>
                <Link
                  to={`/dashboard/conversations/${item.id}`}
                  className="flex items-center justify-between px-4 py-3 transition-colors hover:bg-muted/30 sm:px-6 sm:py-4"
                >
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="block h-[6px] w-[6px] rounded-full bg-destructive shadow-[0_0_0_3px_hsl(var(--destructive)/0.18)]"
                    />
                    <div>
                      <p className="font-medium text-sm text-foreground">
                        @{item.externalUserName ?? 'unknown'}
                      </p>
                      <p
                        className="font-display text-[12px] font-light italic text-muted-foreground"
                        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                      >
                        Handed off {timeAgo(item.updatedAt)}
                      </p>
                    </div>
                  </div>
                  <span className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                    Open →
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// ────────────────────────────────────────────────────────────────────
// Insights panel
// ────────────────────────────────────────────────────────────────────

function InsightsPanel({ data, loading }: { data?: RecommendationsData; loading: boolean }) {
  return (
    <div className="border border-border bg-background p-4 sm:p-6">
      <div className="mb-4 flex items-center gap-2">
        <span className="block h-[6px] w-[6px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]" />
        <span className="text-[9px] font-medium uppercase tracking-[0.25em] text-muted-foreground sm:text-[10px]">
          Insights
        </span>
      </div>

      {loading ? (
        <InsightsSkeleton />
      ) : !data || data.recommendations.length === 0 ? (
        <p
          className="font-display text-[13px] font-light italic text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          Nothing notable right now. We'll surface trends and anomalies here as they appear.
        </p>
      ) : (
        <ul className="space-y-4">
          {data.recommendations.map((rec, idx) => (
            <RecommendationItem key={idx} rec={rec} />
          ))}
        </ul>
      )}
    </div>
  );
}

function RecommendationItem({ rec }: { rec: Recommendation }) {
  const dot =
    rec.severity === 'warning'
      ? 'bg-destructive shadow-[0_0_0_3px_hsl(var(--destructive)/0.18)]'
      : 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]';

  return (
    <li className="space-y-1.5">
      <div className="flex items-start gap-2">
        <span className={`mt-1.5 block h-[6px] w-[6px] flex-shrink-0 rounded-full ${dot}`} />
        <p className="font-medium text-[13px] leading-snug text-foreground">{rec.title}</p>
      </div>
      <p className="ml-4 text-[12px] leading-relaxed text-muted-foreground">{rec.body}</p>
      {rec.action && (
        <Link
          to={rec.action.href}
          className="ml-4 inline-block text-[11px] uppercase tracking-[0.2em] text-accent hover:underline"
        >
          {rec.action.label} →
        </Link>
      )}
    </li>
  );
}

// ────────────────────────────────────────────────────────────────────
// Skeletons & helpers
// ────────────────────────────────────────────────────────────────────

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground sm:text-[11px]">
      {children}
    </h2>
  );
}

function NeedsYouSkeleton() {
  return (
    <ul className="divide-y divide-border">
      {[0, 1, 2].map((i) => (
        <li key={i} className="flex items-center justify-between px-4 py-3 sm:px-6 sm:py-4">
          <div className="flex items-center gap-3">
            <div className="h-[6px] w-[6px] animate-pulse rounded-full bg-muted" />
            <div className="space-y-1.5">
              <div className="h-3 w-32 animate-pulse bg-muted" />
              <div className="h-2.5 w-20 animate-pulse bg-muted" />
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function InsightsSkeleton() {
  return (
    <ul className="space-y-4">
      {[0, 1, 2].map((i) => (
        <li key={i} className="space-y-1.5">
          <div className="flex items-start gap-2">
            <div className="mt-1.5 h-[6px] w-[6px] animate-pulse rounded-full bg-muted" />
            <div className="h-3 w-40 animate-pulse bg-muted" />
          </div>
          <div className="ml-4 h-2.5 w-full animate-pulse bg-muted" />
          <div className="ml-4 h-2.5 w-3/4 animate-pulse bg-muted" />
        </li>
      ))}
    </ul>
  );
}

function wowDelta(current: number, previous: number): string {
  if (previous === 0) {
    return current > 0 ? 'New activity this week' : 'No bookings yet this week';
  }
  const pct = Math.round(((current - previous) / previous) * 100);
  const sign = pct > 0 ? '↑' : pct < 0 ? '↓' : '→';
  return `${sign}${Math.abs(pct)}% vs last week`;
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}
