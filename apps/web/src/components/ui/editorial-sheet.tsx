/*
 * Editorial sheet — the house modal pattern.
 *
 * A right-side drawer (not a centered dialog) styled to match the "quiet
 * luxury / editorial" aesthetic of the login page: serif display title,
 * hairline dividers, underline-only inputs, champagne accents, generous
 * spatial rhythm.
 *
 * Use this for every form in the dashboard (services, hours, staff, etc.)
 * so the pattern stays consistent. Subcomponents like EditorialField,
 * EditorialInput, EditorialTextarea, and EditorialSegmented enforce the
 * same typographic rules inside.
 */

import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as SelectPrimitive from '@radix-ui/react-select';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, Loader2, X } from 'lucide-react';
import { cn } from '@/lib/utils';

// ─── Roman numeral helper (for editorial marginalia) ───────────────────────

const ROMAN_MAP: ReadonlyArray<readonly [number, string]> = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

function toRoman(num: number): string {
  if (!Number.isFinite(num) || num <= 0 || num >= 4000) return '';
  let result = '';
  let n = Math.floor(num);
  for (const [value, symbol] of ROMAN_MAP) {
    while (n >= value) {
      result += symbol;
      n -= value;
    }
  }
  return result;
}

// ─── Root primitives ────────────────────────────────────────────────────────

const EditorialSheet = DialogPrimitive.Root;
const EditorialSheetTrigger = DialogPrimitive.Trigger;
const EditorialSheetClose = DialogPrimitive.Close;

// ─── Content (portal + overlay + sheet container) ──────────────────────────

interface EditorialSheetContentProps extends React.ComponentPropsWithoutRef<
  typeof DialogPrimitive.Content
> {
  /** Small uppercase marker above the title (e.g. "№ 001", "STEP I", "SERVICE") */
  kicker?: string;
  /** Main title, rendered in Fraunces display serif */
  title: string;
  /** Optional subtitle below the hairline, in italic serif */
  subtitle?: string;
}

const EditorialSheetContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  EditorialSheetContentProps
>(({ className, children, kicker, title, subtitle, ...props }, ref) => (
  <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay className="editorial-backdrop fixed inset-0 z-50 bg-background/75 backdrop-blur-[2px]" />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        'editorial-sheet vignette grain fixed inset-y-0 right-0 z-50 flex h-full w-full max-w-[540px] flex-col border-l border-border bg-background focus:outline-none',
        className,
      )}
      {...props}
    >
      {/* Mobile: title + close on one row */}
      <div className="relative z-10 flex items-start justify-between gap-4 px-5 pt-5 pb-3 sm:hidden">
        <div className="min-w-0 flex-1">
          <DialogPrimitive.Title
            className="font-display text-[24px] font-light leading-[0.95] tracking-[-0.02em] text-foreground"
            style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
          >
            {title}
          </DialogPrimitive.Title>
          <div className="mt-3 h-px w-12 bg-accent" />
          {subtitle && (
            <DialogPrimitive.Description className="mt-3 font-display text-[13px] font-light italic leading-snug text-muted-foreground">
              {subtitle}
            </DialogPrimitive.Description>
          )}
        </div>
        <DialogPrimitive.Close
          className="shrink-0 mt-1 text-muted-foreground transition-colors hover:text-foreground focus:outline-none"
          aria-label="Close"
        >
          <X className="h-4 w-4" strokeWidth={1.25} />
        </DialogPrimitive.Close>
      </div>

      {/* Desktop: kicker bar + separate title block */}
      <div className="relative z-10 hidden items-center justify-between px-8 pt-8 sm:flex md:px-12 md:pt-10">
        {kicker ? (
          <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            {kicker}
          </span>
        ) : (
          <span />
        )}
        <DialogPrimitive.Close
          className="text-muted-foreground transition-colors hover:text-foreground focus:outline-none"
          aria-label="Close"
        >
          <X className="h-4 w-4" strokeWidth={1.25} />
        </DialogPrimitive.Close>
      </div>
      <div className="relative z-10 hidden px-8 pb-6 pt-6 sm:block md:px-12 md:pb-8 md:pt-8">
        <DialogPrimitive.Title
          className="font-display text-[36px] font-light leading-[0.95] tracking-[-0.02em] text-foreground md:text-[44px]"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          {title}
        </DialogPrimitive.Title>
        <div className="mt-6 h-px w-12 bg-accent" />
        {subtitle && (
          <DialogPrimitive.Description className="mt-5 font-display text-[15px] font-light italic leading-snug text-muted-foreground">
            {subtitle}
          </DialogPrimitive.Description>
        )}
      </div>

      {/* Body — children are expected to be a <form> that spans the rest */}
      <div className="relative z-10 flex flex-1 flex-col overflow-hidden [&>form]:flex [&>form]:flex-1 [&>form]:flex-col [&>form]:min-h-0 [&>form]:overflow-hidden">
        {children}
      </div>
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
));
EditorialSheetContent.displayName = 'EditorialSheetContent';

