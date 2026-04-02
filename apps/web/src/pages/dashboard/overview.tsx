import { useQuery } from '@tanstack/react-query';
import { MessageSquare, AlertTriangle, UserPlus, Users } from 'lucide-react';
import { conversationApi, leadApi, salonApi } from '@/lib/api-client';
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

  const isLoading = !salonId || loadingActive || loadingHandoff || loadingNewLeads || loadingAllLeads;

  return (
    <div className="p-6">
      <h1 className="mb-6 text-2xl font-semibold">Overview</h1>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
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
              title="Active Conversations"
              value={activeConversations?.pagination.total ?? 0}
              icon={MessageSquare}
              description="Currently handled by AI"
            />
            <StatCard
              title="Needs Attention"
              value={handoffConversations?.pagination.total ?? 0}
              icon={AlertTriangle}
              description="Awaiting human handoff"
              variant="warning"
            />
            <StatCard
              title="New Leads"
              value={newLeads?.pagination.total ?? 0}
              icon={UserPlus}
              description="Not yet engaged"
            />
            <StatCard
              title="Total Leads"
              value={allLeads?.pagination.total ?? 0}
              icon={Users}
              description="All time"
            />
          </>
        )}
      </div>
    </div>
  );
}
