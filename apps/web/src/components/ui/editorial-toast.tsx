import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

/*
 * Editorial toast — minimal, on-brand notification system.
 *
 * Dark card with champagne left border, serif text, soft slide-up entrance.
 * Auto-dismisses after 4s for informational toasts; sticky for actionable
 * ones (with a dismiss button). Stacks from bottom-right, max 3 visible.
 */

// ── Types ──────────────────────────────────────────────────────────

interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastOptions {
  message: string;
  /** Optional action link shown inline */
  action?: ToastAction;
  /** Auto-dismiss duration in ms. 0 = sticky. Default 4000. */
  duration?: number;
}

interface Toast extends ToastOptions {
  id: string;
  exiting: boolean;
}

// ── Context ────────────────────────────────────────────────────────

interface ToastContextValue {
  toast: (options: ToastOptions) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}

// ── Provider ───────────────────────────────────────────────────────

const MAX_VISIBLE = 3;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: string) => {
    // Start exit animation
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, exiting: true } : t)));
    // Remove after animation
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
      const timer = timersRef.current.get(id);
      if (timer) {
        clearTimeout(timer);
        timersRef.current.delete(id);
      }
    }, 200);
  }, []);

  const toast = useCallback(
    (options: ToastOptions) => {
      const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const duration = options.duration ?? (options.action ? 0 : 4000);

      setToasts((prev) => {
        const next = [...prev, { ...options, id, exiting: false }];
        // Evict oldest if over limit
        if (next.length > MAX_VISIBLE) {
          const evicted = next[0];
          dismiss(evicted.id);
        }
        return next;
      });

      if (duration > 0) {
        const timer = setTimeout(() => dismiss(id), duration);
        timersRef.current.set(id, timer);
      }
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      {createPortal(
        <div
          aria-live="polite"
          className="pointer-events-none fixed bottom-6 right-6 z-50 flex flex-col-reverse gap-3"
        >
          {toasts.map((t) => (
            <ToastCard key={t.id} toast={t} onDismiss={() => dismiss(t.id)} />
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

// ── Card ───────────────────────────────────────────────────────────

function ToastCard({ toast: t, onDismiss }: { toast: Toast; onDismiss: () => void }) {
  const isSticky = (t.duration ?? (t.action ? 0 : 4000)) === 0;

  return (
    <div
      className={cn(
        'pointer-events-auto flex max-w-[380px] items-start gap-3 border border-border/60 border-l-2 border-l-accent bg-background px-4 py-3 shadow-lg',
        t.exiting ? 'editorial-toast-exit' : 'editorial-toast-enter',
      )}
    >
      <div className="flex-1 min-w-0">
        <p className="text-[13px] leading-relaxed text-foreground">{t.message}</p>
        {t.action && (
          <button
            type="button"
            onClick={() => {
              t.action!.onClick();
              onDismiss();
            }}
            className="mt-1.5 text-[11px] font-medium uppercase tracking-[0.15em] text-accent underline underline-offset-2 decoration-accent/40 transition-colors hover:decoration-accent"
          >
            {t.action.label}
          </button>
        )}
      </div>
      {isSticky && (
        <button
          type="button"
          onClick={onDismiss}
          className="mt-0.5 shrink-0 text-muted-foreground/40 transition-colors hover:text-muted-foreground"
          aria-label="Dismiss"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.5} />
        </button>
      )}
    </div>
  );
}
