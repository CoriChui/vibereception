import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  ResponsiveContainer,
  Cell,
  PieChart,
  Pie,
  Tooltip,
} from 'recharts';
import {
  insightsApi,
  salonApi,
  type HomeSummaryData,
  type InsightsData,
  type Recommendation,
  type RecommendationsData,
} from '@/lib/api-client';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard, StatCardSkeleton } from '@/components/dashboard/stat-card';
import { UpgradeBanner } from '@/components/dashboard/upgrade-gate';
import { ConnectInstagramBanner } from '@/components/dashboard/connect-instagram-banner';

/*
 * Overview — single-page dashboard merging the former Home + Analytics
 * pages. Top-down information hierarchy:
 *   1. Today        (operational, real-time)
 *   2. This week    (trend, last 7 days)
 *   3. This month   (aggregate, prior 30d vs the month before)
 *   4. Needs review (action items — flagged messages)
 *   5. Breakdown    (charts — sources / busiest days / top services)
 * Sticky right panel: AI Insights — surfaces dynamic recommendations.
 */

const REFETCH_INTERVAL = 30_000;
const ACCENT = 'hsl(39, 100%, 79%)';
const MUTED = 'hsl(0, 0%, 30%)';
const PIE_COLORS = [
  'hsl(39, 100%, 79%)',
  'hsl(39, 60%, 55%)',
  'hsl(0, 0%, 50%)',
  'hsl(0, 0%, 35%)',
];

const DAY_LABEL_KEYS = {
  monday: 'home.chartDays.monday',
  tuesday: 'home.chartDays.tuesday',
  wednesday: 'home.chartDays.wednesday',
  thursday: 'home.chartDays.thursday',
  friday: 'home.chartDays.friday',
  saturday: 'home.chartDays.saturday',
  sunday: 'home.chartDays.sunday',
} as const;

// AI_BOT stays literal "AI"; the rest resolve to translation keys.
const CREATED_VIA_LABEL_KEYS = {
  MANUAL: 'home.createdVia.manual',
  PROVIDER_SYNC: 'home.createdVia.synced',
  IMPORTED: 'home.createdVia.imported',
} as const;

export default function HomePage() {
  const { t } = useTranslation(['dashboard', 'common']);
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

  const { data: monthly, isLoading: monthlyLoading } = useQuery({
    queryKey: ['insights'],
    queryFn: () => insightsApi.get(),
    staleTime: 60_000,
  });

  return (
    <div className="p-4 sm:p-6 md:p-10 max-w-6xl">
      <ConnectInstagramBanner />

      <PageHeader
        title={salon ? t('home.greeting', { name: salon.name }) : t('home.title')}
        description={t('home.description')}
      />

      <UpgradeBanner feature={t('home.upgradeFeature')} />

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_320px] lg:gap-8 xl:gap-10">
        <div className="space-y-6 sm:space-y-8 md:space-y-10 min-w-0">
          <TodaySection data={summary} loading={summaryLoading} />
          <ThisWeekSection data={summary} loading={summaryLoading} />
          <ThisMonthSection data={monthly} loading={monthlyLoading} />
          <NeedsReviewSection data={summary} loading={summaryLoading} />
          <BreakdownSection data={monthly} loading={monthlyLoading} />
        </div>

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
  const { t } = useTranslation(['dashboard', 'common']);
  return (
    <section className="space-y-3 sm:space-y-4">
      <SectionTitle>{t('home.sections.today')}</SectionTitle>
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
              label={t('home.today.newDms')}
              value={data.today.dms}
              description={t('home.today.newDmsDesc')}
            />
            <StatCard
              label={t('home.today.aiReplied')}
              value={data.today.aiReplies}
              description={t('home.today.aiRepliedDesc')}
            />
            <StatCard
              label={t('home.today.newBookings')}
              value={data.today.bookings}
              description={t('home.today.newBookingsDesc')}
            />
            <StatCard
              label={t('home.today.needsAttention')}
              value={data.today.needsAttention}
              description={t('home.today.needsAttentionDesc')}
              variant="warning"
            />
          </>
        )}
      </div>
    </section>
  );
}

