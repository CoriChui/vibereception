import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useLocation } from 'react-router-dom';
import { ThemeProvider } from '@/components/theme-provider';
import { AuthProvider } from '@/lib/auth-context';
import { ErrorBoundary } from '@/components/error-boundary';
import { ToastProvider } from '@/components/ui/editorial-toast';
import { AppRoutes } from '@/routes';
// Initialize i18next (detects ?lang= / localStorage / navigator) before render.
import '@/lib/i18n';
import { captureFbclid } from '@/lib/meta-cookies';
import { captureUtmParams } from '@/lib/utm';
import { trackPageView, trackCheckoutReturn } from '@/lib/tracking';
import './app/globals.css';

// Capture ad click params from landing URL before SPA navigation loses them
captureFbclid();
captureUtmParams();

// Fire purchase/subscribe conversion events immediately on Stripe redirect,
// before auth guard can redirect to /login and discard query params
trackCheckoutReturn();

function RouteTracker() {
  const location = useLocation();
  useEffect(() => {
    trackPageView(location.pathname + location.search);
  }, [location]);
  return null;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <RouteTracker />
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          forcedTheme="dark"
          enableSystem={false}
        >
          <AuthProvider>
            <ToastProvider>
              <AppRoutes />
            </ToastProvider>
          </AuthProvider>
        </ThemeProvider>
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);
