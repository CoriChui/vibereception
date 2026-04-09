# Onboarding Setup Step Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Setup step to onboarding (services + conditional business hours), simplify the Booking step (remove Smart Import + skip), and relocate Smart Import to Settings.

**Architecture:** The onboarding flow grows from 4 to 5 steps: Profile → Booking → Setup → Voice → Review. The Booking step becomes a pure provider picker (no inline forms). The new Setup step adapts its content based on the chosen provider — Built-in shows a business hours editor above the services catalog; external providers show just the services catalog (with import for Calendly/Square). Smart Import moves to Settings → Booking tab as a standalone data migration tool.

**Tech Stack:** React 19, TanStack Query 5, NestJS 11, Prisma 6, existing editorial UI components.

---

### Task 1: Remove business-hours validation from switchProvider (backend)

**Files:**
- Modify: `services/api/src/modules/booking/booking.service.ts:402-424`

- [ ] **Step 1: Remove the Built-in business hours check**

In `services/api/src/modules/booking/booking.service.ts`, replace the "Rule 2" block (lines 402-424):

```ts
    // Rule 2: built-in needs business hours
    if (provider === 'BUILT_IN') {
      const salon = await this.prisma.salon.findUnique({
        where: { id: salonId },
        select: { businessHours: true },
      });
      if (!salon) {
        throw new NotFoundException({
          errors: [{ code: ErrorCodes.SALON.NOT_FOUND, message: 'Salon not found' }],
        });
      }
      if (!hasUsableBusinessHours(salon.businessHours)) {
        throw new BadRequestException({
          errors: [
            {
              code: ErrorCodes.BOOKING.MISSING_BUSINESS_HOURS,
              message:
                'Set your business hours before switching to the built-in scheduler — we need to know when you take appointments.',
            },
          ],
        });
      }
    }
```

with:

```ts
    // Note: business hours for Built-in are configured in the onboarding
    // Setup step (after provider selection). The AI tool layer handles
    // missing hours gracefully (returns empty availability).
```

- [ ] **Step 2: Verify the API builds**

Run: `pnpm --filter @receptionist/api build`
Expected: Build succeeds with no errors.

- [ ] **Step 3: Verify existing tests still pass**

Run: `pnpm --filter @receptionist/api test -- --testPathPattern=booking`
Expected: All booking tests pass. If any test specifically asserts the MISSING_BUSINESS_HOURS error on switchProvider, update that test to expect success instead.

- [ ] **Step 4: Commit**

```bash
git add services/api/src/modules/booking/booking.service.ts
git commit -m "refactor(booking): remove business-hours validation from switchProvider

The onboarding Setup step now enforces hours via UI gate before advancing.
The AI tool layer returns empty availability if hours are missing."
```

---

### Task 2: Update stepper and onboarding constants (5 steps)

**Files:**
- Modify: `apps/web/src/components/onboarding/onboarding-stepper.tsx`
- Modify: `apps/web/src/lib/hooks/use-onboarding.ts`
- Modify: `apps/web/src/pages/onboarding.tsx`

- [ ] **Step 1: Update the stepper**

In `apps/web/src/components/onboarding/onboarding-stepper.tsx`, replace:

```ts
export const ONBOARDING_STEPS = [
  { label: 'Profile' },
  { label: 'Booking' },
  { label: 'Voice' },
  { label: 'Review' },
] as const;

const ROMAN = ['I', 'II', 'III', 'IV'] as const;
```

with:

```ts
export const ONBOARDING_STEPS = [
  { label: 'Profile' },
  { label: 'Booking' },
  { label: 'Setup' },
  { label: 'Voice' },
  { label: 'Review' },
] as const;

const ROMAN = ['I', 'II', 'III', 'IV', 'V'] as const;
```

- [ ] **Step 2: Update ONBOARDING_TOTAL_STEPS**

In `apps/web/src/lib/hooks/use-onboarding.ts`, replace:

```ts
export const ONBOARDING_TOTAL_STEPS = 4;
```

with:

```ts
export const ONBOARDING_TOTAL_STEPS = 5;
```

- [ ] **Step 3: Update step constants in the onboarding page**

In `apps/web/src/pages/onboarding.tsx`, replace:

```ts
const BOOKING_STEP = 1;
const VOICE_STEP = 2;
const REVIEW_STEP = 3;
```

with:

