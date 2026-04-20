import { useAuth } from '@/lib/auth-context';

export function useSubscription() {
  const { user } = useAuth();
  const subscription = user?.subscriptions?.[0] ?? null;
  const status = subscription?.status ?? null;
  const isActive = status === 'active';
  const isTrialing = status === 'trialing';
  const isPaid = isActive || isTrialing;

  return { subscription, status, isActive, isTrialing, isPaid };
}