// ─── Body scroll area — put fields inside this ─────────────────────────────

const EditorialSheetBody = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'flex-1 space-y-4 overflow-y-auto px-5 pb-6 sm:space-y-6 sm:px-8 sm:pb-10 md:space-y-8 md:px-12',
        className,
      )}
      {...props}
    />
  ),
);
EditorialSheetBody.displayName = 'EditorialSheetBody';

// ─── Footer — hairline border-top, actions row ─────────────────────────────

const EditorialSheetFooter = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'mt-auto flex items-center gap-4 border-t border-border bg-background/80 px-5 py-4 backdrop-blur-[2px] sm:gap-6 sm:px-8 sm:py-6 md:gap-8 md:px-12',
        className,
      )}
      {...props}
    />
  ),
);
EditorialSheetFooter.displayName = 'EditorialSheetFooter';

// ─── Field wrapper — handles label + optional marker + error ───────────────

interface EditorialFieldProps {
  label: string;
  /** Shows "(optional)" next to the label */
  optional?: boolean;
  /** Field-level error message, rendered below the input */
  error?: string;
  /** Optional helper text below the input */
  hint?: string;
  /** For label htmlFor association */
  htmlFor?: string;
  children: React.ReactNode;
  className?: string;
}

const EditorialField = ({
  label,
  optional,
  error,
  hint,
  htmlFor,
  children,
  className,
}: EditorialFieldProps) => {
  const { t } = useTranslation('common');
  return (
    <div className={cn('editorial-field', className)}>
      <label
        htmlFor={htmlFor}
        className="block text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground"
      >
        {label}
        {optional && (
          <span className="ml-2 tracking-normal text-muted-foreground/60">{t('optional')}</span>
        )}
      </label>
      <div className="mt-4">{children}</div>
      {error && (
        <p className="mt-3 text-[10px] uppercase tracking-[0.2em] text-destructive">{error}</p>
      )}
      {hint && !error && <p className="mt-3 text-[11px] italic text-muted-foreground/70">{hint}</p>}
    </div>
  );
};

// ─── Underline input ───────────────────────────────────────────────────────

interface EditorialInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  /** Ghost prefix inside the input (e.g. "$" for money) */
  leftAdornment?: React.ReactNode;
  /** Ghost suffix inside the input (e.g. "USD") */
  rightAdornment?: React.ReactNode;
}

const EditorialInput = React.forwardRef<HTMLInputElement, EditorialInputProps>(
  ({ className, leftAdornment, rightAdornment, ...props }, ref) => (
    <div className="group flex min-h-[44px] items-center border-b border-border transition-colors focus-within:border-accent">
      {leftAdornment && (
        <span className="pointer-events-none pr-2 text-[18px] font-light text-muted-foreground">
          {leftAdornment}
        </span>
      )}
      <input
        ref={ref}
        className={cn(
          'w-full bg-transparent py-3 text-[16px] font-normal text-foreground placeholder:text-muted-foreground/40 focus:outline-none disabled:opacity-60',
          className,
        )}
        {...props}
      />
      {rightAdornment && (
        <span className="pointer-events-none pl-2 text-[12px] uppercase tracking-[0.2em] text-muted-foreground">
          {rightAdornment}
        </span>
      )}
    </div>
  ),
);
EditorialInput.displayName = 'EditorialInput';

