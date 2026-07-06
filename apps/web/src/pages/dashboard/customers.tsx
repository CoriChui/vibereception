import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Loader2, Search, X } from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import { customerApi, type CustomerListItem } from '@/lib/api-client';
import { useDebounce } from '@/lib/hooks/use-debounce';
import { useInfiniteScroll } from '@/lib/hooks/use-infinite-scroll';
import { formatRelativeDays, daysSince } from '@/lib/date-utils';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 25;

function sourceLabel(provider: string | null, t: TFunction<'dashboard'>): string {
  if (!provider) return '';
  const normalized = provider.trim().toUpperCase();
  switch (normalized) {
    // Brand / proper nouns — never translated.
    case 'GOOGLE_CALENDAR':
      return 'Google Calendar';
    case 'CALENDLY':
      return 'Calendly';
    case 'SQUARE':
      return 'Square';
    case 'APPLE_CALENDAR':
      return 'Apple Calendar';
    case 'BUILT_IN':
      return t('customers.source.builtIn');
    case 'AI':
    case 'AI_BOT':
      return t('customers.source.aiBooking');
    case 'WALK_IN':
    case 'WALKIN':
      return t('customers.source.walkIn');
    case 'SMART_IMPORT':
    case 'SMART_IMPORT_CSV':
    case 'SMART_IMPORT_PDF':
    case 'SMART_IMPORT_IMAGE':
    case 'SMART_IMPORT_PASTE':
    case 'IMPORT':
    case 'IMPORTED':
      return t('customers.source.imported');
    default:
      return normalized
        .toLowerCase()
        .split('_')
        .map((p, i) => (i === 0 ? p.charAt(0).toUpperCase() + p.slice(1) : p))
        .join(' ');
  }
}

type Segment = 'NEW' | 'REGULAR' | 'VIP' | 'DORMANT' | null;

function segmentOf(c: CustomerListItem): Segment {
  const bookings = c.bookingCount;
  const sinceFirst = daysSince(c.firstSeenAt);
  const sinceLast = daysSince(c.lastSeenAt);

  if (bookings >= 10) return 'VIP';
  if (sinceLast > 60 && bookings >= 2) return 'DORMANT';
  if (bookings >= 3 && sinceLast <= 60) return 'REGULAR';
  if (sinceFirst < 14) return 'NEW';
  return null;
}

// VIP stays literal; the rest resolve to translation keys.
const SEGMENT_LABEL_KEYS = {
  NEW: 'customers.segment.new',
  REGULAR: 'customers.segment.regular',
  DORMANT: 'customers.segment.dormant',
} as const;

function segmentLabel(seg: Exclude<Segment, null>, t: TFunction<'dashboard'>): string {
  return seg === 'VIP' ? 'VIP' : t(SEGMENT_LABEL_KEYS[seg]);
}

function segmentClass(seg: Exclude<Segment, null>): string {
  switch (seg) {
    case 'VIP':
      return 'text-accent';
    case 'REGULAR':
      return 'text-foreground';
    case 'NEW':
      return 'text-foreground';
    case 'DORMANT':
      return 'text-muted-foreground/70';
  }
}

