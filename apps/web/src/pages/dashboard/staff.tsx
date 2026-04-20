import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, X } from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import {
  EditorialSheet,
  EditorialSheetContent,
  EditorialSheetBody,
  EditorialField,
  EditorialInput,
  EditorialSelect,
  EditorialSubmitButton,
  EditorialFormError,
  EditorialToggle,
  EditorialRadioList,
} from '@/components/ui/editorial-sheet';
import { useToast } from '@/components/ui/editorial-toast';
import {
  ApiClientError,
  salonApi,
  staffApi,
  type StaffAssignmentPolicy,
  type StaffMemberRow,
  type StaffAvailabilityInput,
  type StaffTimeOffRow,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';

// ── Time options (15-min granularity) ────────────────────────────
const TIME_OPTIONS: string[] = (() => {
  const opts: string[] = [];
  for (let h = 0; h < 24; h++) {
    for (let m = 0; m < 60; m += 15) {
      opts.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    }
  }
  return opts;
})();

// JS Date.getDay convention: 0=Sunday..6=Saturday
const WEEKDAYS: Array<{ dow: number; label: string; short: string }> = [
  { dow: 1, label: 'Monday', short: 'Mon' },
  { dow: 2, label: 'Tuesday', short: 'Tue' },
  { dow: 3, label: 'Wednesday', short: 'Wed' },
  { dow: 4, label: 'Thursday', short: 'Thu' },
  { dow: 5, label: 'Friday', short: 'Fri' },
  { dow: 6, label: 'Saturday', short: 'Sat' },
  { dow: 0, label: 'Sunday', short: 'Sun' },
];

type AvailabilityState = Record<number, { open: boolean; startTime: string; endTime: string }>;

function defaultAvailabilityState(): AvailabilityState {
  const s: AvailabilityState = {};
  for (const { dow } of WEEKDAYS) {
    s[dow] = { open: dow !== 0 && dow !== 6, startTime: '09:00', endTime: '17:00' };
  }
  return s;
}

type PolicyOption = { value: StaffAssignmentPolicy; title: string; blurb: string };

const POLICY_OPTIONS: PolicyOption[] = [
  {
    value: 'ASK_CUSTOMER',
    title: 'Ask the customer',
    blurb: 'AI asks which staff member the customer prefers before booking.',
  },
  {
    value: 'LEAVE_UNASSIGNED',
    title: 'Leave unassigned',
    blurb: 'AI never assigns staff. You distribute bookings manually.',
  },
  {
    value: 'AUTO_LEAST_BOOKED',
    title: 'Auto-pick least booked',
    blurb: 'AI assigns whoever has the fewest appointments in the next 7 days.',
  },
];

export default function StaffPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<StaffMemberRow | 'new' | null>(null);

  const { data: staffData, isLoading } = useQuery({
    queryKey: ['staff', 'all'],
    queryFn: () => staffApi.list(),
  });
  const { data: salon } = useQuery({
    queryKey: ['salon', 'me'],
    queryFn: () => salonApi.getSalon(),
  });

  const staff = staffData?.staff ?? [];
  const visible = useMemo(
    () => staff.filter((s) => (showInactive ? true : s.isActive)),
    [staff, showInactive],
  );

  if (isLoading) {
    return (
      <div className="flex min-h-[200px] items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
      </div>
    );
  }

  const hasStaff = staff.length > 0;
  const description = hasStaff
    ? `${staff.length} team member${staff.length === 1 ? '' : 's'}. AI books appointments directly to the right person.`
    : 'Team members the AI can recommend, mention, and book appointments to.';

  const handleSaved = () => {
    void queryClient.invalidateQueries({ queryKey: ['staff'] });
    setEditing(null);
    toast({ message: 'Saved.' });
  };

  return (
    <div className="p-4 sm:p-6 md:p-10 space-y-6 sm:space-y-8 md:space-y-10 max-w-4xl">
      <PageHeader title="Staff" description={description} />

      {!hasStaff ? (
        <EmptyState onAdd={() => setEditing('new')} />
      ) : (
        <>
          <div className="flex items-center justify-between">
            <EditorialToggle
              checked={showInactive}
              onChange={setShowInactive}
              label="Show inactive"
            />
            <EditorialSubmitButton type="button" onClick={() => setEditing('new')}>
              Add team member
            </EditorialSubmitButton>
          </div>

          <div className="border border-border">
            {visible.length === 0 ? (
              <p className="p-8 text-[13px] text-muted-foreground">No matching staff.</p>
            ) : (
              visible.map((s, idx) => (
                <StaffListRow
                  key={s.id}
                  staff={s}
                  first={idx === 0}
                  onClick={() => setEditing(s)}
                />
              ))
            )}
          </div>

          <PolicyCard
            value={salon?.staffAssignmentPolicy ?? 'ASK_CUSTOMER'}
            onSaved={() => void queryClient.invalidateQueries({ queryKey: ['salon'] })}
          />
        </>
      )}

      {editing && salon && (
        <StaffFormSheet
          staff={editing === 'new' ? null : editing}
          salonId={salon.id}
          services={salon.services ?? []}
          onClose={() => setEditing(null)}
          onSaved={handleSaved}
        />
      )}
    </div>
  );
}

