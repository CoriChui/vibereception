export interface JwtPayload {
  sub: string;
  email: string;
  iat?: number;
  exp?: number;
}

export interface AuthUserSubscription {
  id: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: string;
  cancelAt: string | null;
  status: string;
  trialStart: string | null;
  trialEnd: string | null;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  role: string;
  /** UI language preference (BCP-47 base code: en | ru | uz). */
  locale: string;
  activeSubscriptionCount: number;
  subscriptions: AuthUserSubscription[];
}
