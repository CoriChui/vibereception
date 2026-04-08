import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import LoginPage from '@/pages/login';
import SignupPage from '@/pages/signup';
import OnboardingPage from '@/pages/onboarding';
import DashboardLayout from '@/layouts/dashboard-layout';
import { useAuth } from '@/lib/auth-context';

const OverviewPage = lazy(() => import('@/pages/dashboard/overview'));
const ConversationsPage = lazy(() => import('@/pages/dashboard/conversations'));
const ConversationDetailPage = lazy(() => import('@/pages/dashboard/conversation-detail'));
const LeadsPage = lazy(() => import('@/pages/dashboard/leads'));
const CustomersPage = lazy(() => import('@/pages/dashboard/customers'));
const BookingsPage = lazy(() => import('@/pages/dashboard/bookings'));
const SettingsPage = lazy(() => import('@/pages/dashboard/settings'));

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) return null;
  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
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
  return (
    <FadeOnNavigate>
      <Routes>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route
          path="/onboarding"
          element={
            <RequireAuth>
              <OnboardingPage />
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard"
          element={
            <RequireAuth>
              <DashboardLayout />
            </RequireAuth>
          }
        >
          <Route
            index
            element={
              <Suspense>
                <OverviewPage />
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
              <Suspense>
                <LeadsPage />
              </Suspense>
            }
          />
          <Route
            path="customers"
            element={
              <Suspense>
                <CustomersPage />
              </Suspense>
            }
          />
          <Route
            path="bookings"
            element={
              <Suspense>
                <BookingsPage />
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
        </Route>
      </Routes>
    </FadeOnNavigate>
  );
}