// ── Empty state ──────────────────────────────────────────────────

function EmptyState({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="border border-border bg-transparent p-4 sm:p-6 md:p-10">
      <div className="space-y-3">
        <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          Team
        </p>
        <p
          className="font-display text-[28px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          No team yet
        </p>
        <div className="h-px w-12 bg-accent" />
        <p className="max-w-[480px] text-[13px] leading-relaxed text-muted-foreground">
          Add a team member when you&apos;re ready. VibeReception can recommend them by name, book
          appointments to the right person, and keep schedules from overlapping.
        </p>
      </div>
      <div className="mt-8">
        <EditorialSubmitButton type="button" onClick={onAdd}>
          Add your first team member
        </EditorialSubmitButton>
      </div>
    </div>
  );
}

// ── Staff list row ───────────────────────────────────────────────

function StaffListRow({
  staff,
  first,
  onClick,
}: {
  staff: StaffMemberRow;
  first: boolean;
  onClick: () => void;
}) {
  const services = staff.serviceAssignments
    .map((a) => a.salonService.name)
    .sort((a, b) => a.localeCompare(b));

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group relative flex w-full flex-col items-stretch gap-3 bg-background px-4 sm:px-8 py-5 sm:py-6 text-left transition-colors',
        !first && 'border-t border-border',
        'hover:bg-accent/[0.03]',
        !staff.isActive && 'opacity-50',
      )}
    >
      {/* Left-edge accent bar reveals on hover */}
      <span
        aria-hidden
        className="absolute left-0 top-0 h-full w-[2px] scale-y-0 bg-accent transition-transform duration-200 group-hover:scale-y-100"
      />

      {staff.role && (
        <span className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          {staff.role}
        </span>
      )}

      <div className="flex items-baseline justify-between gap-6">
        <span
          className="font-display text-[22px] font-light italic leading-[1.1] text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 330" }}
        >
          {staff.name}
        </span>
        {staff.instagramHandle && (
          <span
            className="shrink-0 font-display text-[13px] font-light italic text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            @{staff.instagramHandle}
          </span>
        )}
      </div>

      <div className="h-px w-8 bg-accent/60" />

      <span className="text-[12px] leading-relaxed text-muted-foreground">
        {services.length === 0 ? (
          <span className="italic text-muted-foreground/60">No services assigned</span>
        ) : (
          services.join('  ·  ')
        )}
      </span>

      {staff.description && (
        <span className="text-[11px] italic leading-relaxed text-muted-foreground/60 line-clamp-2">
          {staff.description}
        </span>
      )}
    </button>
  );
}

// ── Policy selector ──────────────────────────────────────────────

