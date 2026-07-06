import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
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
const WEEKDAYS = [
  { dow: 1, labelKey: 'staff.weekdays.monday' },
  { dow: 2, labelKey: 'staff.weekdays.tuesday' },
  { dow: 3, labelKey: 'staff.weekdays.wednesday' },
  { dow: 4, labelKey: 'staff.weekdays.thursday' },
  { dow: 5, labelKey: 'staff.weekdays.friday' },
  { dow: 6, labelKey: 'staff.weekdays.saturday' },
  { dow: 0, labelKey: 'staff.weekdays.sunday' },
] as const;

type AvailabilityState = Record<number, { open: boolean; startTime: string; endTime: string }>;

function defaultAvailabilityState(): AvailabilityState {
  const s: AvailabilityState = {};
  for (const { dow } of WEEKDAYS) {
    s[dow] = { open: dow !== 0 && dow !== 6, startTime: '09:00', endTime: '17:00' };
  }
  return s;
}

const POLICY_OPTION_KEYS = [
  {
    value: 'ASK_CUSTOMER',
    titleKey: 'staff.policy.options.askCustomer.title',
    blurbKey: 'staff.policy.options.askCustomer.blurb',
  },
  {
    value: 'LEAVE_UNASSIGNED',
    titleKey: 'staff.policy.options.leaveUnassigned.title',
    blurbKey: 'staff.policy.options.leaveUnassigned.blurb',
  },
  {
    value: 'AUTO_LEAST_BOOKED',
    titleKey: 'staff.policy.options.autoLeastBooked.title',
    blurbKey: 'staff.policy.options.autoLeastBooked.blurb',
  },
] as const satisfies ReadonlyArray<{
  value: StaffAssignmentPolicy;
  titleKey: string;
  blurbKey: string;
}>;