```ts
const BOOKING_STEP = 1;
const SETUP_STEP = 2;
const VOICE_STEP = 3;
const REVIEW_STEP = 4;
```

- [ ] **Step 4: Add the Setup step import and case to the page**

In `apps/web/src/pages/onboarding.tsx`, add the import at the top alongside the other step imports:

```ts
import { SetupStep } from '@/components/onboarding/steps/setup-step';
```

Then in the `renderStep()` switch statement, add a case between `BOOKING_STEP` and `VOICE_STEP`:

```ts
      case SETUP_STEP:
        if (isSalonLoading) {
          return (
            <div className="flex items-center justify-center py-20">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
            </div>
          );
        }
        if (salonId) {
          return <SetupStep salonId={salonId} onNext={advance} />;
        }
        return (
          <EditorialFormError>
            {isSalonMissing404
              ? 'Salon not found. Please complete the Profile step first.'
              : 'Could not load your salon — reload the page or try again in a moment.'}
          </EditorialFormError>
        );
```

- [ ] **Step 5: Verify types compile**

Run: `pnpm --filter @receptionist/web check-types`
Expected: Fails because `SetupStep` doesn't exist yet — that's expected. No other type errors.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/components/onboarding/onboarding-stepper.tsx apps/web/src/lib/hooks/use-onboarding.ts apps/web/src/pages/onboarding.tsx
git commit -m "refactor(onboarding): add Setup step to stepper and page constants

5-step flow: Profile → Booking → Setup → Voice → Review.
SetupStep component created in the next task."
```

---

### Task 3: Simplify BookingProviderStep (remove Smart Import, skip, inline forms)

**Files:**
- Modify: `apps/web/src/components/onboarding/steps/booking-provider-step.tsx`

- [ ] **Step 1: Remove SmartImportForm component**

Delete the entire `SmartImportForm` function (lines 580-725 in `booking-provider-step.tsx`). This is the function starting with `function SmartImportForm(` and ending at the closing `}` of the component.

- [ ] **Step 2: Remove BuiltInConnectWithServices component**

Delete the `BuiltInConnectWithServices` function (lines 378-425). This is the composite component that chained hours → services. Business hours and services move to the Setup step.

- [ ] **Step 3: Remove SMART_IMPORT from the tile type and array**

In the `ProviderTile` interface, remove `'SMART_IMPORT'` from the union:

```ts
interface ProviderTile {
  id: ProviderId | 'FRESHA';
  title: string;
  blurb: string;
}
```

- [ ] **Step 4: Remove the "Use a different system" button row**

Delete the entire "Smart Import as a quieter fallback row" `<button>` block (lines 207-225 in the original file — the button with text "Use a different system (Vagaro, Booksy, Mindbody, StyleSeat…)").

- [ ] **Step 5: Remove the SmartImportForm conditional render**

Delete:

```tsx
      {pickedTile === 'SMART_IMPORT' && (
        <SmartImportForm
          onSuccess={() => {
            void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
            onCompleted();
          }}
          onCancel={() => setPickedTile(null)}
        />
      )}
```

- [ ] **Step 6: Remove the Skip and Back buttons footer**

Replace the entire footer block:

```tsx
      <div className="flex items-center justify-between border-t border-border pt-8">
        {onBack ? (
          <EditorialCancelButton type="button" onClick={onBack}>
            ← Back
          </EditorialCancelButton>
        ) : (
          <span />
        )}
        <EditorialCancelButton type="button" onClick={onCompleted}>
          Skip for now
        </EditorialCancelButton>
      </div>
```

with a back-only footer (for Settings mode, where `onBack` is provided):

```tsx
      {onBack && (
        <div className="flex items-center justify-start border-t border-border pt-8">
          <EditorialCancelButton type="button" onClick={onBack}>
            ← Back
          </EditorialCancelButton>
        </div>
      )}
```

- [ ] **Step 7: Simplify Built-in tile click to just switchProvider + advance**

In `handleTileClick`, the `BUILT_IN` case currently sets `pickedTile` to show the inline hours form. Change it to call switchProvider directly. Replace the body of `handleTileClick`:

```ts
  function handleTileClick(id: ProviderTile['id']) {
    if (id === 'CALENDLY' || id === 'GOOGLE_CALENDAR' || id === 'SQUARE') {
      oauthMutation.mutate(id);
      return;
    }
    if (id === 'BUILT_IN') {
      switchMutation.mutate('BUILT_IN');
      return;
    }
    // APPLE_CALENDAR / FRESHA use inline forms
    setPickedTile(id);
  }
