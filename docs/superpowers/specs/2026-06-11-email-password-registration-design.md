# Email/Password Registration — Design

**Date:** 2026-06-11
**Status:** Approved (design); pending implementation plan
**Author:** Konstantin + Claude

## Summary

Surface the already-built email/password authentication in the frontend, and
let users who sign up without Instagram complete onboarding and connect their
Instagram account afterward.

The key finding from exploring the codebase: **almost everything already exists.**
The backend has full email/password auth (`register`, `loginWithEmail`,
`forgot-password`, `reset-password`), the API client has the matching methods,
salon creation already happens in onboarding step 0 for salon-less users, and
the authenticated "connect Instagram to your existing salon" flow is fully built
and already used in Settings. This feature is therefore **frontend-only** — no
backend, schema, or migration changes.

## Background — what already exists (do NOT rebuild)

| Capability | Status | Location |
| --- | --- | --- |
| `POST /auth/register` (bcrypt) | ✅ built | `auth.service.ts register()` |
| `POST /auth/login` | ✅ built | `auth.service.ts loginWithEmail()` |
| `POST /auth/forgot-password` + `/reset-password` | ✅ built | `auth.service.ts`, `PasswordResetToken` table |
| `authApi.register / login / forgotPassword / resetPassword` | ✅ built | `apps/web/src/lib/api-client.ts` |
| Salon creation for salon-less users | ✅ built | `salon-profile-step.tsx` → `salonApi.createSalon` (`POST /salon`); onboarding expects a 404 until step 0 |
| Authenticated "connect Instagram to my salon" | ✅ built | `GET /instagram/auth-url` (JwtAuthGuard), `GET /instagram/status`, `POST /instagram/disconnect`; `instagramApi.getInstagramAuthUrl/getInstagramStatus/disconnectInstagram`; used in `settings.tsx` |

## Decisions (locked during brainstorming)

| Decision | Choice |
| --- | --- |
| Scope | Surface existing backend in the UI — no new backend |
| Email verification | **No** — register logs straight into onboarding (matches current backend behavior); add later if volume justifies |
| Instagram connection for email/password users | **Optional in onboarding + persistent dashboard "Connect Instagram to go live" CTA** (option b). Users can explore Playground first; the CTA is unmissable until connected. |

## What currently differs between the two signup paths

- **Instagram signup** (`signInWithInstagram`): one transaction creates
  **User + Salon + InstagramConnection**. User arrives in onboarding with the
  salon pre-filled (auto-extracted from IG via `instagramApi.extractProfile()`)
  and the channel already connected.
- **Email/password `register()`**: creates **only a User**. No salon, no
  Instagram. Onboarding step 0 creates the salon; Instagram is connected later
  via the persistent CTA.

## Components (all frontend)

1. **`signup.tsx`** — add a name + email + password form that calls
   `authApi.register()` and redirects to `/onboarding` on success. Keep
   "Continue with Instagram" as an equal alternative. Client-side validation:
   email format, password minimum length (match the backend's `RegisterDto`).

2. **`login.tsx`** — add an email + password form calling `authApi.login()` →
   dashboard, plus a "Forgot password?" link to the new page. Keep the existing
   "Continue with Instagram" button.

3. **`forgot-password.tsx`** (new page) — email field → `authApi.forgotPassword()`
   → confirmation message ("if an account exists, we sent a reset link").

4. **`reset-password.tsx`** (new page) — reads the `token` from the URL query,
   new-password + confirm fields → `authApi.resetPassword(token, password)` →
   success → redirect to login. Handles invalid/expired token error.

5. **`salon-profile-step.tsx`** — confirm graceful degradation: when no Instagram
   is connected, skip `extractProfile()` (or tolerate its failure) and let the
   founder fill the salon profile manually. The form already supports manual
   entry; this task only ensures the no-IG path doesn't error or block.

6. **Dashboard "Connect Instagram to go live" banner** (new component) — shown
   when `instagramApi.getInstagramStatus()` reports `connected === false`. A
   button calls `instagramApi.getInstagramAuthUrl(salonId)` and redirects to the
   returned OAuth URL (the existing authenticated connect flow). The banner
   disappears automatically once `connected === true`. This is the only
   genuinely new UI surface.

## Data flow

```
register(email, password, name)
  → JWT + user (no salon)
  → /onboarding
      step 0 (Profile): no salon → salonApi.createSalon (POST /salon)
      steps 1–4 (Booking, Setup, Voice, Review) — none require Instagram
  → finish → /dashboard
  → "Connect Instagram to go live" banner (igStatus.connected === false)
  → click → instagramApi.getInstagramAuthUrl(salonId) → OAuth
  → InstagramConnection attached to the salon → banner gone
  → AI answers incoming DMs
```

Login flow: `login(email, password)` → JWT → dashboard (banner shows if IG not
yet connected). Reset flow: forgot → email link → `/reset-password?token=…` →
set new password → login.

## Error handling

- Duplicate email on register → backend `AUTH.EMAIL_ALREADY_EXISTS` → inline
  form error ("An account with this email already exists — log in instead").
- Wrong credentials on login → `AUTH.INVALID_CREDENTIALS` → inline error.
- Invalid/expired reset token → clear message + link back to forgot-password.
- Client-side password rule mirrors the backend minimum so users get immediate
  feedback before submitting.

## Testing

- **Component tests (Vitest + Testing Library), matching existing patterns:**
  - signup form: filling + submit calls `authApi.register` and navigates to
    `/onboarding`; duplicate-email error renders inline.
  - login form: submit calls `authApi.login` and navigates; bad-credentials
    error renders.
  - reset-password page: reads token from URL, submit calls
    `authApi.resetPassword(token, …)`.
  - dashboard banner: renders only when `connected === false`; hidden when
    `connected === true`; button triggers `getInstagramAuthUrl`.
- API client methods are already covered; no new backend tests (no backend
  changes).

## Scope / estimate

**Small — ~1 day, frontend-only.** No backend, schema, or migration changes.
The bulk is form wiring against existing endpoints; the only net-new UI is the
dashboard Instagram-connect banner.

## Out of scope (not now)

- Email verification (deferred; password reset already covers recovery).
- Social logins beyond the existing Google/Instagram.
- Making the Instagram-connect an explicit *required* onboarding step (we chose
  the optional + dashboard-CTA model instead).

## Open questions / risks

- Confirm `RegisterDto` / `LoginDto` validation rules (password min length,
  required fields) so the client-side validation matches exactly — read the DTOs
  during implementation.
- Confirm `salon-profile-step.tsx` truly tolerates a missing Instagram
  connection (extractProfile failure path) — verify and, if it currently assumes
  a connection, add the graceful manual-entry fallback as part of component 5.
- Confirm the dashboard layout has a sensible slot for a persistent banner
  (top of the dashboard home) and that dismissing-on-connect doesn't fight the
  existing layout.
