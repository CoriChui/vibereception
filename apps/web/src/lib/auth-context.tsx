import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { GoogleOAuthProvider } from '@react-oauth/google';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AuthUser } from '@receptionist/shared';
import { authApi } from '@/lib/api-client';
import { identifyUser, clearUserData } from '@/lib/tracking';
import i18n, { isAppLocale, hadStoredLocaleAtBoot } from '@/lib/i18n';

/**
 * Reconcile the UI language between the visitor's on-device choice and the value
 * stored on their account. The on-device choice (URL `?lang=` → localStorage)
 * wins for the active UI so a visitor arriving from the landing keeps their
 * language through login and across the whole app; the account value is only a
 * seed for a genuinely fresh device.
 *
 * - `authoritative: 'client'` (fresh login/register): the active locale wins and
 *   is pushed to the account so it persists across devices.
 * - `authoritative: 'server'` (passive session restore): keep the active locale
 *   if this device already had a stored choice; only adopt the account's locale
 *   on a truly fresh device (no prior choice, no `?lang=`).
 */
function reconcileLocale(userLocale: string, authoritative: 'client' | 'server') {
  const urlLang = new URLSearchParams(window.location.search).get('lang');
  const active = i18n.resolvedLanguage ?? i18n.language;

  // Explicit ?lang= always wins; mirror it onto the account.
  if (urlLang && isAppLocale(urlLang)) {
    if (userLocale !== urlLang) void authApi.updateLocale(urlLang).catch(() => {});
    return;
  }

  if (authoritative === 'client') {
    // Login/register carrying the landing / localStorage choice: client wins,
    // push it so the account reflects it.
    if (isAppLocale(active) && active !== userLocale) {
      void authApi.updateLocale(active).catch(() => {});
    }
    return;
  }

  // Passive session restore: only adopt the account's locale on a fresh device
  // that has no on-device choice — otherwise the visitor's landing/localStorage
  // selection must survive login and reloads.
  if (!hadStoredLocaleAtBoot && isAppLocale(userLocale) && userLocale !== active) {
    void i18n.changeLanguage(userLocale);
  }
}

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  loginWithGoogle: (idToken: string) => Promise<{ isNewUser: boolean; metaEventId: string }>;
  loginWithEmail: (email: string, password: string) => Promise<{ metaEventId: string }>;
  register: (email: string, password: string, name?: string) => Promise<{ metaEventId: string }>;
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const queryClient = new QueryClient();

function AuthProviderInner({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    authApi
      .getMe()
      .then((me) => {
        setUser(me);
        identifyUser(me.email, me.id, me.name);
        reconcileLocale(me.locale, 'server');
      })
      .catch(() => {
        // no session cookie — user stays null
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, []);

  const loginWithGoogle = useCallback(async (idToken: string) => {
    const metaEventId = crypto.randomUUID();
    const response = await authApi.loginWithGoogle(idToken, metaEventId);
    setUser(response.user);
    identifyUser(response.user.email, response.user.id, response.user.name);
    reconcileLocale(response.user.locale, 'client');
    return { isNewUser: response.isNewUser, metaEventId };
  }, []);

  const loginWithEmail = useCallback(async (email: string, password: string) => {
    const metaEventId = crypto.randomUUID();
    const response = await authApi.login(email, password, metaEventId);
    setUser(response.user);
    identifyUser(response.user.email, response.user.id, response.user.name);
    reconcileLocale(response.user.locale, 'client');
    return { metaEventId };
  }, []);

  const register = useCallback(async (email: string, password: string, name?: string) => {
    const metaEventId = crypto.randomUUID();
    const response = await authApi.register(email, password, name, metaEventId);
    setUser(response.user);
    identifyUser(response.user.email, response.user.id, response.user.name);
    reconcileLocale(response.user.locale, 'client');
    return { metaEventId };
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const me = await authApi.getMe();
      setUser(me);
    } catch {
      // ignore — user state stays as-is
    }
  }, []);

  const logout = useCallback(async () => {
    setUser(null);
    clearUserData();
    queryClient.clear();
    await authApi.logout().catch(() => {});
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading,
      isAuthenticated: user !== null,
      isAdmin: user?.role === 'ADMIN',
      loginWithGoogle,
      loginWithEmail,
      register,
      refreshUser,
      logout,
    }),
    [user, isLoading, loginWithGoogle, loginWithEmail, register, refreshUser, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '';

  return (
    <QueryClientProvider client={queryClient}>
      <GoogleOAuthProvider clientId={googleClientId}>
        <AuthProviderInner>{children}</AuthProviderInner>
      </GoogleOAuthProvider>
    </QueryClientProvider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