```

- [ ] **Step 8: Replace the BuiltInConnectWithServices render with direct BuiltInConnectForm**

The `pickedTile === 'BUILT_IN'` conditional used to render `BuiltInConnectWithServices`. Remove it entirely since Built-in now advances directly via switchMutation. Delete:

```tsx
      {pickedTile === 'BUILT_IN' && (
        <BuiltInConnectWithServices
          onCompleted={() => {
            void queryClient.invalidateQueries({ queryKey: ['booking-status'] });
            void queryClient.invalidateQueries({ queryKey: ['salon', 'me'] });
            void queryClient.invalidateQueries({ queryKey: ['salon'] });
            onCompleted();
          }}
          onCancel={() => setPickedTile(null)}
        />
      )}
```

- [ ] **Step 9: Remove unused imports**

Remove `EditorialCancelButton` from the imports if it's no longer used (only was used in the footer and Smart Import). Remove the `useState` import for `pickedTile` only if `pickedTile` is still needed for Apple/Fresha — check carefully. Remove the `Loader2` import from `lucide-react` if no longer referenced. Remove unused `EditorialTextarea`, `EditorialInput`, `EditorialField` imports if they were only used by SmartImportForm/BuiltInConnect.

Check each import — only remove what's no longer referenced in the file.

- [ ] **Step 10: Verify types compile**

Run: `pnpm --filter @receptionist/web check-types`
Expected: Type errors only from the missing `SetupStep` (expected). No other errors.

- [ ] **Step 11: Commit**

```bash
git add apps/web/src/components/onboarding/steps/booking-provider-step.tsx
git commit -m "refactor(onboarding): simplify Booking step — remove Smart Import, skip, inline forms

