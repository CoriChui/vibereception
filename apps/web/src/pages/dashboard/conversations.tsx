import { useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import { EditorialSubmitButton, EditorialCancelButton } from '@/components/ui/editorial-sheet';
import { conversationApi, salonApi } from '@/lib/api-client';
import { ConversationListItem } from '@/components/dashboard/conversation-list-item';
import { cn } from '@/lib/utils';
import type { ConversationStatus } from '@receptionist/shared';

const PAGE_SIZE = 20;

type FilterStatus = 'ALL' | ConversationStatus;

const FILTER_TABS: { value: FilterStatus; label: string; apiStatus?: ConversationStatus }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'ACTIVE', label: 'Active', apiStatus: 'ACTIVE' },
  { value: 'HANDOFF', label: 'Handoff', apiStatus: 'HANDOFF' },
  { value: 'CLOSED', label: 'Closed', apiStatus: 'CLOSED' },
];

export default function ConversationsPage() {
  const [activeFilter, setActiveFilter] = useState<FilterStatus>('ALL');
  const [offset, setOffset] = useState(0);

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const salonId = salon?.id ?? '';

  const { data, isLoading, isError } = useQuery({
    queryKey: ['conversations', salonId, activeFilter, offset],
    queryFn: () =>
      conversationApi.list(salonId, {
        status: activeFilter === 'ALL' ? undefined : activeFilter,
        limit: PAGE_SIZE,
        offset,
      }),
    enabled: !!salonId,
    refetchInterval: 30_000,
  });

  // Per-tab counts — run a parallel query per filter with limit=1 and
  // read the pagination.total off the meta envelope. A dedicated
  // aggregate endpoint would be preferable at scale, but at MVP volumes
  // four cached count calls cost roughly nothing and keep the
  // conversations controller untouched.
  const countQueries = useQueries({
    queries: FILTER_TABS.map((tab) => ({
      queryKey: ['conversations-count', salonId, tab.value],
      queryFn: () =>
        conversationApi.list(salonId, {
          status: tab.apiStatus,
          limit: 1,
          offset: 0,
        }),
      enabled: !!salonId,
      refetchInterval: 30_000,
    })),
  });

  const conversations = data?.data ?? [];
  const total = data?.pagination.total ?? 0;
  const hasMore = offset + PAGE_SIZE < total;

  function handleFilterChange(value: FilterStatus) {
    setActiveFilter(value);
    setOffset(0);
  }

  function handleLoadMore() {
    setOffset((prev) => prev + PAGE_SIZE);
  }

  function handleShowLess() {
    setOffset(0);
  }

  const allCount = countQueries[0]?.data?.pagination.total ?? 0;
  const description =
    allCount > 0
      ? `${allCount} conversation${allCount !== 1 ? 's' : ''} handled by VibeReception.`
      : 'Every message VibeReception handles on your behalf lives here.';

  return (
    <div className="p-10 space-y-10 max-w-4xl">
      <PageHeader title="Conversations" description={description} />

      {/* Filter rail */}
      <div className="flex items-center gap-10 border-b border-border overflow-x-auto">
        {FILTER_TABS.map(({ value, label }, idx) => {
          const active = activeFilter === value;
          const countQuery = countQueries[idx];
          const count = countQuery?.data?.pagination.total;
          return (
            <button
              key={value}
              type="button"
              onClick={() => handleFilterChange(value)}
              className={cn(
                'relative -mb-px inline-flex items-center gap-3 pb-4 pt-2 text-[11px] font-medium uppercase tracking-[0.22em] transition-colors focus:outline-none focus-visible:text-foreground',
                'after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-accent after:opacity-0 after:transition-opacity after:content-[""]',
                active
                  ? 'text-foreground after:opacity-100'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{label}</span>
              {count !== undefined && count > 0 && (
                <span
                  className={cn(
                    'tabular-nums text-[10px] tracking-[0.2em] transition-colors',
                    active ? 'text-accent' : 'text-muted-foreground/60',
                  )}
                >
                  · {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* List */}
      <div>
        {isLoading && (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
          </div>
        )}

        {isError && (
          <div className="flex items-center justify-center py-16 text-sm text-destructive">
            Failed to load conversations.
          </div>
        )}

        {!isLoading && !isError && conversations.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <p
              className="font-display text-[20px] font-light italic leading-snug text-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
            >
              No conversations yet
            </p>
            <p
              className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
            >
              {activeFilter === 'ALL'
                ? 'Conversations will appear here once customers reach out.'
                : `No ${activeFilter.toLowerCase()} conversations at the moment.`}
            </p>
          </div>
        )}

        {!isLoading &&
          conversations.map((conversation) => (
            <ConversationListItem
              key={conversation.id}
              conversation={conversation}
              tz={salon?.timezone}
            />
          ))}

        {/* Pagination */}
        {!isLoading && conversations.length > 0 && (hasMore || offset > 0) && (
          <div className="flex items-center justify-center gap-8 py-10">
            {hasMore && (
              <EditorialSubmitButton type="button" onClick={handleLoadMore}>
                Load more
              </EditorialSubmitButton>
            )}
            {offset > 0 && (
              <EditorialCancelButton type="button" onClick={handleShowLess}>
                Show less
              </EditorialCancelButton>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
