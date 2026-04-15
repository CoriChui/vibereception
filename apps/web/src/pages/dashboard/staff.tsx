import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import {
  EditorialSheet,
  EditorialSheetContent,
  EditorialSheetBody,
  EditorialSheetFooter,
  EditorialField,
  EditorialInput,
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import { useToast } from '@/components/ui/editorial-toast';
import {
  ApiClientError,
  salonApi,
  staffApi,
  type StaffAssignmentPolicy,
  type StaffMemberRow,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';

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
    <div className="p-10 space-y-10 max-w-4xl">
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
    <div className="border border-border bg-transparent p-10">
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

// ── Editorial toggle ─────────────────────────────────────────────

function EditorialToggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      aria-pressed={checked}
      className="group inline-flex items-center gap-2.5 focus:outline-none"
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

// ── Editorial radio list ─────────────────────────────────────────

function EditorialRadioList<T extends string>({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: T;
  options: Array<{ value: T; title: string; blurb: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <div className="border border-border">
      {options.map((opt, idx) => {
        const selected = value === opt.value;
        return (
          <label
            key={opt.value}
            className={cn(
              'relative flex cursor-pointer items-start gap-5 py-5 pl-8 pr-5 transition-colors',
              idx > 0 && 'border-t border-border',
              selected ? 'bg-accent/[0.06]' : 'hover:bg-accent/[0.03]',
            )}
          >
            <input
              type="radio"
              name={name}
              value={opt.value}
              checked={selected}
              onChange={() => onChange(opt.value)}
              className="sr-only"
            />
            <span
              aria-hidden
              className={cn(
                'absolute left-0 top-0 h-full w-[2px] transition-colors',
                selected ? 'bg-accent' : 'bg-transparent',
              )}
            />
            <span
              aria-hidden
              className={cn(
                'mt-[5px] block h-[7px] w-[7px] rounded-full transition-all',
                selected
                  ? 'bg-accent shadow-[0_0_0_3px_hsl(var(--accent)/0.18)]'
                  : 'border border-border',
              )}
            />
            <span className="min-w-0 flex-1 space-y-1">
              <span
                className={cn(
                  'block text-[13px] font-medium tracking-[0.01em] transition-colors',
                  selected ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                {opt.title}
              </span>
              <span className="block text-[12px] leading-relaxed text-muted-foreground/80">
                {opt.blurb}
              </span>
            </span>
          </label>
        );
      })}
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
        'group relative flex w-full flex-col items-stretch gap-3 bg-background px-8 py-6 text-left transition-colors',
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
    <div className="border border-border bg-transparent p-8 space-y-6">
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
  const [instagram, setInstagram] = useState(staff?.instagramHandle ?? '');
  const [isActive, setIsActive] = useState(staff?.isActive ?? true);
  const [assignedIds, setAssignedIds] = useState<Set<string>>(
    new Set(staff?.serviceAssignments.map((a) => a.salonServiceId) ?? []),
  );
  const [error, setError] = useState<string | null>(null);

  const activeServices = services.filter((s) => s.isActive);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const handle = instagram.trim().replace(/^@/, '');
      const payload = {
        name: name.trim(),
        role: role.trim() || undefined,
        instagramHandle: handle || undefined,
      };
      const saved = staff
        ? await staffApi.update(staff.id, { ...payload, isActive })
        : await staffApi.create(payload);
      await staffApi.assignServices(saved.staff.id, Array.from(assignedIds));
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

  const deleteMutation = useMutation({
    mutationFn: () => staffApi.softDelete(staff!.id),
    onSuccess: onSaved,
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
        kicker={staff ? 'EDIT' : 'NEW'}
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

            <EditorialField label="Instagram handle" htmlFor="staff-ig">
              <EditorialInput
                id="staff-ig"
                value={instagram}
                onChange={(e) => setInstagram(e.target.value)}
                placeholder="maria_styles"
                maxLength={30}
              />
            </EditorialField>

            <EditorialField label="Services">
              {activeServices.length === 0 ? (
                <p className="text-[12px] italic text-muted-foreground">
                  No active services yet. Add them in Settings → Services first.
                </p>
              ) : (
                <div className="border border-border">
                  {activeServices.map((svc, idx) => {
                    const assigned = assignedIds.has(svc.id);
                    return (
                      <label
                        key={svc.id}
                        className={cn(
                          'flex cursor-pointer items-center justify-between gap-4 py-3.5 pl-5 pr-4 transition-colors',
                          idx > 0 && 'border-t border-border',
                          assigned ? 'bg-accent/[0.06]' : 'hover:bg-accent/[0.03]',
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={assigned}
                          onChange={() => toggleService(svc.id)}
                          className="sr-only"
                        />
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
                      </label>
                    );
                  })}
                </div>
              )}
            </EditorialField>

            {staff && (
              <EditorialField label="Status">
                <EditorialToggle checked={isActive} onChange={setIsActive} label="Active" />
              </EditorialField>
            )}

            {error && <EditorialFormError>{error}</EditorialFormError>}
          </EditorialSheetBody>

          <EditorialSheetFooter>
            {staff && staff.isActive && (
              <EditorialCancelButton
                type="button"
                onClick={() => {
                  if (confirm(`Deactivate ${staff.name}?`)) {
                    deleteMutation.mutate();
                  }
                }}
                disabled={deleteMutation.isPending}
              >
                {deleteMutation.isPending ? 'Deactivating…' : 'Deactivate'}
              </EditorialCancelButton>
            )}
            <div className="flex-1" />
            <EditorialCancelButton type="button" onClick={onClose}>
              Cancel
            </EditorialCancelButton>
            <EditorialSubmitButton
              type="submit"
              loading={saveMutation.isPending}
              loadingText="Saving"
            >
              Save
            </EditorialSubmitButton>
          </EditorialSheetFooter>
        </form>
      </EditorialSheetContent>
    </EditorialSheet>
  );
}