function PolicyCard({ value, onSaved }: { value: StaffAssignmentPolicy; onSaved: () => void }) {
  const { toast } = useToast();
  const [selected, setSelected] = useState<StaffAssignmentPolicy>(value);
  useEffect(() => setSelected(value), [value]);

  const mutation = useMutation({
    mutationFn: (next: StaffAssignmentPolicy) =>
      salonApi.updateSalon('', { staffAssignmentPolicy: next }),
    onSuccess: () => {
      toast({ message: 'Policy updated.' });
      onSaved();
    },
  });

  return (
    <div className="border border-border bg-transparent p-4 sm:p-6 md:p-8 space-y-6">
      <div className="space-y-3">
        <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          AI assignment policy
        </p>
        <p
          className="font-display text-[22px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          How should the AI pick a staff member?
        </p>
        <div className="h-px w-12 bg-accent" />
      </div>

      <EditorialRadioList
        name="staff-policy"
        value={selected}
        options={POLICY_OPTIONS}
        onChange={(next) => setSelected(next)}
      />

      <div className="flex items-center justify-end">
        <EditorialSubmitButton
          type="button"
          onClick={() => mutation.mutate(selected)}
          loading={mutation.isPending}
          loadingText="Saving"
          disabled={selected === value}
        >
          Save policy
        </EditorialSubmitButton>
      </div>
    </div>
  );
}

// ── Create / edit sheet ──────────────────────────────────────────