// ─── Underline textarea ────────────────────────────────────────────────────

const EditorialTextarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'min-h-[44px] w-full resize-none border-b border-border bg-transparent py-3 text-[16px] font-normal text-foreground placeholder:text-muted-foreground/40 transition-colors focus:border-accent focus:outline-none disabled:opacity-60',
      className,
    )}
    {...props}
  />
));
EditorialTextarea.displayName = 'EditorialTextarea';

// ─── Segmented control — a row of options with champagne underline on active ─

interface EditorialSegmentedProps<T extends string | number> {
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  /** How to render each option label (defaults to String(v)) */
  format?: (value: T) => string;
  className?: string;
}

function EditorialSegmented<T extends string | number>({
  options,
  value,
  onChange,
  format = (v) => String(v),
  className,
}: EditorialSegmentedProps<T>) {
  return (
    <div className={cn('flex flex-wrap items-center gap-x-7 gap-y-3 pt-1', className)}>
      {options.map((opt) => {
        const active = opt === value;
        return (
          <button
            key={String(opt)}
            type="button"
            onClick={() => onChange(opt)}
            className={cn(
              'relative pb-2 text-[12px] uppercase tracking-[0.2em] transition-colors',
              active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {format(opt)}
            {active && <span className="absolute inset-x-0 -bottom-px h-px bg-accent" />}
          </button>
        );
      })}
    </div>
  );
}

// ─── Duration picker — editorial hero numeric input with quick presets ────
//
// The current value is the hero: a big Fraunces numeral that you can click
// and type into directly. Below, a row of quiet preset chips as quick picks.
// A tiny Roman numeral marginalia sits in the upper right of the number,
// echoing the "© MMXXVI" detail from the login page footer — a nod to the
// kind of typographic footnote you'd find in a fine book.

interface EditorialDurationPickerProps {
  value: number;
  onChange: (value: number) => void;
  presets?: readonly number[];
  min?: number;
  max?: number;
  /** Keyboard step (arrow keys). Shift+arrow moves by 3x this. */
  step?: number;
  /** Unit label shown beside the number (default "minutes") */
  unit?: string;
  /** Show Roman numeral marginalia in the upper right (default true) */
  showRoman?: boolean;
  /** Label for the presets row (default "Quick") */
  presetsLabel?: string;
  id?: string;
  disabled?: boolean;
}

const EditorialDurationPicker = React.forwardRef<HTMLInputElement, EditorialDurationPickerProps>(
  (
    {
      value,
      onChange,
      presets = [15, 30, 45, 60, 90, 120],
      min = 5,
      max = 480,
      step = 5,
      unit = 'minutes',
      showRoman = true,
      presetsLabel = 'Quick',
      id,
      disabled = false,
    },
    ref,
  ) => {
    const clamp = (n: number) => Math.max(min, Math.min(max, n));
    // Local text state so users can freely type/delete without the parent
    // reverting the input mid-edit. On blur we reconcile to the parent value.
    const [text, setText] = React.useState<string>(() => String(value));

    React.useEffect(() => {
      setText(String(value));
    }, [value]);

    const roman = showRoman ? toRoman(value) : '';

    return (
      <div className="space-y-8">
        {/* Hero: editable number + Roman marginalia + unit */}
        <div className="flex items-baseline gap-5">
          <div className="relative">
            <input
              ref={ref}
              id={id}
              type="text"
              inputMode="numeric"
              aria-label={unit}
              disabled={disabled}
              value={text}
              onChange={(e) => {
                const raw = e.target.value.replace(/[^0-9]/g, '');
                setText(raw);
                if (raw !== '') {
                  const n = parseInt(raw, 10);
                  if (!Number.isNaN(n)) onChange(clamp(n));
                }
              }}
              onBlur={() => {
                const n = parseInt(text, 10);
                if (Number.isNaN(n)) {
                  setText(String(value));
                } else {
                  const clamped = clamp(n);
                  setText(String(clamped));
                  if (clamped !== value) onChange(clamped);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  onChange(clamp(value + (e.shiftKey ? step * 3 : step)));
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  onChange(clamp(value - (e.shiftKey ? step * 3 : step)));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              className={cn(
                'w-[140px] border-b border-border bg-transparent pb-3 font-display text-[54px] font-light leading-none tracking-[-0.03em] text-foreground transition-colors focus:border-accent focus:outline-none',
              )}
              style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 280" }}
            />
            {roman && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-1 top-1 font-display text-[11px] italic text-muted-foreground/50"
                style={{ fontVariationSettings: "'opsz' 9, 'SOFT' 100, 'wght' 300" }}
              >
                {roman}
              </span>
            )}
          </div>
          <span
            className="pb-4 font-display text-[15px] font-light italic text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            {unit}
          </span>
        </div>

        {/* Preset quick picks */}
        <div className="flex flex-wrap items-center gap-x-7 gap-y-3">
          {presetsLabel && (
            <span className="text-[9px] font-medium uppercase tracking-[0.28em] text-muted-foreground/60">
              {presetsLabel}
            </span>
          )}
          {presets.map((preset) => {
            const active = preset === value;
            return (
              <button
                key={preset}
                type="button"
                disabled={disabled}
                onClick={() => onChange(preset)}
                className={cn(
                  'relative pb-2 text-[11px] uppercase tracking-[0.2em] transition-colors',
                  active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {preset}
                {active && <span className="absolute inset-x-0 -bottom-px h-px bg-accent" />}
              </button>
            );
          })}
        </div>
      </div>
    );
  },
);
EditorialDurationPicker.displayName = 'EditorialDurationPicker';

// ─── Primary submit button — cream on dark with champagne underline ────────

interface EditorialSubmitButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  loading?: boolean;
  loadingText?: string;
}

const EditorialSubmitButton = React.forwardRef<HTMLButtonElement, EditorialSubmitButtonProps>(
  (
    { className, children, loading, loadingText = 'Saving', disabled, type = 'submit', ...props },
    ref,
  ) => (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn(
        'cta-button group relative inline-flex h-12 items-center justify-center gap-2 rounded-sm bg-primary px-9 text-[11px] font-medium uppercase tracking-[0.22em] text-primary-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-60',
        className,
      )}
      {...props}
    >
      {loading ? (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
          <span>{loadingText}</span>
        </>
      ) : (
        children
      )}
      <span className="cta-line absolute inset-x-0 -bottom-2 mx-auto h-px w-3/4 bg-accent" />
    </button>
  ),
);
EditorialSubmitButton.displayName = 'EditorialSubmitButton';

// ─── Cancel button — text-only link, no chrome ─────────────────────────────

const EditorialCancelButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ className, children, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    className={cn(
      'text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50',
      className,
    )}
    {...props}
  >
    {children}
  </button>
));
EditorialCancelButton.displayName = 'EditorialCancelButton';

// ─── Editorial toggle — hairline square + champagne nucleus ───────────────
//
// Two-state toggle shown as a 14×14 square outline. When checked, a small
// 6×6 accent nucleus fills the center. Uppercase tracked label.

interface EditorialToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}

function EditorialToggle({ checked, onChange, label, disabled, className }: EditorialToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-pressed={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'group inline-flex items-center gap-2.5 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'relative flex h-[14px] w-[14px] items-center justify-center border transition-colors',
          checked ? 'border-accent' : 'border-border group-hover:border-muted-foreground/60',
        )}
      >
        <span
          className={cn(
            'h-[6px] w-[6px] bg-accent transition-opacity',
            checked ? 'opacity-100' : 'opacity-0',
          )}
        />
      </span>
      <span
        className={cn(
          'text-[11px] font-medium uppercase tracking-[0.22em] transition-colors',
          checked ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground',
        )}
      >
        {label}
      </span>
    </button>
  );
}

