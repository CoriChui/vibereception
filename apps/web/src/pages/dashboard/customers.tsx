import { useState } from 'react';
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
import { cn } from '@/lib/utils';

const PAGE_SIZE = 25;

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
  });

  const customers = data?.data ?? [];
  const total = data?.pagination.total ?? 0;
  const hasMore = offset + PAGE_SIZE < total;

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
          <div className="divide-y divide-border">
            {customers.map((c) => (
              <CustomerRow key={c.id} customer={c} />
            ))}
          </div>
        )}

        {!isLoading && customers.length > 0 && (hasMore || offset > 0) && (
          <div className="flex items-center justify-center gap-8 py-10">
            {hasMore && (
              <EditorialSubmitButton
                type="button"
                onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
              >
                Load more
              </EditorialSubmitButton>
            )}
            {offset > 0 && (
              <EditorialCancelButton type="button" onClick={() => setOffset(0)}>
                Show less
              </EditorialCancelButton>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function CustomerRow({ customer }: { customer: CustomerListItem }) {
  const displayName = customer.name?.trim() || customer.phone || customer.email || 'Anonymous';
  const contactBits: string[] = [];
  if (customer.phone) contactBits.push(customer.phone);
  if (customer.email) contactBits.push(customer.email);
  if (customer.instagramId) contactBits.push(`@${customer.instagramId}`);

  return (
    <div className="flex items-center justify-between gap-6 py-5">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-3">
          <p
            className={cn(
              'text-[14px] font-medium truncate',
              customer.isSandbox ? 'italic text-muted-foreground' : 'text-foreground',
            )}
          >
            {displayName}
          </p>
          {customer.isSandbox && (
            <span className="inline-flex items-center gap-2 text-[9px] font-medium uppercase tracking-[0.22em] text-accent/70">
              <span
                aria-hidden="true"
                className="block h-[6px] w-[6px] rounded-full bg-accent/40"
              />
              Sandbox
            </span>
          )}
        </div>
        {contactBits.length > 0 && (
          <p className="text-[12px] text-muted-foreground truncate">{contactBits.join(' · ')}</p>
        )}
      </div>
      <div className="flex items-center gap-8 shrink-0">
        <span
          className={cn(
            'text-[10px] font-medium uppercase tracking-[0.22em]',
            customer.bookingCount > 0 ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          {customer.bookingCount} {customer.bookingCount === 1 ? 'booking' : 'bookings'}
        </span>
        <span className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
          {formatRelative(new Date(customer.lastSeenAt))}
        </span>
      </div>
    </div>
  );
}

function formatRelative(date: Date): string {
  const diffMs = Date.now() - date.getTime();
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (days < 1) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}
