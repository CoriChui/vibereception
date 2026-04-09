# Onboarding: Add Setup step, relocate Smart Import

**Date:** 2026-04-09
**Status:** Draft

## Problem

The onboarding booking step has two issues:

1. **Smart Import is positioned as a provider alternative** but doesn't set one up. Users who pick "Use a different system" import historical data then advance with no active booking provider. The AI can't check availability or create bookings.
2. **No dedicated step for services.** The Built-in flow bundles hours + services inline within the booking step (`BuiltInConnectWithServices`). External providers skip service setup entirely. Without at least one service, the AI can't offer anything.

## Solution

### New onboarding flow

```
Profile → Booking → Setup → Voice → Review
```

Steps 0–4 (was 0–3). The stepper gains a fifth dot.

| Step | Index | What happens |
|------|-------|-------------|
| Profile | 0 | Salon name, phone, address, timezone (unchanged) |
| Booking | 1 | Pick a provider. Built-in is the default. No skip button. |
| Setup | 2 | Services catalog + working hours (conditional). Must add >= 1 service. |
| Voice | 3 | AI tone configuration (unchanged, was index 2) |
| Review | 4 | Review & activate (unchanged, was index 3) |

### Booking step changes

- Remove the "Use a different system (Vagaro, Booksy...)" Smart Import tile and `SmartImportForm` from `BookingProviderStep`
- Remove the "Skip for now" button — Built-in is the implicit default
- Keep the 6 provider tiles: Calendly, Google Calendar, Square, Apple Calendar, Fresha, Built-in
- On tile click: OAuth providers redirect as before; Built-in calls `switchProvider('BUILT_IN')` directly (no inline hours form — that moves to Setup)
- The `BuiltInConnectWithServices` composite component is no longer needed in this step

**Built-in as default:** There is no skip or continue button — the user must click a tile. Built-in is visually marked as the default (e.g., pre-selected or "recommended" badge). Clicking Built-in calls `switchProvider('BUILT_IN')` and advances. This requires removing the business-hours validation from `switchProvider` (hours are configured in the next step).

### New Setup step (index 2)

A single step with content that adapts to the active provider:

**All providers:**
- Services catalog (`ServicesCatalog` component, already exists)
- For Calendly/Square: show "Import from \<provider\>" button above the manual "Add a service" button (reuses `ImportServicesDialog`)
- For Google/Apple/Fresha/Built-in: manual entry only
- Gate: must have >= 1 active service to advance

**Built-in only:**
- Working hours editor (`BusinessHoursEditor` component, already exists) shown above the services catalog
- Gate: must have usable business hours AND >= 1 service to advance

**Layout:** Two sections stacked vertically. For Built-in: "Set your working hours" section first, then "Add your services" section. For external providers: just the services section. A "Continue" button at the bottom, disabled until gates are met.

### Smart Import relocation

**Remove from onboarding entirely.** Move to Settings → Booking tab as a standalone "Import data" section below the existing `BookingProviderPanel` and `ServicesCatalog`.

**Implementation:**
1. Extract `SmartImportForm` from `booking-provider-step.tsx` into `components/salon/smart-import-form.tsx`
2. Add a collapsible "Import historical data" section in the Settings booking tab
3. Brief description: "Import bookings and customers from a CSV export or pasted text. Works with any booking system."
4. Expands to show `SmartImportForm` on click
5. Available regardless of active provider

### Backend changes

**`switchProvider('BUILT_IN')` validation:** Currently rejects if `businessHours` is not set. This blocks the new flow where the user picks Built-in in step 1 and configures hours in step 2. Two options:

- **Option A:** Remove the validation from `switchProvider`. Rely on the Setup step to enforce hours before advancing. The AI tool layer already handles missing hours gracefully (returns empty availability).
- **Option B:** Add a `skipValidation` flag to the internal service method, used only by the onboarding flow.

**Recommendation:** Option A. The validation was a convenience check, not a safety invariant. The Setup step enforces it via the UI gate, and the AI degrades gracefully if hours are somehow missing.

### Stepper update

`ONBOARDING_STEPS` changes from:
```ts
[{ label: 'Profile' }, { label: 'Booking' }, { label: 'Voice' }, { label: 'Review' }]
```
to:
```ts
[{ label: 'Profile' }, { label: 'Booking' }, { label: 'Setup' }, { label: 'Voice' }, { label: 'Review' }]
```

`ONBOARDING_TOTAL_STEPS` changes from 4 to 5. `ROMAN` array gains `'V'`.

Constants in `onboarding.tsx` update:
```ts
const BOOKING_STEP = 1;
const SETUP_STEP = 2;
const VOICE_STEP = 3;
const REVIEW_STEP = 4;
```

## Files affected

| File | Change |
|------|--------|
| `apps/web/src/components/onboarding/onboarding-stepper.tsx` | Add Setup step, add Roman V |
| `apps/web/src/components/onboarding/steps/booking-provider-step.tsx` | Remove SmartImportForm, remove Skip button, remove BuiltInConnectWithServices, simplify Built-in to just switchProvider |
| `apps/web/src/components/onboarding/steps/setup-step.tsx` | **New file.** Provider-adaptive setup: services + conditional hours |
| `apps/web/src/components/salon/smart-import-form.tsx` | **New file.** Extracted SmartImportForm |
| `apps/web/src/pages/onboarding.tsx` | Add Setup step case, update constants, update total |
| `apps/web/src/pages/dashboard/settings.tsx` | Add Smart Import section to Booking tab |
| `apps/web/src/lib/hooks/use-onboarding.ts` | Update ONBOARDING_TOTAL_STEPS to 5 |
| `services/api/src/modules/booking/booking.service.ts` | Remove business-hours validation from switchProvider |

## Out of scope

- Working hours as a guardrail for external providers (nice-to-have, not blocking)
- Smart Import for XLSX/PDF/image sources (deferred per existing HANDOFF.md)
- Import job history view in Settings