function ThisWeekSection({ data, loading }: { data?: HomeSummaryData; loading: boolean }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const wow = data ? wowDelta(data.thisWeek.bookings, data.thisWeek.bookingsLastWeek, t) : null;
  const conversionRate =
    data && data.thisWeek.conversations > 0
      ? Math.round((data.thisWeek.bookings / data.thisWeek.conversations) * 100)
      : 0;

  return (
    <section className="space-y-3 sm:space-y-4">
      <SectionTitle>{t('home.sections.thisWeek')}</SectionTitle>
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
              label={t('home.week.conversations')}
              value={data.thisWeek.conversations}
              description={t('home.week.conversationsDesc')}
            />
            <StatCard
              label={t('home.week.bookings')}
              value={data.thisWeek.bookings}
              description={wow ?? t('home.week.noPriorWeek')}
            />
            <StatCard
              label={t('home.week.conversion')}
              value={`${conversionRate}%`}
              description={t('home.week.conversionDesc')}
            />
            <StatCard
              label={t('home.week.takenOver')}
              value={data.thisWeek.handoffs}
              description={t('home.week.takenOverDesc')}
            />
          </>
        )}
      </div>
    </section>
  );
}

function ThisMonthSection({ data, loading }: { data?: InsightsData; loading: boolean }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const handoffRate =
    data && data.conversations.total > 0
      ? Math.round((data.conversations.handoffs / data.conversations.total) * 100)
      : 0;

  return (
    <section className="space-y-3 sm:space-y-4">
      <SectionTitle>{t('home.sections.thisMonth')}</SectionTitle>
      <div className="grid gap-px border border-border bg-border grid-cols-1 sm:grid-cols-3">
        {loading || !data ? (
          <>
            <StatCardSkeleton />
            <StatCardSkeleton />
            <StatCardSkeleton />
          </>
        ) : (
          <>
            <StatCard
              label={t('home.month.bookings')}
              value={data.bookings.total}
              description={
                <PercentBadge
                  current={data.bookings.total}
                  previous={data.bookings.previousTotal}
                />
              }
            />
            <StatCard
              label={t('home.month.conversations')}
              value={data.conversations.total}
              description={t('home.month.conversationsDesc')}
            />
            <StatCard
              label={t('home.month.handoffRate')}
              value={`${handoffRate}%`}
              description={t('home.month.escalated', { count: data.conversations.handoffs })}
            />
          </>
        )}
      </div>
    </section>
  );
}

