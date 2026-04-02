import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';

export interface DayHours {
  open: boolean;
  start: string;
  end: string;
}

export type BusinessHours = Record<string, DayHours>;

const DAYS = [
  { key: 'monday', label: 'Monday' },
  { key: 'tuesday', label: 'Tuesday' },
  { key: 'wednesday', label: 'Wednesday' },
  { key: 'thursday', label: 'Thursday' },
  { key: 'friday', label: 'Friday' },
  { key: 'saturday', label: 'Saturday' },
  { key: 'sunday', label: 'Sunday' },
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
  value: BusinessHours;
  onChange: (hours: BusinessHours) => void;
}

export function BusinessHoursEditor({ value, onChange }: BusinessHoursEditorProps) {
  function handleToggle(day: DayKey, open: boolean) {
    onChange({ ...value, [day]: { ...value[day], open } });
  }

  function handleStartChange(day: DayKey, start: string) {
    onChange({ ...value, [day]: { ...value[day], start } });
  }

  function handleEndChange(day: DayKey, end: string) {
    onChange({ ...value, [day]: { ...value[day], end } });
  }

  return (
    <div className="space-y-2">
      {DAYS.map(({ key, label }) => {
        const dayHours = value[key] ?? DEFAULT_BUSINESS_HOURS[key];
        return (
          <div key={key} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5">
            {/* Toggle */}
            <Switch
              id={`hours-toggle-${key}`}
              checked={dayHours.open}
              onCheckedChange={(checked) => handleToggle(key, checked)}
            />

            {/* Day label */}
            <Label
              htmlFor={`hours-toggle-${key}`}
              className="w-24 shrink-0 cursor-pointer text-sm font-medium"
            >
              {label}
            </Label>

            {dayHours.open ? (
              <div className="flex flex-1 items-center gap-2">
                {/* Start time */}
                <Select value={dayHours.start} onValueChange={(v) => handleStartChange(key, v)}>
                  <SelectTrigger className="h-8 w-28 text-xs">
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

                <span className="text-xs text-muted-foreground">–</span>

                {/* End time */}
                <Select value={dayHours.end} onValueChange={(v) => handleEndChange(key, v)}>
                  <SelectTrigger className="h-8 w-28 text-xs">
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
              <span className="flex-1 text-xs text-muted-foreground">Closed</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
