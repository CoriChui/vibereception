import { useTranslation } from 'react-i18next';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';

export interface DayHours {
  open: boolean;
  start: string;
  end: string;
}

export type BusinessHours = Record<string, DayHours>;

const DAYS = [
  { key: 'monday', labelKey: 'hoursEditor.days.monday' },
  { key: 'tuesday', labelKey: 'hoursEditor.days.tuesday' },
  { key: 'wednesday', labelKey: 'hoursEditor.days.wednesday' },
  { key: 'thursday', labelKey: 'hoursEditor.days.thursday' },
  { key: 'friday', labelKey: 'hoursEditor.days.friday' },
  { key: 'saturday', labelKey: 'hoursEditor.days.saturday' },
  { key: 'sunday', labelKey: 'hoursEditor.days.sunday' },
] as const;

type DayKey = (typeof DAYS)[number]['key'];

export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  monday: { open: true, start: '09:00', end: '17:00' },
  tuesday: { open: true, start: '09:00', end: '17:00' },
  wednesday: { open: true, start: '09:00', end: '17:00' },
  thursday: { open: true, start: '09:00', end: '17:00' },
  friday: { open: true, start: '09:00', end: '17:00' },
  saturday: { open: false, start: '09:00', end: '17:00' },
  sunday: { open: false, start: '09:00', end: '17:00' },
};

/** Generate time options at 15-minute intervals from 00:00 to 23:45 */
function generateTimeOptions(): string[] {
  const options: string[] = [];
  for (let hour = 0; hour < 24; hour++) {
    for (let minute = 0; minute < 60; minute += 15) {
      options.push(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
    }
  }
  return options;
}

const TIME_OPTIONS = generateTimeOptions();

interface BusinessHoursEditorProps {
  value: BusinessHours | null | undefined;
  onChange: (hours: BusinessHours) => void;
}

export function BusinessHoursEditor({ value, onChange }: BusinessHoursEditorProps) {
  const { t } = useTranslation(['onboarding', 'common']);
  // Default to standard business hours if no value is provided (e.g. salon was created
  // via Instagram OAuth which doesn't set businessHours).
  const hours = value ?? DEFAULT_BUSINESS_HOURS;

  function handleToggle(day: DayKey, open: boolean) {
    onChange({ ...hours, [day]: { ...hours[day], open } });
  }

  function handleStartChange(day: DayKey, start: string) {
    onChange({ ...hours, [day]: { ...hours[day], start } });
  }

  function handleEndChange(day: DayKey, end: string) {
    onChange({ ...hours, [day]: { ...hours[day], end } });
  }

  return (
    <div className="divide-y divide-border/60">
      {DAYS.map(({ key, labelKey }) => {
        const dayHours = hours[key] ?? DEFAULT_BUSINESS_HOURS[key];
        const isOpen = dayHours.open;
        const label = t(labelKey);
        return (
          <div key={key} className="flex items-center gap-3 py-4 sm:gap-6 sm:py-5">
            {/* Circle indicator + day name (click to toggle) */}
            <button
              type="button"
              onClick={() => handleToggle(key, !isOpen)}
              aria-pressed={isOpen}
              aria-label={t('hoursEditor.dayAria', {
                day: label,
                state: isOpen ? t('hoursEditor.open') : t('hoursEditor.closed'),
              })}
              className="group flex items-center gap-3 focus:outline-none sm:gap-5"
            >
              <span
                className={cn(
                  'h-[7px] w-[7px] rounded-full transition-all duration-300 ease-out',
                  isOpen
                    ? 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]'
                    : 'border border-muted-foreground/40 group-hover:border-muted-foreground',
                )}
              />
              <span
                className={cn(
                  'w-[72px] text-left text-[10px] font-medium uppercase tracking-[0.18em] transition-colors sm:w-[110px] sm:text-[11px] sm:tracking-[0.22em]',
                  isOpen
                    ? 'text-foreground'
                    : 'text-muted-foreground/60 group-hover:text-muted-foreground',
                )}
              >
                {label}
              </span>
            </button>

            {/* Time range or Closed */}
            {isOpen ? (
              <div className="flex flex-1 items-center gap-2 sm:gap-4">
                <Select value={dayHours.start} onValueChange={(v) => handleStartChange(key, v)}>
                  <SelectTrigger className="h-9 w-[72px] rounded-none border-0 border-b border-border bg-transparent px-0 font-display text-[14px] font-light text-foreground focus:border-accent focus:ring-0 focus:ring-offset-0 sm:w-[88px] sm:text-[16px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-56">
                    {TIME_OPTIONS.map((t) => (
                      <SelectItem key={t} value={t} className="text-xs">
                        {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-[9px] uppercase tracking-[0.28em] text-muted-foreground/60">
                  {t('hoursEditor.to')}
                </span>
                <Select value={dayHours.end} onValueChange={(v) => handleEndChange(key, v)}>
                  <SelectTrigger className="h-9 w-[72px] rounded-none border-0 border-b border-border bg-transparent px-0 font-display text-[14px] font-light text-foreground focus:border-accent focus:ring-0 focus:ring-offset-0 sm:w-[88px] sm:text-[16px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-56">
                    {TIME_OPTIONS.map((t) => (
                      <SelectItem key={t} value={t} className="text-xs">
                        {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <span className="flex-1 font-display text-[15px] italic text-muted-foreground/50">
                {t('hoursEditor.closedLabel')}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