function NeedsReviewSection({ data, loading }: { data?: HomeSummaryData; loading: boolean }) {
  const { t } = useTranslation(['dashboard', 'common']);
  return (
    <section className="space-y-3 sm:space-y-4">
      <SectionTitle>{t('home.sections.needsReview')}</SectionTitle>
      <div className="border border-border bg-background">
        {loading || !data ? (
          <NeedsReviewSkeleton />
        ) : data.needsYou.length === 0 ? (
          <div className="px-6 py-8 text-center">
            <p
              className="font-display text-[14px] font-light italic text-muted-foreground sm:text-[15px]"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
            >
              {t('home.needsReview.empty')}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {data.needsYou.map((item) => (
              <li key={item.messageId}>
                <Link
                  to={`/dashboard/conversations/${item.conversationId}`}
                  className="flex items-center justify-between px-4 py-3 transition-colors hover:bg-muted/30 sm:px-6 sm:py-4"
                >
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="block h-[6px] w-[6px] rounded-full bg-destructive shadow-[0_0_0_3px_hsl(var(--destructive)/0.18)]"
                    />
                    <div>
                      <p className="font-medium text-sm text-foreground">
                        @{item.externalUserName ?? t('home.needsReview.unknownUser')}
                      </p>
                      <p
                        className="font-display text-[12px] font-light italic text-muted-foreground"
                        style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                      >
                        {item.reviewReason ?? t('home.needsReview.flaggedFallback')}
                      </p>
                    </div>
                  </div>
                  <span className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                    {t('home.needsReview.review')}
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

function BreakdownSection({ data, loading }: { data?: InsightsData; loading: boolean }) {
  const { t } = useTranslation(['dashboard', 'common']);
  return (
    <section className="space-y-3 sm:space-y-4">
      <SectionTitle>{t('home.sections.breakdown')}</SectionTitle>

      <div className="space-y-4 sm:space-y-6">
        <div className="border border-border bg-background p-4 sm:p-6 md:p-8">
          <h3 className="mb-4 text-[11px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
            {t('home.breakdown.bySource')}
          </h3>
          {loading || !data ? (
            <ChartSkeleton height="h-[130px]" />
          ) : (
            <CreatedViaChart data={data.bookings.byCreatedVia} />
          )}
        </div>

        <div className="grid gap-4 sm:gap-6 lg:grid-cols-2">
          <div className="border border-border bg-background p-4 sm:p-6 md:p-8">
            <h3 className="mb-4 text-[11px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
              {t('home.breakdown.busiestDays')}
            </h3>
            {loading || !data ? (
              <ChartSkeleton />
            ) : (
              <DayOfWeekChart data={data.bookings.byDayOfWeek} />
            )}
          </div>

          <div className="border border-border bg-background p-4 sm:p-6 md:p-8">
            <h3 className="mb-4 text-[11px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
              {t('home.breakdown.topServices')}
            </h3>
            {loading || !data ? (
              <ChartSkeleton />
            ) : (
              <TopServicesChart data={data.bookings.topServices} />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

// ────────────────────────────────────────────────────────────────────
// Insights side panel
// ────────────────────────────────────────────────────────────────────

function InsightsPanel({ data, loading }: { data?: RecommendationsData; loading: boolean }) {
  const { t } = useTranslation(['dashboard', 'common']);
  return (
    <div className="border border-border bg-background p-4 sm:p-6">
      <div className="mb-4 flex items-center gap-2">
        <span className="block h-[6px] w-[6px] rounded-full bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]" />
        <span className="text-[9px] font-medium uppercase tracking-[0.25em] text-muted-foreground sm:text-[10px]">
          {t('home.insights.label')}
        </span>
      </div>

      {loading ? (
        <InsightsSkeleton />
      ) : !data || data.recommendations.length === 0 ? (
        <p
          className="font-display text-[13px] font-light italic text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {t('home.insights.empty')}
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
// Chart components (ported from former Insights page)
// ────────────────────────────────────────────────────────────────────

function DayOfWeekChart({ data }: { data: InsightsData['bookings']['byDayOfWeek'] }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const chartData = Object.entries(data).map(([day, count]) => ({
    day: day in DAY_LABEL_KEYS ? t(DAY_LABEL_KEYS[day as keyof typeof DAY_LABEL_KEYS]) : day,
    count,
  }));
  const maxCount = Math.max(...chartData.map((d) => d.count), 1);

  return (
    <ResponsiveContainer width="100%" height={160}>
      <BarChart data={chartData} margin={{ top: 8, right: 0, bottom: 0, left: -20 }}>
        <XAxis
          dataKey="day"
          axisLine={false}
          tickLine={false}
          tick={{ fontSize: 11, fill: 'hsl(0, 0%, 50%)' }}
        />
        <YAxis
          axisLine={false}
          tickLine={false}
          tick={{ fontSize: 11, fill: 'hsl(0, 0%, 40%)' }}
          allowDecimals={false}
        />
        <Tooltip content={<EditorialTooltip />} cursor={{ fill: 'hsl(0, 0%, 12%)' }} />
        <Bar dataKey="count" radius={[2, 2, 0, 0]} maxBarSize={40}>
          {chartData.map((entry, index) => (
            <Cell key={index} fill={entry.count === maxCount ? ACCENT : MUTED} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

function CreatedViaChart({ data }: { data: InsightsData['bookings']['byCreatedVia'] }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const chartData = Object.entries(data)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => ({
      name:
        key === 'AI_BOT'
          ? 'AI'
          : key in CREATED_VIA_LABEL_KEYS
            ? t(CREATED_VIA_LABEL_KEYS[key as keyof typeof CREATED_VIA_LABEL_KEYS])
            : key,
      value: count,
    }));

  if (chartData.length === 0) {
    return (
      <p className="py-8 text-center text-[13px] italic text-muted-foreground">
        {t('home.breakdown.noData')}
      </p>
    );
  }

  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start sm:gap-8">
      <ResponsiveContainer width={130} height={130}>
        <PieChart>
          <Pie
            data={chartData}
            cx="50%"
            cy="50%"
            innerRadius={36}
            outerRadius={58}
            dataKey="value"
            strokeWidth={0}
          >
            {chartData.map((_, index) => (
              <Cell key={index} fill={PIE_COLORS[index % PIE_COLORS.length]} />
            ))}
          </Pie>
          <Tooltip content={<PieTooltip />} />
        </PieChart>
      </ResponsiveContainer>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {chartData.map((entry, index) => (
          <div key={entry.name} className="flex items-center gap-2">
            <span
              className="block h-2 w-2 rounded-full"
              style={{ backgroundColor: PIE_COLORS[index % PIE_COLORS.length] }}
            />
            <span className="text-[12px] text-muted-foreground">
              {entry.name} <span className="font-medium text-foreground">{entry.value}</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function TopServicesChart({ data }: { data: InsightsData['bookings']['topServices'] }) {
  const { t } = useTranslation(['dashboard', 'common']);
  if (data.length === 0) {
    return (
      <p className="py-8 text-center text-[13px] italic text-muted-foreground">
        {t('home.breakdown.noData')}
      </p>
    );
  }
  const maxCount = Math.max(...data.map((d) => d.count), 1);

  return (
    <div className="space-y-3">
      {data.map((service, index) => {
        const widthPercent = (service.count / maxCount) * 100;
        return (
          <div key={service.name} className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-4">
              <span className="min-w-0 truncate text-[13px] text-foreground">{service.name}</span>
              <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">
                {service.count}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden bg-border/40">
              <div
                className="h-full transition-all duration-500"
                style={{
                  width: `${widthPercent}%`,
                  backgroundColor: index === 0 ? ACCENT : MUTED,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// Skeletons + helpers
// ────────────────────────────────────────────────────────────────────

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground sm:text-[11px]">
      {children}
    </h2>
  );
}

function ChartSkeleton({ height = 'h-[160px]' }: { height?: string }) {
  return <div className={`${height} w-full animate-pulse bg-muted/30`} />;
}

function NeedsReviewSkeleton() {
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

function EditorialTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ value: number }>;
  label?: string;
}) {
  const { t } = useTranslation(['dashboard', 'common']);
  if (!active || !payload?.length) return null;
  return (
    <div className="border border-border bg-background px-3 py-2 text-[12px]">
      <p className="font-medium text-foreground">{label}</p>
      <p className="text-muted-foreground">
        {t('home.bookingsCount', { count: payload[0].value })}
      </p>
    </div>
  );
}

function PieTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number }>;
}) {
  const { t } = useTranslation(['dashboard', 'common']);
  if (!active || !payload?.length) return null;
  return (
    <div className="border border-border bg-background px-3 py-2 text-[12px]">
      <p className="font-medium text-foreground">{payload[0].name}</p>
      <p className="text-muted-foreground">
        {t('home.bookingsCount', { count: payload[0].value })}
      </p>
    </div>
  );
}

function PercentBadge({ current, previous }: { current: number; previous: number }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const text = formatPercentChange(current, previous);
  const isPositive = current >= previous;
  return (
    <span
      className={`inline-block text-[11px] font-medium tracking-wide ${
        isPositive ? 'text-accent' : 'text-muted-foreground'
      }`}
    >
      {t('home.month.vsLastMonth', { text })}
    </span>
  );
}

function formatPercentChange(current: number, previous: number): string {
  if (previous === 0) return current > 0 ? '+100%' : '0%';
  const change = ((current - previous) / previous) * 100;
  const sign = change >= 0 ? '+' : '';
  return `${sign}${Math.round(change)}%`;
}

function wowDelta(current: number, previous: number, t: TFunction<'dashboard'>): string {
  if (previous === 0) {
    return current > 0 ? t('home.wow.newActivity') : t('home.wow.noBookings');
  }
  const pct = Math.round(((current - previous) / previous) * 100);
  const sign = pct > 0 ? '↑' : pct < 0 ? '↓' : '→';
  return t('home.wow.delta', { sign, pct: Math.abs(pct) });
}
