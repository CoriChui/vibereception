import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query';
import { Loader2, Search, X } from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import { conversationApi, salonApi } from '@/lib/api-client';
import { ConversationListItem } from '@/components/dashboard/conversation-list-item';
import { useDebounce } from '@/lib/hooks/use-debounce';
import { useInfiniteScroll } from '@/lib/hooks/use-infinite-scroll';
import { cn } from '@/lib/utils';
import type { ConversationStatus } from '@receptionist/shared';

const PAGE_SIZE = 20;

type FilterStatus = 'ALL' | ConversationStatus;

const FILTER_TABS: {
  value: FilterStatus;
  labelKey: 'conversations.tabs.all' | 'conversations.tabs.active' | 'conversations.tabs.closed';
  apiStatus?: ConversationStatus;
}[] = [
  { value: 'ALL', labelKey: 'conversations.tabs.all' },
  { value: 'ACTIVE', labelKey: 'conversations.tabs.active', apiStatus: 'ACTIVE' },
  { value: 'CLOSED', labelKey: 'conversations.tabs.closed', apiStatus: 'CLOSED' },
];

const STATUS_WORD_KEYS = {
  ACTIVE: 'conversations.statusWord.active',
  CLOSED: 'conversations.statusWord.closed',
} as const;

export default function ConversationsPage() {
  const { t } = useTranslation(['dashboard', 'common']);
  const [activeFilter, setActiveFilter] = useState<FilterStatus>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounce(searchInput.trim());

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const salonId = salon?.id ?? '';

  const { data, isLoading, isError, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useInfiniteQuery({
      queryKey: ['conversations', salonId, activeFilter, search],
      queryFn: ({ pageParam = 0 }) =>
        conversationApi.list(salonId, {
          status: activeFilter === 'ALL' ? undefined : activeFilter,
          search: search || undefined,
          limit: PAGE_SIZE,
          offset: pageParam as number,
        }),
      initialPageParam: 0,
      getNextPageParam: (lastPage) => {
        const nextOffset = lastPage.pagination.offset + lastPage.pagination.limit;
        return nextOffset < lastPage.pagination.total ? nextOffset : undefined;
      },
      enabled: !!salonId,
      refetchInterval: 30_000,
    });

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

  const conversations = data?.pages.flatMap((p) => p.data) ?? [];

  function handleFilterChange(value: FilterStatus) {
    setActiveFilter(value);
  }

  const allCount = countQueries[0]?.data?.pagination.total ?? 0;
  const description =
    allCount > 0
      ? t('conversations.countDescription', { count: allCount })
      : t('conversations.emptyDescription');

  const { scrollRef, sentinelRef } = useInfiniteScroll({
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  });

  const aiAutoReply = (salon as Record<string, unknown> | undefined)?.aiAutoReplyEnabled as
    | boolean
    | undefined;

  return (
    <div className="flex h-full flex-col max-w-4xl">
      <div className="shrink-0 p-4 sm:p-6 md:p-10 pb-0 space-y-4 sm:space-y-6">
        <PageHeader title={t('conversations.title')} description={description} />

        {aiAutoReply === false && (
          <div className="flex items-center gap-3 border border-border bg-accent/[0.04] px-4 py-3">
            <span className="h-[6px] w-[6px] shrink-0 rounded-full bg-muted-foreground/40" />
            <p className="flex-1 text-[12px] leading-relaxed text-muted-foreground">
              {t('conversations.autoReplyOff')}
            </p>
            <a
              href="/dashboard/settings"
              className="shrink-0 text-[10px] font-medium uppercase tracking-[0.2em] text-accent transition-colors hover:text-foreground"
            >
              {t('conversations.enable')}
            </a>
          </div>
        )}

        <div className="relative">
          <Search
            className="absolute left-0 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/50"
            strokeWidth={1.5}
          />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t('conversations.searchPlaceholder')}
            className="w-full bg-transparent py-2.5 pl-6 pr-8 text-[14px] text-foreground placeholder:text-muted-foreground/40 border-b border-border focus:border-accent focus:outline-none transition-colors"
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

        <div className="flex items-center gap-4 sm:gap-6 md:gap-10 border-b border-border overflow-x-auto overflow-y-hidden">
          {FILTER_TABS.map(({ value, labelKey }, idx) => {
            const active = activeFilter === value;
            const countQuery = countQueries[idx];
            const count = countQuery?.data?.pagination.total;
            return (
              <button
                key={value}
                type="button"
                onClick={() => handleFilterChange(value)}
                className={cn(
                  'relative -mb-px inline-flex items-center gap-3 pb-4 pt-2 text-[10px] sm:text-[11px] font-medium uppercase tracking-[0.22em] transition-colors whitespace-nowrap focus:outline-none focus-visible:text-foreground',
                  'after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-accent after:opacity-0 after:transition-opacity after:content-[""]',
                  active
                    ? 'text-foreground after:opacity-100'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span>{t(labelKey)}</span>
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
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 sm:px-6 md:px-10">
        {isLoading && (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
          </div>
        )}

        {isError && (
          <div className="flex items-center justify-center py-16 text-sm text-destructive">
            {t('conversations.loadError')}
          </div>
        )}

        {!isLoading && !isError && conversations.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <p
              className="font-display text-[20px] font-light italic leading-snug text-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
            >
              {t('conversations.emptyTitle')}
            </p>
            <p
              className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
            >
              {activeFilter === 'ALL'
                ? t('conversations.emptyAll')
                : t('conversations.emptyFiltered', { status: t(STATUS_WORD_KEYS[activeFilter]) })}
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