Built-in now advances directly (hours configured in Setup step).
Smart Import will be relocated to Settings in a later task."
```

---

### Task 4: Create the Setup step component

**Files:**
- Create: `apps/web/src/components/onboarding/steps/setup-step.tsx`

- [ ] **Step 1: Create the SetupStep component**

Create `apps/web/src/components/onboarding/steps/setup-step.tsx`:

```tsx
import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import {
  EditorialField,
  EditorialSubmitButton,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import { ServicesCatalog } from '@/components/salon/services-catalog';
import {
  BusinessHoursEditor,
  DEFAULT_BUSINESS_HOURS,
  type BusinessHours,
} from './business-hours-editor';
import { salonApi, bookingApi } from '@/lib/api-client';

/*
 * SetupStep — onboarding step 2 (after Booking).
 *
 * Adapts to the active provider:
 *   - Built-in: business hours editor + services catalog
 *   - External: services catalog only (with import button for Calendly/Square)
 *
 * Gates:
 *   - Must have >= 1 active service to advance
 *   - Built-in also requires usable business hours
 */

interface SetupStepProps {
  salonId: string;
  onNext: () => void;
}

export function SetupStep({ salonId, onNext }: SetupStepProps) {
  const queryClient = useQueryClient();
  const [showMinWarning, setShowMinWarning] = useState(false);
  const [hours, setHours] = useState<BusinessHours>(DEFAULT_BUSINESS_HOURS);

  const { data: salon, isLoading: salonLoading } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const { data: status, isLoading: statusLoading } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
  });

  const isBuiltIn = status?.activeProvider === 'BUILT_IN';
  const services = salon?.services ?? [];

  // Prefill hours from the salon row if already set
  useEffect(() => {
    const saved = salon?.businessHours as BusinessHours | null | undefined;
    if (saved && Object.keys(saved).length > 0) {
      setHours(saved);
    }
  }, [salon?.businessHours]);

  const hoursMutation = useMutation({
    mutationFn: () => salonApi.updateSalon(salonId, { businessHours: hours }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
    },
  });

  function hasUsableHours(): boolean {
    return Object.values(hours).some((day) => day.open);
  }

  function handleContinue() {
    if (services.length === 0) {
      setShowMinWarning(true);
      return;
    }
    if (isBuiltIn && !hasUsableHours()) {
      setShowMinWarning(true);
      return;
    }
    setShowMinWarning(false);

    if (isBuiltIn) {
      // Save hours before advancing
      hoursMutation.mutate(undefined, { onSuccess: () => onNext() });
    } else {
      onNext();
    }
  }

  const isLoading = salonLoading || statusLoading;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
      </div>
    );
  }

  return (
    <div className="space-y-10">
      <header className="space-y-3">
        <h2
          className="font-display text-[28px] font-light leading-tight tracking-[-0.02em] text-foreground"
          style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
        >
          {isBuiltIn ? 'Hours & services' : 'Add your services'}
        </h2>
        <div className="h-px w-8 bg-accent" />
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {isBuiltIn
            ? 'Set your working hours and add the services your receptionist will offer.'
            : 'Add the services your receptionist will offer on your behalf.'}
        </p>
      </header>

      {/* Business hours — Built-in only */}
      {isBuiltIn && (
        <div className="space-y-4">
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            Working hours
          </p>
          <EditorialField label="Weekly hours">
            <BusinessHoursEditor value={hours} onChange={setHours} />
          </EditorialField>
        </div>
      )}

      {/* Services catalog — all providers */}
      <div className="space-y-4">
        {isBuiltIn && (
          <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
            Services
          </p>
        )}
        <ServicesCatalog salonId={salonId} />
      </div>

      {showMinWarning && (
        <EditorialFormError>
          {isBuiltIn && !hasUsableHours()
            ? 'Set at least one open day and add at least one service before continuing.'
            : 'Please add at least one service before continuing.'}
        </EditorialFormError>
      )}

      <div className="flex items-center justify-end border-t border-border pt-8">
        <EditorialSubmitButton
          type="button"
          onClick={handleContinue}
          loading={hoursMutation.isPending}
          loadingText="Saving"
        >
          Continue
        </EditorialSubmitButton>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Verify types compile**

Run: `pnpm --filter @receptionist/web check-types`
Expected: No type errors. All imports resolve.

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/components/onboarding/steps/setup-step.tsx
git commit -m "feat(onboarding): add Setup step — services + conditional business hours

Built-in provider shows hours editor above the services catalog.
External providers show just the services catalog.
Must have >= 1 service (and usable hours for Built-in) to advance."
```

---

### Task 5: Extract SmartImportForm to its own file

**Files:**
- Create: `apps/web/src/components/salon/smart-import-form.tsx`
- Modify: `apps/web/src/components/onboarding/steps/booking-provider-step.tsx` (remove dead code if SmartImportForm was already deleted in Task 3)

- [ ] **Step 1: Create the extracted SmartImportForm component**

Create `apps/web/src/components/salon/smart-import-form.tsx`. This is the `SmartImportForm` that was deleted from `booking-provider-step.tsx` in Task 3, now as a standalone export:

```tsx
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import {
  EditorialField,
  EditorialInput,
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialTextarea,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import { bookingApi } from '@/lib/api-client';

/*
 * SmartImportForm — AI-powered data migration from unsupported booking
 * systems. Supports CSV upload or pasted text. Lives in Settings → Booking
 * tab as a standalone data migration tool.
 *
 * Flow:
 *   1. User pastes text or uploads CSV
 *   2. Backend sends to Claude Haiku for extraction
 *   3. Preview shows extracted booking count
 *   4. User confirms → records written to customers + bookings tables
 */

interface SmartImportFormProps {
  onSuccess: () => void;
  onCancel: () => void;
}

export function SmartImportForm({ onSuccess, onCancel }: SmartImportFormProps) {
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [source, setSource] = useState<'SMART_IMPORT_CSV' | 'SMART_IMPORT_PASTE'>(
    'SMART_IMPORT_PASTE',
  );
  const [jobId, setJobId] = useState<string | null>(null);

  const uploadMutation = useMutation({
    mutationFn: () => bookingApi.smartImportUpload({ source, rawText: text }),
    onSuccess: (job) => setJobId(job.jobId),
  });

  // Poll for the staged preview
  const { data: job } = useQuery({
    queryKey: ['smart-import', jobId],
    queryFn: () => (jobId ? bookingApi.smartImportJob(jobId) : null),
    enabled: !!jobId,
    refetchInterval: (q) => {
      const status = (q.state.data as { status?: string } | null)?.status;
      return status === 'AWAITING_PREVIEW' || status === 'COMPLETED' || status === 'FAILED'
        ? false
        : 2000;
    },
  });

  const commitMutation = useMutation({
    mutationFn: () => (jobId ? bookingApi.smartImportCommit(jobId) : Promise.reject()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      onSuccess();
    },
  });

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setText(String(reader.result ?? ''));
      setSource('SMART_IMPORT_CSV');
    };
    reader.readAsText(file);
  }

  const previewBookings = (job?.preview as { bookings?: unknown[] } | null)?.bookings ?? [];

  return (
    <div className="space-y-6">
      {!jobId && (
        <>
          <EditorialField label="CSV file" htmlFor="csv-file" optional>
            <input
              id="csv-file"
              type="file"
              accept=".csv,text/csv,text/plain"
              onChange={handleFileChange}
              className="block text-[12px] text-muted-foreground file:mr-4 file:border-0 file:bg-transparent file:text-[10px] file:font-medium file:uppercase file:tracking-[0.22em] file:text-foreground hover:file:text-accent"
            />
          </EditorialField>
          <EditorialField label="Or paste appointments" htmlFor="paste">
            <EditorialTextarea
              id="paste"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setSource('SMART_IMPORT_PASTE');
              }}
              placeholder="Sarah Smith, haircut, Thursday 2pm, sarah@example.com&#10;..."
              rows={6}
            />
          </EditorialField>
          {uploadMutation.isError && (
            <EditorialFormError>Upload failed — please try again.</EditorialFormError>
          )}
          <div className="flex items-center justify-end gap-6">
            <EditorialCancelButton type="button" onClick={onCancel}>
              Cancel
            </EditorialCancelButton>
            <EditorialSubmitButton
              type="button"
              onClick={() => uploadMutation.mutate()}
              loading={uploadMutation.isPending}
              loadingText="Uploading"
              disabled={!text.trim()}
            >
              Upload
            </EditorialSubmitButton>
          </div>
        </>
      )}

      {jobId && job && (
        <div className="space-y-4">
          <p className="text-[12px] text-muted-foreground">
            Status:{' '}
            <span className="text-foreground">{job.status.replace('_', ' ').toLowerCase()}</span>
          </p>
          {job.status === 'RUNNING' || job.status === 'PENDING' ? (
            <div className="flex items-center gap-3 text-[12px] text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
              Extracting bookings…
            </div>
          ) : null}
          {job.status === 'AWAITING_PREVIEW' && (
            <>
              <p className="text-[12px] text-foreground">
                Found {previewBookings.length} booking{previewBookings.length !== 1 ? 's' : ''}.
                Review and confirm below.
              </p>
              <p className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
                By committing you consent to importing these records into your Customer + Booking
                tables.
              </p>
              <div className="flex items-center justify-end gap-6">
                <EditorialCancelButton type="button" onClick={onCancel}>
                  Discard
                </EditorialCancelButton>
                <EditorialSubmitButton
                  type="button"
                  onClick={() => commitMutation.mutate()}
                  loading={commitMutation.isPending}
                  loadingText="Importing"
                >
                  Import {previewBookings.length}
                </EditorialSubmitButton>
              </div>
            </>
          )}
          {job.status === 'FAILED' && (
            <EditorialFormError>{job.errorMessage ?? 'Import failed'}</EditorialFormError>
          )}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 2: Verify types compile**

Run: `pnpm --filter @receptionist/web check-types`
Expected: No type errors.

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/components/salon/smart-import-form.tsx
git commit -m "refactor(salon): extract SmartImportForm into standalone component

Moved from booking-provider-step.tsx for reuse in Settings → Booking tab."
```

---

### Task 6: Add Smart Import section to Settings → Booking tab

**Files:**
- Modify: `apps/web/src/pages/dashboard/settings.tsx`

- [ ] **Step 1: Import SmartImportForm**

Add to the imports in `apps/web/src/pages/dashboard/settings.tsx`:

```ts
import { SmartImportForm } from '@/components/salon/smart-import-form';
```

Also add `useState` to the React import if not already present.

- [ ] **Step 2: Add Smart Import state**

Inside `SettingsPage`, add state for the collapsible section:

```ts
const [smartImportOpen, setSmartImportOpen] = useState(false);
```

- [ ] **Step 3: Add the Smart Import section to the Booking tab**

In the Booking `TabsContent`, after `<BookingProviderPanel tz={salon?.timezone} />`, add:

```tsx
          {/* Smart Import — data migration tool */}
          <div className="space-y-4 border-t border-border pt-10">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-[14px] font-medium text-foreground">Import historical data</p>
                <p className="text-[12px] text-muted-foreground">
                  Import bookings and customers from a CSV export or pasted text. Works with any
                  booking system.
                </p>
              </div>
              {!smartImportOpen && (
                <button
                  type="button"
                  onClick={() => setSmartImportOpen(true)}
                  className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:text-foreground"
                >
                  Import →
                </button>
              )}
            </div>
            {smartImportOpen && (
              <SmartImportForm
                onSuccess={() => {
                  setSmartImportOpen(false);
                  toast({ message: 'Data imported successfully.' });
                }}
                onCancel={() => setSmartImportOpen(false)}
              />
            )}
          </div>
```

- [ ] **Step 4: Verify types compile**

Run: `pnpm --filter @receptionist/web check-types`
Expected: No type errors.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/pages/dashboard/settings.tsx
git commit -m "feat(settings): add Smart Import section to Booking tab

Collapsible data migration tool for importing bookings + customers
from CSV or pasted text. Available regardless of active provider."
```

---

### Task 7: Clean up unused ServicesStep file

**Files:**
- Delete: `apps/web/src/components/onboarding/steps/services-step.tsx` (if no longer imported anywhere)

- [ ] **Step 1: Check if ServicesStep is imported anywhere**

Run: `grep -r "ServicesStep\|services-step" apps/web/src/ --include='*.ts' --include='*.tsx'`

If it's only defined in `services-step.tsx` and not imported anywhere, delete it. If it's imported somewhere, leave it.

- [ ] **Step 2: Delete if unused**

```bash
rm apps/web/src/components/onboarding/steps/services-step.tsx
```

- [ ] **Step 3: Also check if BuiltInConnectForm export is still needed**

Run: `grep -r "BuiltInConnectForm" apps/web/src/ --include='*.ts' --include='*.tsx'`

The `BuiltInConnectForm` is exported from `booking-provider-step.tsx` and imported by `booking-provider-panel.tsx` (Settings). If it's still used in Settings, leave it. If only used by the deleted `BuiltInConnectWithServices`, remove the export.

- [ ] **Step 4: Verify the build**

Run: `pnpm --filter @receptionist/web check-types`
Expected: No type errors.

- [ ] **Step 5: Commit**

```bash
git add -A apps/web/src/components/onboarding/steps/
git commit -m "chore(onboarding): remove unused ServicesStep

Replaced by SetupStep which combines services + conditional business hours."
```

---

### Task 8: Manual QA verification

- [ ] **Step 1: Reset onboarding to step 0 for a test user**

```bash
cd services/api && node -e "
const { JwtService } = require(require.resolve('@nestjs/jwt'));
const jwt = new JwtService({ secret: process.env.JWT_SECRET || 'dev-secret-key-for-local-testing-only-change-in-prod' });
console.log(jwt.sign({ sub: '<USER_ID>' }, { expiresIn: '1h' }));
"
```

Then:

```bash
curl -s -X PUT http://localhost:4730/api/onboarding \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"currentStep": 0, "completedSteps": []}'
```

- [ ] **Step 2: Verify the 5-step stepper renders**

Navigate to `/onboarding`. Confirm 5 dots: Profile, Booking, Setup, Voice, Review.

- [ ] **Step 3: Test Built-in flow**

1. Complete Profile step
2. On Booking step, click "Built-in scheduler" → should advance to Setup
3. Setup step should show working hours editor + services catalog
4. Try clicking Continue with no services → should show warning
5. Add a service + set hours → Continue should advance to Voice

- [ ] **Step 4: Test external provider flow**

1. Reset onboarding to step 1
2. Click an OAuth provider (e.g., Calendly) → redirects to OAuth
3. After callback, should land on Setup step (not Voice)
4. Setup step should show just the services catalog (no hours editor)
5. For Calendly/Square: "Import from provider" button should appear

- [ ] **Step 5: Verify Smart Import in Settings**

1. Navigate to Settings → Booking tab
2. "Import historical data" section should be visible below the provider panel
3. Click "Import →" → SmartImportForm should expand
4. Cancel should collapse it

- [ ] **Step 6: Verify Smart Import is gone from onboarding**

1. On the Booking step, confirm there's no "Use a different system" link
2. Confirm there's no "Skip for now" button