export default function StaffPage() {
  const { t } = useTranslation(['dashboard', 'common']);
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
    ? t('staff.descriptionCount', { count: staff.length })
    : t('staff.description');

  const handleSaved = () => {
    void queryClient.invalidateQueries({ queryKey: ['staff'] });
    setEditing(null);
    toast({ message: t('staff.saved') });
  };

  return (
    <div className="p-4 sm:p-6 md:p-10 space-y-6 sm:space-y-8 md:space-y-10 max-w-4xl">
      <PageHeader title={t('staff.title')} description={description} />

      {!hasStaff ? (
        <EmptyState onAdd={() => setEditing('new')} />
      ) : (
        <>
          <div className="flex items-center justify-between">
            <EditorialToggle
              checked={showInactive}
              onChange={setShowInactive}
              label={t('staff.showInactive')}
            />
            <EditorialSubmitButton type="button" onClick={() => setEditing('new')}>
              {t('staff.addMember')}
            </EditorialSubmitButton>
          </div>

          <div className="border border-border">
            {visible.length === 0 ? (
              <p className="p-8 text-[13px] text-muted-foreground">{t('staff.noMatching')}</p>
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
  const { t } = useTranslation(['dashboard', 'common']);
  return (
    <div className="border border-border bg-transparent p-4 sm:p-6 md:p-10">
      <div className="space-y-3">
        <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          {t('staff.empty.kicker')}
        </p>
        <p
          className="font-display text-[28px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          {t('staff.empty.title')}
        </p>
        <div className="h-px w-12 bg-accent" />
        <p className="max-w-[480px] text-[13px] leading-relaxed text-muted-foreground">
          {t('staff.empty.body')}
        </p>
      </div>
      <div className="mt-8">
        <EditorialSubmitButton type="button" onClick={onAdd}>
          {t('staff.empty.addFirst')}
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
  const { t } = useTranslation(['dashboard', 'common']);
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
          <span className="italic text-muted-foreground/60">{t('staff.noServicesAssigned')}</span>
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
  const { t } = useTranslation(['dashboard', 'common']);
  const { toast } = useToast();
  const [selected, setSelected] = useState<StaffAssignmentPolicy>(value);
  useEffect(() => setSelected(value), [value]);

  const policyOptions = POLICY_OPTION_KEYS.map(({ value: v, titleKey, blurbKey }) => ({
    value: v,
    title: t(titleKey),
    blurb: t(blurbKey),
  }));

  const mutation = useMutation({
    mutationFn: (next: StaffAssignmentPolicy) =>
      salonApi.updateSalon('', { staffAssignmentPolicy: next }),
    onSuccess: () => {
      toast({ message: t('staff.policy.updated') });
      onSaved();
    },
  });

  return (
    <div className="border border-border bg-transparent p-4 sm:p-6 md:p-8 space-y-6">
      <div className="space-y-3">
        <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
          {t('staff.policy.kicker')}
        </p>
        <p
          className="font-display text-[22px] font-light italic leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 320" }}
        >
          {t('staff.policy.question')}
        </p>
        <div className="h-px w-12 bg-accent" />
      </div>

      <EditorialRadioList
        name="staff-policy"
        value={selected}
        options={policyOptions}
        onChange={(next) => setSelected(next)}
      />

      <div className="flex items-center justify-end">
        <EditorialSubmitButton
          type="button"
          onClick={() => mutation.mutate(selected)}
          loading={mutation.isPending}
          loadingText={t('staff.saving')}
          disabled={selected === value}
        >
          {t('staff.policy.save')}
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
  const { t } = useTranslation(['dashboard', 'common']);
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
          setError(t('staff.form.errors.duplicate'));
          return;
        }
      }
      setError(t('staff.form.errors.generic'));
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
      setError(t('staff.form.errors.nameRequired'));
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
        title={staff ? t('staff.form.editTitle') : t('staff.form.addTitle')}
        subtitle={staff ? staff.name : t('staff.form.addSubtitle')}
      >
        <form onSubmit={handleSubmit}>
          <EditorialSheetBody>
            <EditorialField label={t('staff.form.nameLabel')} htmlFor="staff-name">
              <EditorialInput
                id="staff-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('staff.form.namePlaceholder')}
                required
                maxLength={100}
              />
            </EditorialField>

            <EditorialField label={t('staff.form.roleLabel')} htmlFor="staff-role">
              <EditorialInput
                id="staff-role"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder={t('staff.form.rolePlaceholder')}
                maxLength={100}
              />
            </EditorialField>

            <EditorialField label={t('staff.form.descLabel')} htmlFor="staff-desc">
              <textarea
                id="staff-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t('staff.form.descPlaceholder')}
                maxLength={500}
                rows={3}
                className="w-full resize-none border-0 border-b border-border bg-transparent px-0 pb-2 text-[14px] text-foreground placeholder:text-muted-foreground/50 focus:border-accent focus:outline-none"
              />
            </EditorialField>

            <EditorialField label={t('staff.form.igLabel')} htmlFor="staff-ig">
              <EditorialInput
                id="staff-ig"
                value={instagram}
                onChange={(e) => setInstagram(e.target.value)}
                placeholder={t('staff.form.igPlaceholder')}
                maxLength={30}
              />
            </EditorialField>

            <StaffSheetTabs
              activeTab={staffTab}
              onTabChange={setStaffTab}
              servicesContent={
                activeServices.length === 0 ? (
                  <p className="text-[12px] italic text-muted-foreground">
                    {t('staff.form.noActiveServices')}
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
                          aria-label={t('staff.form.assignAria', { name: svc.name })}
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
                            {assigned ? t('staff.form.assigned') : t('staff.form.assign')}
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
              <EditorialField label={t('staff.form.statusLabel')}>
                <EditorialToggle
                  checked={isActive}
                  onChange={setIsActive}
                  label={t('staff.form.active')}
                />
              </EditorialField>
            )}

            {error && <EditorialFormError>{error}</EditorialFormError>}
          </EditorialSheetBody>

          <div className="mt-auto border-t border-border bg-background px-5 py-3 sm:px-8 md:px-12">
            <EditorialSubmitButton
              type="submit"
              loading={saveMutation.isPending}
              loadingText={t('staff.saving')}
              className="w-full"
            >
              {t('common:actions.save')}
            </EditorialSubmitButton>
          </div>
        </form>
      </EditorialSheetContent>
    </EditorialSheet>
  );
}

// ── Services / Schedule tabs ──────────────────────────────────────────

const STAFF_TABS = [
  { value: 'services' as const, labelKey: 'staff.tabs.services' as const },
  { value: 'schedule' as const, labelKey: 'staff.tabs.schedule' as const },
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
  const { t } = useTranslation(['dashboard', 'common']);
  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex items-center gap-4 sm:gap-6 border-b border-border">
        {STAFF_TABS.map(({ value, labelKey }) => (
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
            {t(labelKey)}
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
  const { t } = useTranslation(['dashboard', 'common']);
  function setDay(dow: number, patch: Partial<AvailabilityState[number]>) {
    onChange({ ...value, [dow]: { ...value[dow], ...patch } });
  }

  return (
    <div className="divide-y divide-border/60 border border-border">
      {WEEKDAYS.map(({ dow, labelKey }) => {
        const day = value[dow];
        const isOpen = day.open;
        const label = t(labelKey);
        return (
          <div
            key={dow}
            className="flex items-center gap-2 sm:gap-3 px-3 sm:px-4 py-2 sm:py-4 [&_.group]:min-h-0 [&_.group]:py-1.5"
          >
            <button
              type="button"
              onClick={() => setDay(dow, { open: !isOpen })}
              aria-pressed={isOpen}
              aria-label={t('staff.hours.dayAria', {
                day: label,
                state: isOpen ? t('staff.hours.working') : t('staff.hours.off'),
              })}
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
                  {t('staff.hours.to')}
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
                {t('staff.hours.dayOff')}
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
  const { t } = useTranslation(['dashboard', 'common']);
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
                  aria-label={t('staff.timeOff.removeAria')}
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
              {t('staff.timeOff.start')}
            </span>
            <EditorialInput
              type="datetime-local"
              value={startValue}
              onChange={(e) => onStartChange(e.target.value)}
            />
          </label>
          <label className="space-y-1.5">
            <span className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
              {t('staff.timeOff.end')}
            </span>
            <EditorialInput
              type="datetime-local"
              value={endValue}
              onChange={(e) => onEndChange(e.target.value)}
            />
          </label>
        </div>
        <EditorialInput
          placeholder={t('staff.timeOff.reasonPlaceholder')}
          value={reasonValue}
          onChange={(e) => onReasonChange(e.target.value)}
          maxLength={200}
        />
        <div className="flex justify-end">
          <EditorialSubmitButton type="button" onClick={onAdd} disabled={addDisabled}>
            {t('staff.timeOff.add')}
          </EditorialSubmitButton>
        </div>
      </div>
    </div>
  );
}
