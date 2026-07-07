import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronLeft } from 'lucide-react';

const MobileTitleContext = createContext<{
  setTitle: (title: string | null) => void;
}>({ setTitle: () => {} });

export function useMobileTitle(title: string | null) {
  const { setTitle } = useContext(MobileTitleContext);
  useEffect(() => {
    setTitle(title);
    return () => setTitle(null);
  }, [title, setTitle]);
}
import { useQuery } from '@tanstack/react-query';
import { Menu, LogOut, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { salonApi } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { useSubscription } from '@/lib/hooks/use-subscription';
import { cn } from '@/lib/utils';

/*
 * Dashboard layout — quiet luxury aesthetic.
 * - Vertical sidebar with serif numbered nav (editorial typography)
 * - Salon name displayed as a refined header in Fraunces
 * - No icons in nav (more elegant)
 * - Fine hairline dividers, generous whitespace
 */

const NAV_ITEMS = [
  { labelKey: 'nav.overview', to: '/dashboard', end: true, gated: false, adminOnly: false },
  {
    labelKey: 'nav.playground',
    to: '/dashboard/playground',
    end: false,
    gated: false,
    adminOnly: false,
  },
  {
    labelKey: 'nav.conversations',
    to: '/dashboard/conversations',
    end: false,
    gated: false,
    adminOnly: false,
  },
  { labelKey: 'nav.leads', to: '/dashboard/leads', end: false, gated: true, adminOnly: false },
  {
    labelKey: 'nav.bookings',
    to: '/dashboard/bookings',
    end: false,
    gated: true,
    adminOnly: false,
  },
  {
    labelKey: 'nav.customers',
    to: '/dashboard/customers',
    end: false,
    gated: true,
    adminOnly: false,
  },
  { labelKey: 'nav.staff', to: '/dashboard/staff', end: false, gated: false, adminOnly: false },
  {
    labelKey: 'nav.settings',
    to: '/dashboard/settings',
    end: false,
    gated: false,
    adminOnly: false,
  },
  { labelKey: 'nav.admin', to: '/dashboard/admin', end: false, gated: false, adminOnly: true },
] as const;

function NavItems({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const { isPaid } = useSubscription();
  const { isAdmin } = useAuth();
  return (
    <nav className="flex flex-col">
      {NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin).map(
        ({ labelKey, to, end, gated }, index) => {
          const locked = gated && !isPaid;
          return (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  'group flex items-baseline justify-between border-b border-border py-5 min-h-[44px] transition-colors',
                  locked
                    ? 'text-muted-foreground/40'
                    : isActive
                      ? 'text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span className="flex items-baseline gap-4">
                    <span className="font-display text-[10px] font-light tabular-nums tracking-widest">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="text-[13px] font-medium tracking-wide">{t(labelKey)}</span>
                    {locked && <Lock className="h-2.5 w-2.5 opacity-40" strokeWidth={1.5} />}
                  </span>
                  <span
                    className={cn(
                      'h-px w-6 bg-accent transition-all',
                      locked
                        ? 'opacity-0'
                        : isActive
                          ? 'opacity-100'
                          : 'opacity-0 group-hover:opacity-50',
                    )}
                  />
                </>
              )}
            </NavLink>
          );
        },
      )}
    </nav>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation(['dashboard', 'common']);
  const { logout } = useAuth();
  const navigate = useNavigate();

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="flex h-full flex-col px-6 py-6 sm:px-8 sm:py-10">
      <div className="shrink-0 mb-8 sm:mb-12">
        <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
          VibeReception
        </p>
      </div>

      <div className="shrink-0 mb-8 sm:mb-12">
        <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
          {t('nav.salon')}
        </p>
        <h2 className="mt-3 truncate font-display text-2xl font-light leading-tight tracking-tight text-foreground">
          {salon?.name ?? '—'}
        </h2>
      </div>

      <div className="flex-1 overflow-y-auto min-h-0">
        <NavItems onNavigate={onNavigate} />
      </div>

      <button
        type="button"
        onClick={handleLogout}
        className="group shrink-0 flex items-center gap-3 pt-6 sm:pt-8 text-[11px] font-medium uppercase tracking-[0.15em] text-muted-foreground transition-colors hover:text-foreground"
      >
        <LogOut className="h-3 w-3" strokeWidth={1.5} />
        {t('nav.signOut')}
      </button>
    </div>
  );
}

function usePageInfo(): { title: string; backTo: string | null } {
  const { t } = useTranslation(['dashboard', 'common']);
  const { pathname } = useLocation();
  const match = NAV_ITEMS.find((item) =>
    item.end ? pathname === item.to : pathname.startsWith(item.to),
  );
  const title = match ? t(match.labelKey) : 'VibeReception';
  const isSubPage = match && !match.end && pathname !== match.to;
  return { title, backTo: isSubPage ? match.to : null };
}

export default function DashboardLayout() {
  const { t } = useTranslation(['dashboard', 'common']);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [customTitle, setCustomTitle] = useState<string | null>(null);
  const setTitle = useCallback((t: string | null) => setCustomTitle(t), []);
  const { title: pageTitle, backTo } = usePageInfo();
  const displayTitle = customTitle ?? pageTitle;
  const navigate = useNavigate();

  return (
    <div className="grain relative flex h-screen bg-background">
      {/* Desktop sidebar — wider, more breathing room */}
      <aside className="hidden w-[280px] shrink-0 border-r border-border lg:flex lg:flex-col">
        <SidebarContent />
      </aside>

      {/* Main column */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Mobile header */}
        <header className="flex h-14 items-center justify-between border-b border-border px-4 sm:px-6 lg:hidden">
          <div className="flex items-center gap-2">
            {backTo && (
              <button
                type="button"
                onClick={() => navigate(-1)}
                className="flex h-9 w-9 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                aria-label={t('common:actions.back')}
              >
                <ChevronLeft className="h-5 w-5" strokeWidth={1.5} />
              </button>
            )}
            <span
              className="min-w-0 truncate pr-1 font-display text-[18px] font-light italic tracking-tight text-foreground"
              style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
            >
              {displayTitle}
            </span>
          </div>
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={t('nav.openMenu')}>
                <Menu className="h-5 w-5" strokeWidth={1.5} />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-[260px] sm:w-[280px] p-0">
              <SheetHeader className="sr-only">
                <SheetTitle>{t('nav.navigation')}</SheetTitle>
              </SheetHeader>
              <SidebarContent onNavigate={() => setMobileOpen(false)} />
            </SheetContent>
          </Sheet>
        </header>

        {/* Page content — pages own their own padding via `p-10 space-y-10` */}
        <main className="flex-1 overflow-y-auto">
          <MobileTitleContext.Provider value={{ setTitle }}>
            <Outlet />
          </MobileTitleContext.Provider>
        </main>
      </div>
    </div>
  );
}