// ─── Editorial checkbox — sibling primitive to EditorialToggle ─────────────
//
// Click target is the whole row; shows a 14×14 hairline square with an
// accent nucleus when checked. Meant for multi-select lists (assign
// services, pick items to import, etc.).

interface EditorialCheckboxProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: React.ReactNode;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}

const EditorialCheckbox = React.forwardRef<HTMLButtonElement, EditorialCheckboxProps>(
  ({ checked, onChange, label, disabled, className, 'aria-label': ariaLabel, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'group inline-flex items-center gap-3 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        className={cn(
          'relative flex h-[14px] w-[14px] shrink-0 items-center justify-center border transition-colors',
          checked ? 'border-accent' : 'border-border group-hover:border-muted-foreground/60',
        )}
      >
        <span
          className={cn(
            'h-[6px] w-[6px] bg-accent transition-opacity',
            checked ? 'opacity-100' : 'opacity-0',
          )}
        />
      </span>
      {label && <span className="text-[13px] tracking-[0.005em] text-foreground">{label}</span>}
    </button>
  ),
);
EditorialCheckbox.displayName = 'EditorialCheckbox';

// ─── Editorial radio list — stacked row tiles with accent left-edge bar ───
//
// Full-row click target. Selected row gets a 2px accent bar on the left
// edge, Fraunces italic title, and a soft accent wash. Non-selected rows
// show muted sans title with the blurb beneath.

