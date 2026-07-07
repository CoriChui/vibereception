import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import LoginPage from '@/pages/login';
import SignupPage from '@/pages/signup';
import ForgotPasswordPage from '@/pages/forgot-password';
import ResetPasswordPage from '@/pages/reset-password';
import OnboardingPage from '@/pages/onboarding';
import AuthReturnPage from '@/pages/auth-return';
import PrivacyPage from '@/pages/privacy';
import TermsPage from '@/pages/terms';
import DataDeletionPage from '@/pages/data-deletion';
import DashboardLayout from '@/layouts/dashboard-layout';
import { UpgradeGate } from '@/components/dashboard/upgrade-gate';
import { useAuth } from '@/lib/auth-context';
import { onboardingApi } from '@/lib/api-client';

const HomePage = lazy(() => import('@/pages/dashboard/home'));
const PlaygroundPage = lazy(() => import('@/pages/dashboard/playground'));
const ConversationsPage = lazy(() => import('@/pages/dashboard/conversations'));
const ConversationDetailPage = lazy(() => import('@/pages/dashboard/conversation-detail'));
const LeadsPage = lazy(() => import('@/pages/dashboard/leads'));
const CustomersPage = lazy(() => import('@/pages/dashboard/customers'));
const CustomerDetailPage = lazy(() => import('@/pages/dashboard/customer-detail'));
const BookingsPage = lazy(() => import('@/pages/dashboard/bookings'));
const StaffPage = lazy(() => import('@/pages/dashboard/staff'));
const SettingsPage = lazy(() => import('@/pages/dashboard/settings'));
const AdminPage = lazy(() => import('@/pages/dashboard/admin'));

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) return null;
  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  return <>{children}</>;
}

/** Gate for admin-only routes. Non-admins are bounced to the dashboard home. */
function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { isAdmin, isLoading } = useAuth();
  if (isLoading) return null;
  if (!isAdmin) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

function CenteredLoader() {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
    </div>
  );
}

/**
 * Gate for post-onboarding routes (dashboard). If the user hasn't finished
 * the onboarding wizard yet (i.e. `onboardingCompletedAt` is still null on
 * their User row), bounce them to /onboarding. Uses the same TanStack
 * Query cache key as `useOnboarding`, so completion inside the wizard
 * unlocks the gate on the same render cycle without a round-trip.
 */
function RequireOnboardingComplete({ children }: { children: React.ReactNode }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['onboarding', 'state'],
    queryFn: () => onboardingApi.getState(),
    staleTime: 30_000,
  });

  if (isLoading) return <CenteredLoader />;
  // On query error, fail open rather than trapping the user. The gate is
  // a UX nicety, not a security boundary — AI booking creation is gated
  // on an active subscription server-side regardless.
  if (isError) return <>{children}</>;
  if (!data?.completedAt) {
    return <Navigate to="/onboarding" replace />;
  }
  return <>{children}</>;
}

/**
 * Inverse gate for /onboarding. Once the wizard is finished, the user
 * shouldn't be able to revisit it — they'd just end up clicking through
 * a read-only version of the same screens. Bounces to /dashboard instead.
 */
function RedirectIfOnboarded({ children }: { children: React.ReactNode }) {
  const { data, isLoading } = useQuery({
    queryKey: ['onboarding', 'state'],
    queryFn: () => onboardingApi.getState(),
    staleTime: 30_000,
  });

  if (isLoading) return <CenteredLoader />;
  if (data?.completedAt) {
    return <Navigate to="/dashboard" replace />;
  }
  return <>{children}</>;
}

function FadeOnNavigate({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const ref = useRef<HTMLDivElement>(null);
  const isFirst = useRef(true);

  useLayoutEffect(() => {
    if (isFirst.current) {
      isFirst.current = false;
      return;
    }
    if (location.pathname === '/login' || location.pathname === '/signup') return;

    ref.current?.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 200,
      easing: 'ease-out',
    });
  }, [location.pathname]);

  return <div ref={ref}>{children}</div>;
}

export function AppRoutes() {
  const { t } = useTranslation('dashboard');
  return (
    <FadeOnNavigate>
      <Routes>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="/data-deletion" element={<DataDeletionPage />} />
        <Route
          path="/onboarding"
          element={
            <RequireAuth>
              <RedirectIfOnboarded>
                <OnboardingPage />
              </RedirectIfOnboarded>
            </RequireAuth>
          }
        />
        <Route
          path="/auth-return"
          element={
            <RequireAuth>
              <AuthReturnPage />
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard"
          element={
            <RequireAuth>
              <RequireOnboardingComplete>
                <DashboardLayout />
              </RequireOnboardingComplete>
            </RequireAuth>
          }
        >
          <Route
            index
            element={
              <Suspense>
                <HomePage />
              </Suspense>
            }
          />
          <Route path="analytics" element={<Navigate to="/dashboard" replace />} />
          <Route
            path="playground"
            element={
              <Suspense>
                <PlaygroundPage />
              </Suspense>
            }
          />
          <Route
            path="conversations"
            element={
              <Suspense>
                <ConversationsPage />
              </Suspense>
            }
          />
          <Route
            path="conversations/:id"
            element={
              <Suspense>
                <ConversationDetailPage />
              </Suspense>
            }
          />
          <Route
            path="leads"
            element={
              <UpgradeGate feature={t('upgrade.features.leadTracking')}>
                <Suspense>
                  <LeadsPage />
                </Suspense>
              </UpgradeGate>
            }
          />
          <Route
            path="customers"
            element={
              <UpgradeGate feature={t('upgrade.features.customerManagement')}>
                <Suspense>
                  <CustomersPage />
                </Suspense>
              </UpgradeGate>
            }
          />
          <Route
            path="customers/:id"
            element={
              <UpgradeGate feature={t('upgrade.features.customerManagement')}>
                <Suspense>
                  <CustomerDetailPage />
                </Suspense>
              </UpgradeGate>
            }
          />
          <Route
            path="bookings"
            element={
              <UpgradeGate feature={t('upgrade.features.bookingManagement')}>
                <Suspense>
                  <BookingsPage />
                </Suspense>
              </UpgradeGate>
            }
          />
          <Route
            path="staff"
            element={
              <Suspense>
                <StaffPage />
              </Suspense>
            }
          />
          <Route
            path="settings"
            element={
              <Suspense>
                <SettingsPage />
              </Suspense>
            }
          />
          <Route
            path="admin"
            element={
              <RequireAdmin>
                <Suspense>
                  <AdminPage />
                </Suspense>
              </RequireAdmin>
            }
          />
        </Route>
      </Routes>
    </FadeOnNavigate>
  );
}
