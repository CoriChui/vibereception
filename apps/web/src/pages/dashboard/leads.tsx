import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { leadApi, salonApi } from '@/lib/api-client';
import { LeadCard } from '@/components/dashboard/lead-card';
import type { LeadStatus } from '@receptionist/shared';

const PAGE_SIZE = 20;

type FilterStatus = 'ALL' | LeadStatus;

const FILTER_TABS: { value: FilterStatus; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'NEW', label: 'New' },
  { value: 'ENGAGED', label: 'Engaged' },
  { value: 'BOOKED', label: 'Booked' },
  { value: 'LOST', label: 'Lost' },
];

export default function LeadsPage() {
  const [activeFilter, setActiveFilter] = useState<FilterStatus>('ALL');
  const [offset, setOffset] = useState(0);

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const salonId = salon?.id ?? '';

  const { data, isLoading, isError } = useQuery({
    queryKey: ['leads', salonId, activeFilter, offset],
    queryFn: () =>
      leadApi.list(salonId, {
        status: activeFilter === 'ALL' ? undefined : activeFilter,
        limit: PAGE_SIZE,
        offset,
      }),
    enabled: !!salonId,
    refetchInterval: 30_000,
  });

  const leads = data?.data ?? [];
  const total = data?.pagination.total ?? 0;
  const hasMore = offset + PAGE_SIZE < total;

  function handleTabChange(value: string) {
    setActiveFilter(value as FilterStatus);
    setOffset(0);
  }

  function handleLoadMore() {
    setOffset((prev) => prev + PAGE_SIZE);
  }

  function handleShowLess() {
    setOffset(0);
  }

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="border-b px-6 py-4">
        <h1 className="text-xl font-semibold">Leads</h1>
        {total > 0 && (
          <p className="mt-0.5 text-sm text-muted-foreground">
            {total} lead{total !== 1 ? 's' : ''}
          </p>
        )}
      </div>

      {/* Filter tabs */}
      <div className="border-b px-4 py-2">
        <Tabs value={activeFilter} onValueChange={handleTabChange}>
          <TabsList className="h-8 w-auto bg-transparent p-0 gap-1">
            {FILTER_TABS.map(({ value, label }) => (
              <TabsTrigger
                key={value}
                value={value}
                className="h-8 rounded-md px-3 text-sm data-[state=active]:bg-accent data-[state=active]:text-accent-foreground"
              >
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto">
        {isLoading && (
          <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">
            Loading leads...
          </div>
        )}

        {isError && (
          <div className="flex items-center justify-center py-16 text-sm text-destructive">
            Failed to load leads.
          </div>
        )}

        {!isLoading && !isError && leads.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
            <p className="text-sm font-medium text-foreground">No leads yet</p>
            <p className="text-xs text-muted-foreground">
              {activeFilter === 'ALL'
                ? 'Leads will appear here once customers reach out.'
                : `No ${activeFilter.toLowerCase()} leads at the moment.`}
            </p>
          </div>
        )}

        {!isLoading &&
          leads.map((lead) => (
            <LeadCard key={lead.id} lead={lead} salonId={salonId} />
          ))}

        {/* Pagination */}
        {!isLoading && leads.length > 0 && (
          <div className="flex items-center justify-center gap-3 py-4">
            {hasMore && (
              <Button variant="outline" size="sm" onClick={handleLoadMore}>
                Load more
              </Button>
            )}
            {offset > 0 && (
              <Button variant="ghost" size="sm" onClick={handleShowLess}>
                Show less
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
