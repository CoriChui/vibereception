import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2, Search, X, Check } from 'lucide-react';
import { adminApi, type AdminUserRow } from '@/lib/api-client';
import { PageHeader } from '@/components/ui/page-header';
import { cn } from '@/lib/utils';

/*
 * Internal admin overview — one row per user/salon so the founder can see at a
 * glance where each signup stopped: onboarding done or not, services added or
 * not, and whether Instagram is connected. Admin-only (gated in routes.tsx +
 * nav in dashboard-layout). Kept in English — internal tool.
 */

const ONBOARDING_STEPS = 5;

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function StatTile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="border border-border p-4 sm:p-5">
      <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
        {label}
      </p>
      <p className="mt-2 font-display text-[28px] font-light leading-none tracking-tight text-foreground">
        {value}
      </p>
      {sub && <p className="mt-1.5 text-[11px] text-muted-foreground/70">{sub}</p>}
    </div>
  );
}

function Pill({
  children,
  tone = 'muted',
}: {
  children: React.ReactNode;
  tone?: 'done' | 'muted' | 'warn';
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap text-[11px] tracking-wide',
        tone === 'done' && 'text-accent',
        tone === 'warn' && 'text-foreground',
        tone === 'muted' && 'text-muted-foreground/60',
      )}
    >
      {children}
    </span>
  );
}

function UserRow({ u }: { u: AdminUserRow }) {
  return (
    <tr className="border-b border-border align-top">
      {/* User */}
      <td className="py-4 pr-4">
        <p className="font-display text-[15px] font-light leading-tight text-foreground">
          {u.name ?? '—'}
        </p>
        <p className="mt-0.5 text-[12px] text-muted-foreground/70">{u.email}</p>
      </td>

      {/* Instagram */}
      <td className="py-4 pr-4">
        {u.instagramHandle ? (
          <a
            href={`https://instagram.com/${u.instagramHandle}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[13px] text-foreground underline-offset-4 hover:underline"
          >
            @{u.instagramHandle}
          </a>
        ) : u.instagramConnected ? (
          <Pill tone="warn">Connected</Pill>
        ) : (
          <Pill>Not connected</Pill>
        )}
      </td>

      {/* Onboarding */}
      <td className="py-4 pr-4">
        {u.onboardingComplete ? (
          <Pill tone="done">
            <Check className="h-3 w-3" strokeWidth={2} /> Done
          </Pill>
        ) : (
          <Pill tone="warn">
            Step {Math.min(u.onboardingStep + 1, ONBOARDING_STEPS)} / {ONBOARDING_STEPS}
          </Pill>
        )}
      </td>

      {/* Services */}
      <td className="py-4 pr-4">
        {u.serviceCount > 0 ? <Pill tone="warn">{u.serviceCount}</Pill> : <Pill>None</Pill>}
      </td>

      {/* Plan */}
      <td className="py-4 pr-4">
        {u.subscriptionStatus ? <Pill tone="warn">{u.subscriptionStatus}</Pill> : <Pill>—</Pill>}
      </td>

      {/* Joined */}
      <td className="py-4 whitespace-nowrap text-[12px] text-muted-foreground/70">
        {formatDate(u.createdAt)}
      </td>
    </tr>
  );
}

export default function AdminPage() {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');

  // Debounce the search box.
  useEffect(() => {
    const id = setTimeout(() => setSearch(searchInput.trim()), 250);
    return () => clearTimeout(id);
  }, [searchInput]);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['admin', 'users', search],
    queryFn: () => adminApi.listUsers({ search: search || undefined, limit: 200 }),
  });

  const rows = data?.data ?? [];
  const total = data?.pagination.total ?? 0;

  const stats = useMemo(() => {
    const onboarded = rows.filter((u) => u.onboardingComplete).length;
    const withServices = rows.filter((u) => u.serviceCount > 0).length;
    const withInstagram = rows.filter((u) => u.instagramConnected).length;
    const pct = (n: number) => (rows.length ? Math.round((n / rows.length) * 100) : 0);
    return { onboarded, withServices, withInstagram, pct };
  }, [rows]);

  const COLS = ['User', 'Instagram', 'Onboarding', 'Services', 'Plan', 'Joined'];

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 p-4 sm:p-6 md:p-10 pb-0 space-y-4 sm:space-y-6">
        <PageHeader
          title="Admin"
          description={
            total > 0
              ? `${total} ${total === 1 ? 'account' : 'accounts'} — where each one stopped.`
              : 'No accounts yet.'
          }
        />

        {/* Summary */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatTile label="Total" value={String(total)} />
          <StatTile
            label="Onboarded"
            value={String(stats.onboarded)}
            sub={`${stats.pct(stats.onboarded)}% of loaded`}
          />
          <StatTile
            label="With services"
            value={String(stats.withServices)}
            sub={`${stats.pct(stats.withServices)}% of loaded`}
          />
          <StatTile
            label="Instagram"
            value={String(stats.withInstagram)}
            sub={`${stats.pct(stats.withInstagram)}% of loaded`}
          />
        </div>

        {/* Search */}
        <div className="relative border-b border-border">
          <Search
            className="absolute left-0 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/50"
            strokeWidth={1.5}
          />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search by name, email, or @handle"
            className="w-full bg-transparent py-2.5 pl-6 pr-8 text-[14px] text-foreground placeholder:text-muted-foreground/40 focus:outline-none transition-colors"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput('')}
              className="absolute right-0 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground transition-colors"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-auto px-4 sm:px-6 md:px-10 pb-10">
        {isLoading && (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
          </div>
        )}

        {isError && (
          <div className="flex items-center justify-center py-16 text-sm text-destructive">
            Could not load users.
          </div>
        )}

        {!isLoading && !isError && rows.length === 0 && (
          <div className="flex items-center justify-center py-16 text-center">
            <p
              className="font-display text-[18px] font-light italic text-muted-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
            >
              {search ? 'No accounts match that search.' : 'No accounts yet.'}
            </p>
          </div>
        )}

        {!isLoading && !isError && rows.length > 0 && (
          <table className="w-full min-w-[720px] border-collapse text-left">
            <thead>
              <tr className="border-b border-border">
                {COLS.map((c) => (
                  <th
                    key={c}
                    className="pb-3 pr-4 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground"
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <UserRow key={u.id} u={u} />
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
