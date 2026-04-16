import { useQuery } from '@tanstack/react-query';
import { conversationApi, leadApi, salonApi } from '@/lib/api-client';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard, StatCardSkeleton } from '@/components/dashboard/stat-card';

const REFETCH_INTERVAL = 30_000;

export default function OverviewPage() {
  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const salonId = salon?.id;

  const { data: activeConversations, isLoading: loadingActive } = useQuery({
    queryKey: ['conversations', salonId, 'active'],
    queryFn: () => conversationApi.list(salonId!, { status: 'ACTIVE', limit: 1 }),
    enabled: !!salonId,
    refetchInterval: REFETCH_INTERVAL,
  });

  const { data: handoffConversations, isLoading: loadingHandoff } = useQuery({
    queryKey: ['conversations', salonId, 'handoff'],
    queryFn: () => conversationApi.list(salonId!, { status: 'HANDOFF', limit: 1 }),
    enabled: !!salonId,
    refetchInterval: REFETCH_INTERVAL,
  });

  const { data: newLeads, isLoading: loadingNewLeads } = useQuery({
    queryKey: ['leads', salonId, 'new'],
    queryFn: () => leadApi.list(salonId!, { status: 'NEW', limit: 1 }),
    enabled: !!salonId,
    refetchInterval: REFETCH_INTERVAL,
  });

  const { data: allLeads, isLoading: loadingAllLeads } = useQuery({
    queryKey: ['leads', salonId, 'all'],
    queryFn: () => leadApi.list(salonId!, { limit: 1 }),
    enabled: !!salonId,
    refetchInterval: REFETCH_INTERVAL,
  });

  const isLoading =
    !salonId || loadingActive || loadingHandoff || loadingNewLeads || loadingAllLeads;

  return (
    <div className="p-4 sm:p-6 md:p-10 space-y-6 sm:space-y-8 md:space-y-10 max-w-4xl">
      <PageHeader
        title="Overview"
        description="A quiet pulse of everything VibeReception is handling for you right now."
      />

      <div className="grid gap-px border border-border bg-border sm:grid-cols-2">
        {isLoading ? (
          <>
            <StatCardSkeleton />
            <StatCardSkeleton />
            <StatCardSkeleton />
            <StatCardSkeleton />
          </>
        ) : (
          <>
            <StatCard
              label="Active conversations"
              value={activeConversations?.pagination.total ?? 0}
              description="Currently handled by AI"
            />
            <StatCard
              label="Needs attention"
              value={handoffConversations?.pagination.total ?? 0}
              description="Awaiting human handoff"
              variant="warning"
            />
            <StatCard
              label="New leads"
              value={newLeads?.pagination.total ?? 0}
              description="Not yet engaged"
            />
            <StatCard
              label="Total leads"
              value={allLeads?.pagination.total ?? 0}
              description="All time"
            />
          </>
        )}
      </div>
    </div>
  );
}