interface EditorialRadioListOption<T extends string> {
  value: T;
  title: string;
  blurb?: string;
}

interface EditorialRadioListProps<T extends string> {
  name: string;
  value: T;
  options: ReadonlyArray<EditorialRadioListOption<T>>;
  onChange: (next: T) => void;
  disabled?: boolean;
  className?: string;
}

function EditorialRadioList<T extends string>({
  name,
  value,
  options,
  onChange,
  disabled,
  className,
}: EditorialRadioListProps<T>) {
  return (
    <div role="radiogroup" aria-label={name} className={cn('border border-border', className)}>
      {options.map((opt, idx) => {
        const selected = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            className={cn(
              'relative block w-full cursor-pointer py-5 pl-7 pr-6 text-left transition-colors focus:outline-none disabled:cursor-not-allowed disabled:opacity-50',
              idx > 0 && 'border-t border-border',
              selected ? 'bg-accent/[0.05]' : 'hover:bg-accent/[0.02]',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'absolute left-0 top-0 h-full w-[2px] transition-all',
                selected ? 'bg-accent' : 'bg-transparent',
              )}
            />
            <span className="flex flex-col gap-1.5">
              {selected ? (
                <span
                  className="font-display text-[18px] font-light italic leading-tight text-foreground"
                  style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 340" }}
                >
                  {opt.title}
                </span>
              ) : (
                <span className="text-[13px] font-medium tracking-[0.005em] text-muted-foreground/90">
                  {opt.title}
                </span>
              )}
              {opt.blurb && (
                <span className="text-[12px] leading-relaxed text-muted-foreground/70">
                  {opt.blurb}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ─── Editorial radio tiles — compact grid of selectable tiles ─────────────
//
// Use for picking from a short row of short-label options (e.g. history
// windows: "30 days / 90 days / 1 year / All time"). Renders as a
// hairline-gapped grid with an accent wash on the selected tile.

interface EditorialRadioTilesOption<T extends string> {
  value: T;
  label: string;
}

interface EditorialRadioTilesProps<T extends string> {
  name: string;
  value: T;
  options: ReadonlyArray<EditorialRadioTilesOption<T>>;
  onChange: (next: T) => void;
  disabled?: boolean;
  className?: string;
  /** Tailwind classes controlling the grid layout (default 2/4-column). */
  gridClassName?: string;
}

function EditorialRadioTiles<T extends string>({
  name,
  value,
  options,
  onChange,
  disabled,
  className,
  gridClassName = 'grid grid-cols-2 gap-px bg-border md:grid-cols-4',
}: EditorialRadioTilesProps<T>) {
  return (
    <div role="radiogroup" aria-label={name} className={cn(gridClassName, className)}>
      {options.map((opt) => {
        const selected = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            className={cn(
              'cursor-pointer p-4 text-center transition-colors focus:outline-none disabled:cursor-not-allowed disabled:opacity-50',
              selected
                ? 'bg-accent/[0.08] text-foreground'
                : 'bg-background text-muted-foreground hover:bg-accent/[0.04]',
            )}
          >
            <span className="text-[13px] font-medium">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// ─── Editorial select — Radix Select restyled to the editorial language ────
//
// Replaces native <select> in forms. Trigger looks like an EditorialInput
// (hairline underline, body-sized text). Dropdown panel renders as a
// hairline-bordered popover with accent left-edge on the selected item.

interface EditorialSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  disabled?: boolean;
}

interface EditorialSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<EditorialSelectOption>;
  placeholder?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  /** Accessible name when there is no visible label. */
  'aria-label'?: string;
  /** Id of an external element labelling the control. */
  'aria-labelledby'?: string;
}

// Radix's <Select.Item /> forbids empty-string values (it reserves '' for
// "clear the selection"). Some callers legitimately want an option whose
// semantic value is '' (e.g. "Unassigned" staff). We transparently swap in a
// sentinel token on the way into Radix, and swap it back on the way out — so
// the public API of EditorialSelect keeps accepting ''.
const EDITORIAL_SELECT_EMPTY_SENTINEL = '__editorial_select_empty__';
const toRadixValue = (v: string) => (v === '' ? EDITORIAL_SELECT_EMPTY_SENTINEL : v);
const fromRadixValue = (v: string) => (v === EDITORIAL_SELECT_EMPTY_SENTINEL ? '' : v);

function EditorialSelect({
  value,
  onChange,
  options,
  placeholder,
  id,
  disabled,
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: EditorialSelectProps) {
  return (
    <SelectPrimitive.Root
      value={toRadixValue(value)}
      onValueChange={(next) => onChange(fromRadixValue(next))}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        id={id}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={cn(
          'group flex min-h-[44px] w-full items-center justify-between gap-3 border-b border-border bg-transparent py-3 text-left text-[16px] font-normal text-foreground transition-colors focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 data-[state=open]:border-accent data-[placeholder]:text-muted-foreground/40',
          className,
        )}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <ChevronDown
            className="h-4 w-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
            strokeWidth={1.25}
          />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={6}
          className="relative z-50 max-h-[--radix-select-content-available-height] min-w-[var(--radix-select-trigger-width)] overflow-hidden border border-border bg-background shadow-[0_10px_40px_-12px_rgba(0,0,0,0.45)] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0"
        >
          <SelectPrimitive.Viewport className="max-h-[320px] overflow-y-auto py-1">
            {options.map((opt) => (
              <SelectPrimitive.Item
                key={opt.value}
                value={toRadixValue(opt.value)}
                disabled={opt.disabled}
                className="group/item relative flex w-full cursor-pointer select-none items-center gap-3 py-3 pl-6 pr-8 text-[13px] tracking-[0.005em] text-muted-foreground outline-none transition-colors data-[highlighted]:bg-accent/[0.06] data-[state=checked]:bg-accent/[0.05] data-[state=checked]:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
              >
                <span
                  aria-hidden
                  className="absolute left-0 top-0 h-full w-[2px] bg-transparent transition-colors group-data-[state=checked]/item:bg-accent"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <SelectPrimitive.ItemText>{opt.label}</SelectPrimitive.ItemText>
                  {opt.sublabel && (
                    <span className="mt-0.5 text-[11px] italic text-muted-foreground/70">
                      {opt.sublabel}
                    </span>
                  )}
                </span>
                <SelectPrimitive.ItemIndicator>
                  <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

// ─── Form-level error banner — rendered inside the footer, pushes actions right ─

const EditorialFormError = ({ children }: { children: React.ReactNode }) => (
  <p className="text-[10px] uppercase tracking-[0.2em] text-destructive">{children}</p>
);

// ─── Spacer — convenient for right-aligning actions when there's no error ──

const EditorialSheetSpacer = () => <div className="flex-1" />;

export {
  EditorialSheet,
  EditorialSheetTrigger,
  EditorialSheetClose,
  EditorialSheetContent,
  EditorialSheetBody,
  EditorialSheetFooter,
  EditorialSheetSpacer,
  EditorialField,
  EditorialInput,
  EditorialTextarea,
  EditorialSegmented,
  EditorialDurationPicker,
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialFormError,
  EditorialToggle,
  EditorialCheckbox,
  EditorialRadioList,
  EditorialRadioTiles,
  EditorialSelect,
};
