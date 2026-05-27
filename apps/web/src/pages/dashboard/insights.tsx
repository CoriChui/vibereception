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
  conversationApi,
  leadApi,
  salonApi,
  type InsightsData,
} from '@/lib/api-client';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard, StatCardSkeleton } from '@/components/dashboard/stat-card';
import { UpgradeBanner } from '@/components/dashboard/upgrade-gate';

/*
 * Insights page — editorial analytics dashboard.
 * Shows key metrics for the current month: bookings, conversations,
 * handoff rate, booking source breakdown, busiest days, top services.
 */

// ── Colour palette (editorial dark theme) ────────────────────────────
const ACCENT = 'hsl(39, 100%, 79%)'; // champagne
const MUTED = 'hsl(0, 0%, 30%)';
const PIE_COLORS = [
  'hsl(39, 100%, 79%)', // AI_BOT — champagne
  'hsl(39, 60%, 55%)', // MANUAL — warm gold
  'hsl(0, 0%, 50%)', // PROVIDER_SYNC — mid grey
  'hsl(0, 0%, 35%)', // IMPORTED — dark grey
];

const DAY_LABELS: Record<string, string> = {
  monday: 'Mon',
  tuesday: 'Tue',
  wednesday: 'Wed',
  thursday: 'Thu',
  friday: 'Fri',
  saturday: 'Sat',
  sunday: 'Sun',
};

const CREATED_VIA_LABELS: Record<string, string> = {
  AI_BOT: 'AI',
  MANUAL: 'Manual',
  PROVIDER_SYNC: 'Synced',
  IMPORTED: 'Imported',
};

function formatPercentChange(current: number, previous: number): string {
  if (previous === 0) return current > 0 ? '+100%' : '0%';
  const change = ((current - previous) / previous) * 100;
  const sign = change >= 0 ? '+' : '';
  return `${sign}${Math.round(change)}%`;
}

function PercentBadge({ current, previous }: { current: number; previous: number }) {
  const text = formatPercentChange(current, previous);
  const isPositive = current >= previous;

  return (
    <span
      className={`inline-block text-[11px] font-medium tracking-wide ${
        isPositive ? 'text-accent' : 'text-muted-foreground'
      }`}
    >
      {text} vs last month
    </span>
  );
}

// ── Section header ───────────────────────────────────────────────────

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
      {children}
    </h2>
  );
}

// ── Custom Recharts tooltip ──────────────────────────────────────────

function EditorialTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ value: number }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="border border-border bg-background px-3 py-2 text-[12px]">
      <p className="font-medium text-foreground">{label}</p>
      <p className="text-muted-foreground">{payload[0].value} bookings</p>
    </div>
  );
}

// ── Pie tooltip ──────────────────────────────────────────────────────

function PieTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number }>;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="border border-border bg-background px-3 py-2 text-[12px]">
      <p className="font-medium text-foreground">{payload[0].name}</p>
      <p className="text-muted-foreground">{payload[0].value} bookings</p>
    </div>
  );
}

// ── Charts ───────────────────────────────────────────────────────────

