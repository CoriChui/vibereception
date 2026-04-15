import { useState } from 'react';
import { Outlet, NavLink, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Menu, LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { salonApi } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { cn } from '@/lib/utils';

/*
 * Dashboard layout — quiet luxury aesthetic.
 * - Vertical sidebar with serif numbered nav (editorial typography)
 * - Salon name displayed as a refined header in Fraunces
 * - No icons in nav (more elegant)
 * - Fine hairline dividers, generous whitespace
 */

const NAV_ITEMS = [
  { label: 'Overview', to: '/dashboard', end: true },
  { label: 'Playground', to: '/dashboard/playground', end: false },
  { label: 'Conversations', to: '/dashboard/conversations', end: false },
  { label: 'Leads', to: '/dashboard/leads', end: false },
  { label: 'Bookings', to: '/dashboard/bookings', end: false },
  { label: 'Customers', to: '/dashboard/customers', end: false },
  { label: 'Staff', to: '/dashboard/staff', end: false },
  { label: 'Settings', to: '/dashboard/settings', end: false },
] as const;

function NavItems({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="flex flex-col">
      {NAV_ITEMS.map(({ label, to, end }, index) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              'group flex items-baseline justify-between border-b border-border py-5 transition-colors',
              isActive ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )
          }
        >
          {({ isActive }) => (
            <>
              <span className="flex items-baseline gap-4">
                <span className="font-display text-[10px] font-light tabular-nums tracking-widest">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <span className="text-[13px] font-medium tracking-wide">{label}</span>
              </span>
              <span
                className={cn(
                  'h-px w-6 bg-accent transition-all',
                  isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-50',
                )}
              />
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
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
    <div className="flex h-full flex-col px-8 py-10">
      {/* Brand mark */}
      <div className="mb-12">
        <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
          VibeReception
        </p>
      </div>

      {/* Salon name as editorial header */}
      <div className="mb-12">
        <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
          Salon
        </p>
        <h2 className="mt-3 truncate font-display text-2xl font-light leading-tight tracking-tight text-foreground">
          {salon?.name ?? '—'}
        </h2>
      </div>

      {/* Navigation */}
      <NavItems onNavigate={onNavigate} />

      <div className="flex-1" />

      {/* Logout */}
      <button
        type="button"
        onClick={handleLogout}
        className="group flex items-center gap-3 pt-8 text-[11px] font-medium uppercase tracking-[0.15em] text-muted-foreground transition-colors hover:text-foreground"
      >
        <LogOut className="h-3 w-3" strokeWidth={1.5} />
        Sign out
      </button>
    </div>
  );
}

export default function DashboardLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="grain relative flex h-screen bg-background">
      {/* Desktop sidebar — wider, more breathing room */}
      <aside className="hidden w-[280px] shrink-0 border-r border-border lg:flex lg:flex-col">
        <SidebarContent />
      </aside>

      {/* Main column */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Mobile header */}
        <header className="flex h-14 items-center justify-between border-b border-border px-6 lg:hidden">
          <span className="text-[11px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
            VibeReception
          </span>
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Open menu">
                <Menu className="h-5 w-5" strokeWidth={1.5} />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-[280px] p-0">
              <SheetHeader className="sr-only">
                <SheetTitle>Navigation</SheetTitle>
              </SheetHeader>
              <SidebarContent onNavigate={() => setMobileOpen(false)} />
            </SheetContent>
          </Sheet>
        </header>

        {/* Page content — pages own their own padding via `p-10 space-y-10` */}
        <main className="flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
