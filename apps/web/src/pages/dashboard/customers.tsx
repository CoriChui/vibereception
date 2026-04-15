import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import {
  EditorialField,
  EditorialInput,
  EditorialSubmitButton,
  EditorialCancelButton,
} from '@/components/ui/editorial-sheet';
import { customerApi, type CustomerListItem } from '@/lib/api-client';
import { formatRelativeDays, daysSince } from '@/lib/date-utils';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 25;

// ── Source kicker (from provider slug) ─────────────────────────────

function sourceLabel(provider: string | null): string {
  if (!provider) return '';
  const normalized = provider.trim().toUpperCase();
  switch (normalized) {
    case 'GOOGLE_CALENDAR':
      return 'Google Calendar';
    case 'CALENDLY':
      return 'Calendly';
    case 'SQUARE':
      return 'Square';
    case 'APPLE_CALENDAR':
      return 'Apple Calendar';
    case 'BUILT_IN':
      return 'Built-in';
    case 'AI':
    case 'AI_BOT':
      return 'AI booking';
    case 'WALK_IN':
    case 'WALKIN':
      return 'Walk-in';
    case 'SMART_IMPORT':
    case 'SMART_IMPORT_CSV':
    case 'SMART_IMPORT_PDF':
    case 'SMART_IMPORT_IMAGE':
    case 'SMART_IMPORT_PASTE':
    case 'IMPORT':
    case 'IMPORTED':
      return 'Imported';
    default:
      // Humanize unknown slugs: "SOME_PROVIDER" → "Some provider"
      return normalized
        .toLowerCase()
        .split('_')
        .map((p, i) => (i === 0 ? p.charAt(0).toUpperCase() + p.slice(1) : p))
        .join(' ');
  }
}

// ── Segmentation chip ──────────────────────────────────────────────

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
  const [search, setSearch] = useState('');
  const [committedSearch, setCommittedSearch] = useState('');
  const [offset, setOffset] = useState(0);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['customers', committedSearch, offset],
    queryFn: () =>
      customerApi.list({
        search: committedSearch || undefined,
        limit: PAGE_SIZE,
        offset,
      }),
    placeholderData: (prev) => prev,
  });

  const customers = data?.data ?? [];
  const total = data?.pagination.total ?? 0;
  const hasMore = offset + PAGE_SIZE < total;
  const hasPrev = offset > 0;

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    setCommittedSearch(search.trim());
    setOffset(0);
  }

  function handleClearSearch() {
    setSearch('');
    setCommittedSearch('');
    setOffset(0);
  }

  const description =
    total > 0
      ? `${total.toLocaleString()} customer${total !== 1 ? 's' : ''} across every booking source.`
      : 'Customers from every booking source — imports, AI bookings, and live DMs — appear here.';

  return (
    <div className="p-10 space-y-10 max-w-4xl">
      <PageHeader title="Customers" description={description} />

      {/* Search row */}
      <form onSubmit={handleSearchSubmit} className="flex items-end gap-6">
        <EditorialField label="Find a customer" htmlFor="customer-search" className="flex-1">
          <EditorialInput
            id="customer-search"
            type="search"
            placeholder="Name, phone, or email"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </EditorialField>
        <div className="flex items-center gap-4 pb-1">
          <EditorialSubmitButton type="submit">Search</EditorialSubmitButton>
          {committedSearch && (
            <EditorialCancelButton type="button" onClick={handleClearSearch}>
              Clear
            </EditorialCancelButton>
          )}
        </div>
      </form>

      {/* List */}
      <div>
        {isLoading && (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
          </div>
        )}

        {isError && (
          <div className="flex items-center justify-center py-16 text-sm text-destructive">
            Failed to load customers.
          </div>
        )}

        {!isLoading && !isError && customers.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <p
              className="font-display text-[20px] font-light italic leading-snug text-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
            >
              {committedSearch ? 'No matches' : 'No customers yet'}
            </p>
            <p
              className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
            >
              {committedSearch
                ? `Nothing matches "${committedSearch}".`
                : 'Connect a booking provider or run Smart Import to seed your customer list.'}
            </p>
          </div>
        )}

        {!isLoading && customers.length > 0 && (
          <div className="border border-border">
            {customers.map((c, idx) => (
              <CustomerRow key={c.id} customer={c} first={idx === 0} />
            ))}
          </div>
        )}

        {!isLoading && customers.length > 0 && (hasMore || hasPrev) && (
          <div className="flex items-center justify-center gap-8 py-10">
            {hasPrev && (
              <EditorialCancelButton
                type="button"
                onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
              >
                Previous
              </EditorialCancelButton>
            )}
            {hasMore && (
              <EditorialSubmitButton
                type="button"
                onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
              >
                Next
              </EditorialSubmitButton>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Row ───────────────────────────────────────────────────────────

function CustomerRow({ customer, first }: { customer: CustomerListItem; first: boolean }) {
  const displayName = customer.name?.trim() || customer.phone || customer.email || 'Anonymous';
  const kicker = customer.isSandbox ? 'Sandbox' : sourceLabel(customer.provider);

  // Prefer phone, fall back to email, then Instagram.
  const contact =
    customer.phone ?? customer.email ?? (customer.instagramId ? `@${customer.instagramId}` : null);

  const bookingLabel = `${customer.bookingCount} ${
    customer.bookingCount === 1 ? 'booking' : 'bookings'
  }`;
  const lastSeen = formatRelativeDays(customer.lastSeenAt);

  const segment = segmentOf(customer);

  return (
    <Link
      to={`/dashboard/customers/${customer.id}`}
      className={cn(
        'group relative flex flex-col items-stretch gap-3 bg-background px-8 py-6 text-left transition-colors',
        !first && 'border-t border-border',
        'hover:bg-accent/[0.03]',
        'focus:outline-none focus-visible:bg-accent/[0.05] focus-visible:ring-1 focus-visible:ring-accent/40',
      )}
    >
      {/* Left-edge accent bar reveals on hover */}
      <span
        aria-hidden
        className="absolute left-0 top-0 h-full w-[2px] origin-top scale-y-0 bg-accent transition-transform duration-200 group-hover:scale-y-100"
      />

      {/* Source kicker + optional Sandbox pill */}
      <div className="flex min-h-[12px] items-center gap-3">
        {kicker && !customer.isSandbox && (
          <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            {kicker}
          </span>
        )}
        {customer.isSandbox && (
          <span className="inline-flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.25em] text-accent/70">
            <span aria-hidden="true" className="block h-[6px] w-[6px] rounded-full bg-accent/40" />
            Playground
          </span>
        )}
      </div>

      {/* Name + segmentation chip */}
      <div className="flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-baseline sm:gap-6">
        <span
          className={cn(
            'min-w-0 truncate font-display text-[22px] font-light italic leading-[1.1]',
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
            {segment}
          </span>
        )}
      </div>

      {/* Champagne hairline */}
      <div className="h-px w-8 bg-accent/60" />

      {/* Contact + booking count + last visit */}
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