function DayOfWeekChart({ data }: { data: InsightsData['bookings']['byDayOfWeek'] }) {
  const chartData = Object.entries(data).map(([day, count]) => ({
    day: DAY_LABELS[day] ?? day,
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
  const chartData = Object.entries(data)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => ({
      name: CREATED_VIA_LABELS[key] ?? key,
      value: count,
    }));

  if (chartData.length === 0) {
    return <p className="py-8 text-center text-[13px] italic text-muted-foreground">No data yet</p>;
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
  if (data.length === 0) {
    return <p className="py-8 text-center text-[13px] italic text-muted-foreground">No data yet</p>;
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

// ── Skeleton ─────────────────────────────────────────────────────────

function ChartSkeleton({ height = 'h-[160px]' }: { height?: string }) {
  return <div className={`${height} w-full animate-pulse bg-muted/30`} />;
}

// ── Main page ────────────────────────────────────────────────────────

const REFETCH_INTERVAL = 30_000;

export default function InsightsPage() {
  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });
  const salonId = salon?.id;

  const { data: activeConvs, isLoading: loadingActive } = useQuery({
    queryKey: ['conversations', salonId, 'active'],
    queryFn: () => conversationApi.list(salonId!, { status: 'ACTIVE', limit: 1 }),
    enabled: !!salonId,
    refetchInterval: REFETCH_INTERVAL,
  });
  const { data: handoffConvs, isLoading: loadingHandoff } = useQuery({
    queryKey: ['conversations', salonId, 'handoff'],
    queryFn: () =>
      conversationApi.list(salonId!, { assignedTo: 'HUMAN', status: 'ACTIVE', limit: 1 }),
    enabled: !!salonId,
    refetchInterval: REFETCH_INTERVAL,
  });
  const { data: newLeads, isLoading: loadingLeads } = useQuery({
    queryKey: ['leads', salonId, 'new'],
    queryFn: () => leadApi.list(salonId!, { status: 'NEW', limit: 1 }),
    enabled: !!salonId,
    refetchInterval: REFETCH_INTERVAL,
  });

  const liveLoading = !salonId || loadingActive || loadingHandoff || loadingLeads;

  const { data, isLoading } = useQuery({
    queryKey: ['insights'],
    queryFn: () => insightsApi.get(),
    staleTime: 60_000,
  });

  const handoffRate =
    data && data.conversations.total > 0
      ? Math.round((data.conversations.handoffs / data.conversations.total) * 100)
      : 0;

  return (
    <div className="p-4 sm:p-6 md:p-10 space-y-6 sm:space-y-8 md:space-y-10 max-w-4xl">
      <PageHeader
        title="Overview"
        description="A quiet pulse of everything VibeReception is handling for you right now."
      />

      <UpgradeBanner feature="AI receptionist" />

      {/* ── Live stats (real-time, 30s refresh) ──────────────────── */}
      <div className="grid gap-px border border-border bg-border sm:grid-cols-3">
        {liveLoading ? (
          <>
            <StatCardSkeleton />
            <StatCardSkeleton />
            <StatCardSkeleton />
          </>
        ) : (
          <>
            <StatCard
              label="Active conversations"
              value={activeConvs?.pagination.total ?? 0}
              description="Currently handled by AI"
            />
            <StatCard
              label="Needs attention"
              value={handoffConvs?.pagination.total ?? 0}
              description="Awaiting human handoff"
              variant="warning"
            />
            <StatCard
              label="New leads"
              value={newLeads?.pagination.total ?? 0}
              description="Not yet engaged"
            />
          </>
        )}
      </div>

      {/* ── Monthly stats ────────────────────────────────────────── */}
      <section className="space-y-3 sm:space-y-4">
        <SectionTitle>This month</SectionTitle>
        <div className="grid gap-px border border-border bg-border sm:grid-cols-3">
          {isLoading ? (
            <>
              <StatCardSkeleton />
              <StatCardSkeleton />
              <StatCardSkeleton />
            </>
          ) : (
            <>
              <StatCard
                label="Bookings"
                value={data?.bookings.total ?? 0}
                description={
                  data ? (
                    <PercentBadge
                      current={data.bookings.total}
                      previous={data.bookings.previousTotal}
                    />
                  ) : undefined
                }
              />
              <StatCard label="Conversations" value={data?.conversations.total ?? 0} />
              <StatCard
                label="Handoff rate"
                value={`${handoffRate}%`}
                description={`${data?.conversations.handoffs ?? 0} escalated`}
              />
            </>
          )}
        </div>
      </section>

      {/* ── Booking source breakdown ───────────────────────────── */}
      <section className="space-y-3 sm:space-y-4">
        <SectionTitle>Booking sources</SectionTitle>
        <div className="border border-border bg-background p-4 sm:p-6 md:p-8">
          {isLoading ? (
            <ChartSkeleton height="h-[130px]" />
          ) : (
            <CreatedViaChart data={data!.bookings.byCreatedVia} />
          )}
        </div>
      </section>

      {/* ── Two-column: Day of week + Top services ─────────────── */}
      <div className="grid gap-4 sm:gap-6 md:gap-8 lg:grid-cols-2">
        <section className="space-y-3 sm:space-y-4">
          <SectionTitle>Busiest days</SectionTitle>
          <div className="border border-border bg-background p-4 sm:p-6 md:p-8">
            {isLoading ? <ChartSkeleton /> : <DayOfWeekChart data={data!.bookings.byDayOfWeek} />}
          </div>
        </section>

        <section className="space-y-3 sm:space-y-4">
          <SectionTitle>Top services</SectionTitle>
          <div className="border border-border bg-background p-4 sm:p-6 md:p-8">
            {isLoading ? <ChartSkeleton /> : <TopServicesChart data={data!.bookings.topServices} />}
          </div>
        </section>
      </div>
    </div>
  );
}