function StaffFormSheet({
  staff,
  salonId: _salonId,
  services,
  onClose,
  onSaved,
}: {
  staff: StaffMemberRow | null;
  salonId: string;
  services: Array<{ id: string; name: string; isActive: boolean }>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(staff?.name ?? '');
  const [role, setRole] = useState(staff?.role ?? '');
  const [description, setDescription] = useState(staff?.description ?? '');
  const [instagram, setInstagram] = useState(staff?.instagramHandle ?? '');
  const [isActive, setIsActive] = useState(staff?.isActive ?? true);
  const [staffTab, setStaffTab] = useState<'services' | 'schedule'>('services');
  const [assignedIds, setAssignedIds] = useState<Set<string>>(
    new Set(staff?.serviceAssignments.map((a) => a.salonServiceId) ?? []),
  );
  const [error, setError] = useState<string | null>(null);

  // Weekly hours state — loaded for existing staff, default for new.
  const [availability, setAvailability] = useState<AvailabilityState>(defaultAvailabilityState());
  const { data: availabilityData } = useQuery({
    queryKey: ['staff', staff?.id, 'availability'],
    queryFn: () => staffApi.getAvailability(staff!.id),
    enabled: !!staff,
  });
  useEffect(() => {
    if (!availabilityData) return;
    if (availabilityData.availability.length === 0) return; // keep default
    const next = defaultAvailabilityState();
    for (const a of availabilityData.availability) {
      next[a.dayOfWeek] = { open: a.open, startTime: a.startTime, endTime: a.endTime };
    }
    setAvailability(next);
  }, [availabilityData]);

  // Time off state — loaded for existing staff only.
  const { data: timeOffData, refetch: refetchTimeOff } = useQuery({
    queryKey: ['staff', staff?.id, 'time-off'],
    queryFn: () => staffApi.listTimeOff(staff!.id),
    enabled: !!staff,
  });
  const timeOffList: StaffTimeOffRow[] = timeOffData?.timeOff ?? [];

  const [newTimeOffStart, setNewTimeOffStart] = useState('');
  const [newTimeOffEnd, setNewTimeOffEnd] = useState('');
  const [newTimeOffReason, setNewTimeOffReason] = useState('');

  const activeServices = services.filter((s) => s.isActive);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const handle = instagram.trim().replace(/^@/, '');
      const payload = {
        name: name.trim(),
        role: role.trim() || undefined,
        description: description.trim() || undefined,
        instagramHandle: handle || undefined,
      };
      const saved = staff
        ? await staffApi.update(staff.id, { ...payload, isActive })
        : await staffApi.create(payload);
      await staffApi.assignServices(saved.staff.id, Array.from(assignedIds));

      // Persist weekly hours alongside the save (7 rows, one per day).
      const toSave: StaffAvailabilityInput[] = WEEKDAYS.map(({ dow }) => ({
        dayOfWeek: dow,
        open: availability[dow].open,
        startTime: availability[dow].startTime,
        endTime: availability[dow].endTime,
      }));
      await staffApi.saveAvailability(saved.staff.id, toSave);

      return saved.staff;
    },
    onSuccess: onSaved,
    onError: (err) => {
      if (err instanceof ApiClientError) {
        const code = err.apiError.errors?.[0]?.code;
        if (code === 'STAFF.DUPLICATE_NAME') {
          setError('A staff member with that name already exists.');
          return;
        }
      }
      setError('Could not save. Try again.');
    },
  });

  const addTimeOffMutation = useMutation({
    mutationFn: async () => {
      if (!staff) return;
      await staffApi.createTimeOff(staff.id, {
        startAt: new Date(newTimeOffStart).toISOString(),
        endAt: new Date(newTimeOffEnd).toISOString(),
        reason: newTimeOffReason.trim() || undefined,
      });
    },
    onSuccess: () => {
      setNewTimeOffStart('');
      setNewTimeOffEnd('');
      setNewTimeOffReason('');
      void refetchTimeOff();
    },
  });

  const removeTimeOffMutation = useMutation({
    mutationFn: async (timeOffId: string) => {
      if (!staff) return;
      await staffApi.deleteTimeOff(staff.id, timeOffId);
    },
    onSuccess: () => {
      void refetchTimeOff();
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('Name is required.');
      return;
    }
    saveMutation.mutate();
  }

  function toggleService(id: string) {
    setAssignedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <EditorialSheet open onOpenChange={(open) => !open && onClose()}>
      <EditorialSheetContent
        title={staff ? 'Edit team member' : 'Add team member'}
        subtitle={staff ? staff.name : 'Assign services the AI can offer through them.'}
      >
        <form onSubmit={handleSubmit}>
          <EditorialSheetBody>
            <EditorialField label="Name" htmlFor="staff-name">
              <EditorialInput
                id="staff-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Maria Smith"
                required
                maxLength={100}
              />
            </EditorialField>

            <EditorialField label="Role" htmlFor="staff-role">
              <EditorialInput
                id="staff-role"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="Senior stylist"
                maxLength={100}
              />
            </EditorialField>

            <EditorialField label="Description" htmlFor="staff-desc">
              <textarea
                id="staff-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Specializes in balayage and color corrections. 8 years experience with curly hair."
                maxLength={500}
                rows={3}
                className="w-full resize-none border-0 border-b border-border bg-transparent px-0 pb-2 text-[14px] text-foreground placeholder:text-muted-foreground/50 focus:border-accent focus:outline-none"
              />
            </EditorialField>

            <EditorialField label="Instagram handle" htmlFor="staff-ig">
              <EditorialInput
                id="staff-ig"
                value={instagram}
                onChange={(e) => setInstagram(e.target.value)}
                placeholder="maria_styles"
                maxLength={30}
              />
            </EditorialField>

            <StaffSheetTabs
              activeTab={staffTab}
              onTabChange={setStaffTab}
              servicesContent={
                activeServices.length === 0 ? (
                  <p className="text-[12px] italic text-muted-foreground">
                    No active services yet. Add them in Settings → Services first.
                  </p>
                ) : (
                  <div className="border border-border">
                    {activeServices.map((svc, idx) => {
                      const assigned = assignedIds.has(svc.id);
                      return (
                        <button
                          key={svc.id}
                          type="button"
                          role="checkbox"
                          aria-checked={assigned}
                          aria-label={`Assign ${svc.name}`}
                          onClick={() => toggleService(svc.id)}
                          className={cn(
                            'flex w-full cursor-pointer items-center justify-between gap-4 py-3.5 pl-4 sm:pl-5 pr-4 text-left transition-colors focus:outline-none min-h-[44px]',
                            idx > 0 && 'border-t border-border',
                            assigned ? 'bg-accent/[0.06]' : 'hover:bg-accent/[0.03]',
                          )}
                        >
                          <span
                            className={cn(
                              'text-[13px] tracking-[0.005em] transition-colors',
                              assigned ? 'text-foreground' : 'text-muted-foreground',
                            )}
                          >
                            {svc.name}
                          </span>
                          <span
                            aria-hidden
                            className={cn(
                              'text-[10px] font-medium uppercase tracking-[0.25em] transition-colors',
                              assigned ? 'text-accent' : 'text-muted-foreground/40',
                            )}
                          >
                            {assigned ? '— assigned' : 'assign'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )
              }
              scheduleContent={
                <>
                  <WeeklyHoursEditor value={availability} onChange={setAvailability} />
                  {staff && (
                    <div className="mt-6">
                      <TimeOffSection
                        list={timeOffList}
                        startValue={newTimeOffStart}
                        endValue={newTimeOffEnd}
                        reasonValue={newTimeOffReason}
                        onStartChange={setNewTimeOffStart}
                        onEndChange={setNewTimeOffEnd}
                        onReasonChange={setNewTimeOffReason}
                        onAdd={() => addTimeOffMutation.mutate()}
                        onRemove={(id) => removeTimeOffMutation.mutate(id)}
                        addDisabled={
                          !newTimeOffStart ||
                          !newTimeOffEnd ||
                          new Date(newTimeOffStart).getTime() >=
                            new Date(newTimeOffEnd).getTime() ||
                          addTimeOffMutation.isPending
                        }
                      />
                    </div>
                  )}
                </>
              }
            />

            {staff && (
              <EditorialField label="Status">
                <EditorialToggle checked={isActive} onChange={setIsActive} label="Active" />
              </EditorialField>
            )}

            {error && <EditorialFormError>{error}</EditorialFormError>}
          </EditorialSheetBody>

          <div className="mt-auto border-t border-border bg-background px-5 py-3 sm:px-8 md:px-12">
            <EditorialSubmitButton
              type="submit"
              loading={saveMutation.isPending}
              loadingText="Saving"
              className="w-full"
            >
              Save
            </EditorialSubmitButton>
          </div>
        </form>
      </EditorialSheetContent>
    </EditorialSheet>
  );
}

// ── Services / Schedule tabs ──────────────────────────────────────────

const STAFF_TABS = [
  { value: 'services' as const, label: 'Services' },
  { value: 'schedule' as const, label: 'Schedule' },
];

function StaffSheetTabs({
  activeTab,
  onTabChange,
  servicesContent,
  scheduleContent,
}: {
  activeTab: 'services' | 'schedule';
  onTabChange: (tab: 'services' | 'schedule') => void;
  servicesContent: React.ReactNode;
  scheduleContent: React.ReactNode;
}) {
  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex items-center gap-4 sm:gap-6 border-b border-border">
        {STAFF_TABS.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            onClick={() => onTabChange(value)}
            className={cn(
              'relative -mb-px pb-3 pt-1 text-[10px] sm:text-[11px] font-medium uppercase tracking-[0.22em] transition-colors focus:outline-none',
              'after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-accent after:opacity-0 after:transition-opacity after:content-[""]',
              activeTab === value
                ? 'text-foreground after:opacity-100'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {activeTab === 'services' && servicesContent}
      {activeTab === 'schedule' && scheduleContent}
    </div>
  );
}

// ── Weekly hours editor (per-staff) ─────────────────────────────────

function WeeklyHoursEditor({
  value,
  onChange,
}: {
  value: AvailabilityState;
  onChange: (next: AvailabilityState) => void;
}) {
  function setDay(dow: number, patch: Partial<AvailabilityState[number]>) {
    onChange({ ...value, [dow]: { ...value[dow], ...patch } });
  }

  return (
    <div className="divide-y divide-border/60 border border-border">
      {WEEKDAYS.map(({ dow, label }) => {
        const day = value[dow];
        const isOpen = day.open;
        return (
          <div
            key={dow}
            className="flex items-center gap-2 sm:gap-3 px-3 sm:px-4 py-2 sm:py-4 [&_.group]:min-h-0 [&_.group]:py-1.5"
          >
            <button
              type="button"
              onClick={() => setDay(dow, { open: !isOpen })}
              aria-pressed={isOpen}
              aria-label={`${label} — ${isOpen ? 'working' : 'off'}`}
              className="group flex shrink-0 items-center gap-2 sm:gap-3 focus:outline-none w-[80px] sm:w-[140px] min-h-[36px] sm:min-h-[44px]"
            >
              <span
                className={cn(
                  'h-[6px] w-[6px] sm:h-[7px] sm:w-[7px] rounded-full transition-all duration-300 ease-out',
                  isOpen
                    ? 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.12)]'
                    : 'border border-muted-foreground/40 group-hover:border-muted-foreground',
                )}
              />
              <span
                className={cn(
                  'text-left text-[9px] sm:text-[11px] font-medium uppercase tracking-[0.18em] sm:tracking-[0.22em] transition-colors',
                  isOpen
                    ? 'text-foreground'
                    : 'text-muted-foreground/60 group-hover:text-muted-foreground',
                )}
              >
                {label}
              </span>
            </button>

            {isOpen ? (
              <div className="flex flex-1 items-center gap-1.5 sm:gap-3">
                <EditorialSelect
                  value={day.startTime}
                  onChange={(v) => setDay(dow, { startTime: v })}
                  options={TIME_OPTIONS.map((t) => ({ value: t, label: t }))}
                  className="flex-1 sm:flex-none sm:w-[88px]"
                />
                <span className="text-[8px] sm:text-[9px] uppercase tracking-[0.2em] text-muted-foreground/60">
                  to
                </span>
                <EditorialSelect
                  value={day.endTime}
                  onChange={(v) => setDay(dow, { endTime: v })}
                  options={TIME_OPTIONS.map((t) => ({ value: t, label: t }))}
                  className="flex-1 sm:flex-none sm:w-[88px]"
                />
              </div>
            ) : (
              <span className="flex-1 font-display text-[12px] sm:text-[14px] italic text-muted-foreground/50">
                Day off
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Time-off list + add-row ────────────────────────────────────────

function TimeOffSection({
  list,
  startValue,
  endValue,
  reasonValue,
  onStartChange,
  onEndChange,
  onReasonChange,
  onAdd,
  onRemove,
  addDisabled,
}: {
  list: StaffTimeOffRow[];
  startValue: string;
  endValue: string;
  reasonValue: string;
  onStartChange: (v: string) => void;
  onEndChange: (v: string) => void;
  onReasonChange: (v: string) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  addDisabled: boolean;
}) {
  return (
    <div className="space-y-4">
      {list.length > 0 && (
        <ul className="divide-y divide-border/60 border border-border">
          {list.map((to) => {
            const start = new Date(to.startAt);
            const end = new Date(to.endAt);
            const fmt = (d: Date) =>
              d.toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              });
            return (
              <li key={to.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] text-foreground">
                    {fmt(start)} — {fmt(end)}
                  </p>
                  {to.reason && (
                    <p className="truncate text-[11px] italic text-muted-foreground/70">
                      {to.reason}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onRemove(to.id)}
                  aria-label="Remove time off"
                  className="rounded p-1 text-muted-foreground/70 transition-colors hover:bg-accent/[0.08] hover:text-foreground"
                >
                  <X className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="space-y-3 border border-dashed border-border p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1.5">
            <span className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
              Start
            </span>
            <EditorialInput
              type="datetime-local"
              value={startValue}
              onChange={(e) => onStartChange(e.target.value)}
            />
          </label>
          <label className="space-y-1.5">
            <span className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
              End
            </span>
            <EditorialInput
              type="datetime-local"
              value={endValue}
              onChange={(e) => onEndChange(e.target.value)}
            />
          </label>
        </div>
        <EditorialInput
          placeholder="Reason (optional)"
          value={reasonValue}
          onChange={(e) => onReasonChange(e.target.value)}
          maxLength={200}
        />
        <div className="flex justify-end">
          <EditorialSubmitButton type="button" onClick={onAdd} disabled={addDisabled}>
            Add time off
          </EditorialSubmitButton>
        </div>
      </div>
    </div>
  );
}