export default function CustomersPage() {
  const { t } = useTranslation(['dashboard', 'common']);
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounce(searchInput.trim());

  const { data, isLoading, isError, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useInfiniteQuery({
      queryKey: ['customers', search],
      queryFn: ({ pageParam = 0 }) =>
        customerApi.list({
          search: search || undefined,
          limit: PAGE_SIZE,
          offset: pageParam as number,
        }),
      initialPageParam: 0,
      getNextPageParam: (lastPage) => {
        const nextOffset = lastPage.pagination.offset + lastPage.pagination.limit;
        return nextOffset < lastPage.pagination.total ? nextOffset : undefined;
      },
    });

  const customers = data?.pages.flatMap((p) => p.data) ?? [];
  const total = data?.pages[0]?.pagination.total ?? 0;

  const { scrollRef, sentinelRef } = useInfiniteScroll({
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  });

  const description =
    total > 0 ? t('customers.countDescription', { count: total }) : t('customers.emptyDescription');

  return (
    <div className="flex h-full flex-col max-w-4xl">
      <div className="shrink-0 p-4 sm:p-6 md:p-10 pb-0 space-y-4 sm:space-y-6">
        <PageHeader title={t('customers.title')} description={description} />

        <div className="relative border-b border-border">
          <Search
            className="absolute left-0 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/50"
            strokeWidth={1.5}
          />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t('customers.searchPlaceholder')}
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

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 sm:px-6 md:px-10">
        {isLoading && (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
          </div>
        )}

        {isError && (
          <div className="flex items-center justify-center py-16 text-sm text-destructive">
            {t('customers.loadError')}
          </div>
        )}

        {!isLoading && !isError && customers.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <p
              className="font-display text-[20px] font-light italic leading-snug text-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
            >
              {search ? t('customers.emptyNoMatch') : t('customers.emptyNone')}
            </p>
            <p
              className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
            >
              {search
                ? t('customers.emptyNoMatchDesc', { query: search })
                : t('customers.emptyNoneDesc')}
            </p>
          </div>
        )}

        {!isLoading &&
          customers.map((c, idx) => <CustomerRow key={c.id} customer={c} first={idx === 0} />)}

        <div ref={sentinelRef} className="h-1" />

        {isFetchingNextPage && (
          <div className="flex items-center justify-center py-6">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" strokeWidth={1.5} />
          </div>
        )}
      </div>
    </div>
  );
}

function CustomerRow({ customer, first }: { customer: CustomerListItem; first: boolean }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const displayName =
    customer.name?.trim() || customer.phone || customer.email || t('customers.anonymous');
  const kicker = customer.isSandbox ? t('customers.sandbox') : sourceLabel(customer.provider, t);

  const contact =
    customer.phone ?? customer.email ?? (customer.instagramId ? `@${customer.instagramId}` : null);

  const bookingLabel = t('customers.bookingsCount', { count: customer.bookingCount });
  const lastSeen = formatRelativeDays(customer.lastSeenAt);

  const segment = segmentOf(customer);

  return (
    <Link
      to={`/dashboard/customers/${customer.id}`}
      className={cn(
        'group relative flex flex-col items-stretch gap-1.5 sm:gap-3 bg-background px-3 sm:px-4 py-3 sm:py-5 text-left transition-colors hover:bg-accent/[0.03] rounded-sm',
        !first && 'border-t border-border',
        'hover:bg-accent/[0.03]',
        'focus:outline-none focus-visible:bg-accent/[0.05] focus-visible:ring-1 focus-visible:ring-accent/40',
      )}
    >
      <span
        aria-hidden
        className="absolute left-0 top-0 h-full w-[2px] origin-top scale-y-0 bg-accent transition-transform duration-200 group-hover:scale-y-100"
      />

      <div className="flex min-h-[12px] items-center gap-3">
        {kicker && !customer.isSandbox && (
          <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            {kicker}
          </span>
        )}
        {customer.isSandbox && (
          <span className="inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.25em] text-accent/70">
            <span aria-hidden="true" className="block h-[6px] w-[6px] rounded-full bg-accent/40" />
            {t('customers.playground')}
          </span>
        )}
      </div>

      <div className="flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-baseline sm:gap-6">
        <span
          className={cn(
            'min-w-0 truncate font-display text-[18px] sm:text-[22px] font-light italic leading-[1.1]',
            customer.isSandbox ? 'text-muted-foreground' : 'text-foreground',
          )}
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 330" }}
        >
          {displayName}
        </span>
        {segment && (
          <span
            className={cn(
              'shrink-0 self-start text-[10px] font-medium uppercase tracking-[0.28em] sm:self-auto',
              segmentClass(segment),
            )}
          >
            {segmentLabel(segment, t)}
          </span>
        )}
      </div>

      <div className="h-px w-8 bg-accent/60" />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] leading-relaxed text-muted-foreground">
        {contact && <span className="truncate">{contact}</span>}
        {contact && <span className="text-muted-foreground/40">·</span>}
        <span>{bookingLabel}</span>
        {lastSeen && (
          <>
            <span className="text-muted-foreground/40">·</span>
            <span>{lastSeen}</span>
          </>
        )}
      </div>
    </Link>
  );
}
