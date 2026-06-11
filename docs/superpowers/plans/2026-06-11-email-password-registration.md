# Email/Password Registration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface the already-built email/password auth in the signup/login UI, add forgot/reset-password pages, and add a dashboard "Connect Instagram to go live" banner so users who sign up without Instagram can connect it after onboarding.

**Architecture:** Frontend-only. Every backend endpoint and the session-handling already exist — `useAuth()` exposes `register(email, password, name?)` and `loginWithEmail(email, password)` (both set the session); `authApi.forgotPassword/resetPassword` exist; the authenticated Instagram-connect flow (`instagramApi.getInstagramAuthUrl/getInstagramStatus`) is already used in Settings. This plan only adds React UI that calls them.

**Tech Stack:** Vite + React 19 + React Router 7 + TanStack Query + Tailwind 3 + shadcn/ui (editorial dark theme). Tests: Vitest + Testing Library. No backend changes.

---

## Reuse map (do NOT rebuild)

- `useAuth()` (`apps/web/src/lib/auth-context.tsx`): `register(email, password, name?) → Promise<{metaEventId}>` (sets user), `loginWithEmail(email, password) → Promise<{metaEventId}>` (sets user), plus `isAuthenticated`, `isLoading`.
- `authApi` (`apps/web/src/lib/api-client.ts`): `forgotPassword(email)`, `resetPassword(token, password)`, `register`, `login`.
- `instagramApi` (`apps/web/src/lib/api-client.ts`): `getInstagramAuthUrl(salonId) → {url}`, `getInstagramStatus(salonId)`, `disconnectInstagram(salonId)`.
- `salonApi.getSalon()` returns the current user's salon (404s if none).
- Backend `RegisterDto`: password `MinLength(8) MaxLength(128)`, email `IsEmail`, name optional `MaxLength(100)`. Mirror these client-side.
- Backend error codes: duplicate email → `AUTH.EMAIL_ALREADY_EXISTS`; bad login → `AUTH.INVALID_CREDENTIALS` (surfaced via `ApiClientError`; check `apps/web/src/lib/api-client.ts` for the error shape — `ApiClientError` carries the `errors[]`).
- Existing pages `login.tsx` / `signup.tsx` use plain `useState` + `useNavigate` + `useAuth` (NOT react-hook-form). Match that style for the new forms.

## File structure

```
apps/web/src/pages/login.tsx            # MODIFY: add email/password form
apps/web/src/pages/signup.tsx           # MODIFY: add name/email/password form
apps/web/src/pages/forgot-password.tsx  # CREATE
apps/web/src/pages/reset-password.tsx   # CREATE
apps/web/src/routes.tsx                 # MODIFY: register the two new routes
apps/web/src/components/onboarding/steps/salon-profile-step.tsx  # MODIFY: tolerate no-IG (manual entry)
apps/web/src/components/dashboard/connect-instagram-banner.tsx   # CREATE
apps/web/src/pages/dashboard/<home>.tsx # MODIFY: render the banner
apps/web/src/pages/__tests__/ or co-located __tests__  # tests (match where the repo keeps FE tests)
```

Before Task 1, run `find apps/web/src -name "*.test.tsx" | head` and open one to copy the exact test setup (render wrappers, mocking style, where tests live). Use that location + style for all new tests.

---

## Task 1: Login page — email/password form

**Files:**
- Modify: `apps/web/src/pages/login.tsx`
- Test: co-located test for the login page (match repo convention)

- [ ] **Step 1: Write the failing test**

```tsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const loginWithEmail = vi.fn().mockResolvedValue({ metaEventId: 'x' });
const navigate = vi.fn();
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: false, isLoading: false, loginWithEmail }),
}));
vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

import LoginPage from '../login';

it('submits email + password via loginWithEmail and navigates to dashboard', async () => {
  render(<MemoryRouter><LoginPage /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.com' } });
  fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'password123' } });
  fireEvent.click(screen.getByRole('button', { name: /^(log in|sign in)$/i }));
  await waitFor(() => expect(loginWithEmail).toHaveBeenCalledWith('a@b.com', 'password123'));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('/dashboard', { replace: true }));
});
```

- [ ] **Step 2: Run it — expect FAIL** (no email/password inputs yet)

Run: `pnpm --filter @receptionist/web exec vitest run <login-test-path>`
Expected: FAIL (can't find email input / button).

- [ ] **Step 3: Implement the form in `login.tsx`**

Add to the existing component (keep "Continue with Instagram"). Use existing UI primitives (`Input`, `Button` from `@/components/ui/`). Add state + handler:

```tsx
const { loginWithEmail } = useAuth(); // add to the existing useAuth() destructure
const [email, setEmail] = useState('');
const [password, setPassword] = useState('');
const [submitting, setSubmitting] = useState(false);
const [formError, setFormError] = useState<string | null>(null);

async function handleEmailLogin(e: React.FormEvent) {
  e.preventDefault();
  setFormError(null);
  setSubmitting(true);
  try {
    await loginWithEmail(email.trim(), password);
    navigate('/dashboard', { replace: true });
  } catch (err) {
    setFormError(err instanceof Error ? err.message : 'Invalid email or password.');
  } finally {
    setSubmitting(false);
  }
}
```

JSX (place above or below the Instagram button, with a divider): a `<form onSubmit={handleEmailLogin}>` containing labelled email + password `<Input>`s (`<label htmlFor>` so `getByLabelText` works), a submit `<Button>` reading "Log in" (disabled while `submitting`), `formError` in a `role="alert"` element, and a `<Link to="/forgot-password">Forgot password?</Link>`. Match the page's editorial styling.

- [ ] **Step 4: Run it — expect PASS**

Run: `pnpm --filter @receptionist/web exec vitest run <login-test-path>`

- [ ] **Step 5: Typecheck + commit**

Run: `pnpm --filter @receptionist/web run check-types` (0 errors)
```bash
git add apps/web/src/pages/login.tsx <login-test-path>
git commit -m "feat(auth): email/password form on login page"
```

---

## Task 2: Signup page — name/email/password form

**Files:**
- Modify: `apps/web/src/pages/signup.tsx`
- Test: co-located signup page test

- [ ] **Step 1: Write the failing test**

```tsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const register = vi.fn().mockResolvedValue({ metaEventId: 'x' });
const navigate = vi.fn();
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: false, isLoading: false, register }),
}));
vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

import SignupPage from '../signup';

it('registers and navigates to onboarding', async () => {
  render(<MemoryRouter><SignupPage /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'Jane' } });
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.com' } });
  fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'password123' } });
  fireEvent.click(screen.getByRole('button', { name: /(create account|sign up)/i }));
  await waitFor(() => expect(register).toHaveBeenCalledWith('a@b.com', 'password123', 'Jane'));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('/onboarding', { replace: true }));
});

it('blocks submit when password is under 8 chars', async () => {
  render(<MemoryRouter><SignupPage /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.com' } });
  fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'short' } });
  fireEvent.click(screen.getByRole('button', { name: /(create account|sign up)/i }));
  await waitFor(() => expect(screen.getByText(/at least 8/i)).toBeInTheDocument());
  expect(register).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run it — expect FAIL**

Run: `pnpm --filter @receptionist/web exec vitest run <signup-test-path>`

- [ ] **Step 3: Implement the form in `signup.tsx`**

```tsx
const { register } = useAuth(); // add to existing useAuth() destructure
const [name, setName] = useState('');
const [email, setEmail] = useState('');
const [password, setPassword] = useState('');
const [submitting, setSubmitting] = useState(false);
const [formError, setFormError] = useState<string | null>(null);

async function handleRegister(e: React.FormEvent) {
  e.preventDefault();
  setFormError(null);
  if (password.length < 8) {
    setFormError('Password must be at least 8 characters.');
    return;
  }
  setSubmitting(true);
  try {
    await register(email.trim(), password, name.trim() || undefined);
    navigate('/onboarding', { replace: true });
  } catch (err) {
    setFormError(
      err instanceof Error && /exist/i.test(err.message)
        ? 'An account with this email already exists — log in instead.'
        : err instanceof Error ? err.message : 'Could not create account.',
    );
  } finally {
    setSubmitting(false);
  }
}
```

JSX: a `<form onSubmit={handleRegister}>` with labelled name (optional), email, password `<Input>`s, a "Create account" submit `<Button>` (disabled while submitting), `formError` in `role="alert"`, and keep the existing "Continue with Instagram" as an alternative with a divider. Password input `type="password"`, helper text "At least 8 characters."

- [ ] **Step 4: Run it — expect PASS (2 tests)**

- [ ] **Step 5: Typecheck + commit**

Run: `pnpm --filter @receptionist/web run check-types`
```bash
git add apps/web/src/pages/signup.tsx <signup-test-path>
git commit -m "feat(auth): email/password form on signup page"
```

---

## Task 3: Forgot-password page

**Files:**
- Create: `apps/web/src/pages/forgot-password.tsx`
- Modify: `apps/web/src/routes.tsx`
- Test: co-located test

- [ ] **Step 1: Write the failing test**

```tsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const forgotPassword = vi.fn().mockResolvedValue(null);
vi.mock('@/lib/api-client', () => ({ authApi: { forgotPassword } }));

import ForgotPasswordPage from '../forgot-password';

it('submits email and shows a confirmation message', async () => {
  render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.com' } });
  fireEvent.click(screen.getByRole('button', { name: /send|reset/i }));
  await waitFor(() => expect(forgotPassword).toHaveBeenCalledWith('a@b.com'));
  await waitFor(() => expect(screen.getByText(/if an account exists/i)).toBeInTheDocument());
});
```

- [ ] **Step 2: Run it — expect FAIL** (module missing)

- [ ] **Step 3: Implement `forgot-password.tsx`**

Default-export a page component: email `<Input>` + "Send reset link" `<Button>`; on submit call `authApi.forgotPassword(email.trim())`, then render a neutral confirmation "If an account exists for that email, we sent a reset link." (Do NOT reveal whether the account exists.) Include a `<Link to="/login">Back to log in</Link>`. Match the editorial auth-page styling (reuse the structure from `login.tsx`).

- [ ] **Step 4: Register the route in `routes.tsx`**

Add `import ForgotPasswordPage from '@/pages/forgot-password';` and a public `<Route path="/forgot-password" element={<ForgotPasswordPage />} />` alongside the existing `/login` and `/signup` routes (these are unauthenticated — match how `/login` is registered, not behind the auth gate).

- [ ] **Step 5: Run it — expect PASS; typecheck; commit**

Run: `pnpm --filter @receptionist/web exec vitest run <forgot-test-path>` then `pnpm --filter @receptionist/web run check-types`
```bash
git add apps/web/src/pages/forgot-password.tsx apps/web/src/routes.tsx <forgot-test-path>
git commit -m "feat(auth): forgot-password page"
```

---

## Task 4: Reset-password page

**Files:**
- Create: `apps/web/src/pages/reset-password.tsx`
- Modify: `apps/web/src/routes.tsx`
- Test: co-located test

- [ ] **Step 1: Write the failing test**

```tsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const resetPassword = vi.fn().mockResolvedValue(null);
vi.mock('@/lib/api-client', () => ({ authApi: { resetPassword } }));

import ResetPasswordPage from '../reset-password';

it('reads the token from the URL and resets the password', async () => {
  render(
    <MemoryRouter initialEntries={['/reset-password?token=abc123']}>
      <ResetPasswordPage />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText(/new password/i), { target: { value: 'password123' } });
  fireEvent.click(screen.getByRole('button', { name: /reset|set password/i }));
  await waitFor(() => expect(resetPassword).toHaveBeenCalledWith('abc123', 'password123'));
  await waitFor(() => expect(screen.getByText(/password (reset|updated)/i)).toBeInTheDocument());
});
```

- [ ] **Step 2: Run it — expect FAIL** (module missing)

- [ ] **Step 3: Implement `reset-password.tsx`**

Read the token via `const [searchParams] = useSearchParams(); const token = searchParams.get('token') ?? '';`. Render a "New password" `<Input type="password">` (min-8 client check, mirror Task 2's rule), a "Reset password" `<Button>`. On submit call `authApi.resetPassword(token, password)`; on success show "Password updated — you can now log in" + a `<Link to="/login">`. On error (invalid/expired token) show a clear message + a `<Link to="/forgot-password">request a new link</Link>`. If `token` is empty, show the invalid-token state immediately.

- [ ] **Step 4: Register the route in `routes.tsx`**

Add `import ResetPasswordPage from '@/pages/reset-password';` and a public `<Route path="/reset-password" element={<ResetPasswordPage />} />`.

- [ ] **Step 5: Run it — expect PASS; typecheck; commit**

```bash
git add apps/web/src/pages/reset-password.tsx apps/web/src/routes.tsx <reset-test-path>
git commit -m "feat(auth): reset-password page"
```

---

## Task 5: Salon-profile-step tolerates no Instagram connection

**Files:**
- Modify: `apps/web/src/components/onboarding/steps/salon-profile-step.tsx`
- Test: co-located test (or extend an existing one)

The step calls `instagramApi.extractProfile()` to auto-fill from a connected IG. For email/password users with no connection, this call will fail — it must NOT block manual entry.

- [ ] **Step 1: Read the current behavior**

Open `salon-profile-step.tsx`. Find the `extractMutation` (`instagramApi.extractProfile()`) and how its result/error is handled. Determine: does an `extractProfile` failure surface a blocking error, or is it already best-effort? (It runs in a `useEffect` on mount per the earlier read.)

- [ ] **Step 2: Write a failing test asserting manual entry works when extract fails**

```tsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/lib/api-client', () => ({
  apiClient: vi.fn(),
  salonApi: { getSalon: vi.fn().mockRejectedValue(new Error('404')), createSalon: vi.fn().mockResolvedValue({ id: 's1' }) },
  instagramApi: { extractProfile: vi.fn().mockRejectedValue(new Error('no instagram connection')) },
  ApiClientError: class extends Error {},
}));

import { SalonProfileStep } from '../salon-profile-step';

it('lets the founder fill the salon name manually when no Instagram is connected', async () => {
  render(<SalonProfileStep /* pass the props the component requires */ />);
  // extractProfile rejected — the form must still be usable, no blocking error screen
  const nameInput = await screen.findByLabelText(/salon name|business name/i);
  fireEvent.change(nameInput, { target: { value: 'Glow Studio' } });
  expect((nameInput as HTMLInputElement).value).toBe('Glow Studio');
});
```

Adjust the mock + props to the component's real shape (read it first; it may need a QueryClient wrapper and specific props — copy the pattern from a sibling onboarding-step test if one exists, or from how other components mock TanStack Query).

- [ ] **Step 3: Run it — expect FAIL only if the component currently blocks on extract failure.** If it already passes, the component is already tolerant — record that and skip to Step 5 (commit just the test as a regression guard).

- [ ] **Step 4: If needed, make `extractProfile` best-effort**

Ensure the `extractMutation` error is swallowed (logged, not thrown to the UI) and the form fields remain editable with empty defaults. Do not auto-fill on error. Keep the auto-fill-on-success path unchanged.

- [ ] **Step 5: Run it — expect PASS; typecheck; commit**

```bash
git add apps/web/src/components/onboarding/steps/salon-profile-step.tsx <test-path>
git commit -m "feat(auth): salon profile step tolerates missing Instagram connection"
```

---

## Task 6: Dashboard "Connect Instagram to go live" banner

**Files:**
- Create: `apps/web/src/components/dashboard/connect-instagram-banner.tsx`
- Modify: the dashboard home page (find it: `grep -rln "dashboard" apps/web/src/pages/dashboard | head`; the home/overview page is where the banner renders)
- Test: co-located test

- [ ] **Step 1: Determine the salonId + IG status source**

Read how `settings.tsx` gets IG status (it queries `connected` + `connection.instagramUsername`). Reuse the same query/hook. The banner needs the salonId (from `salonApi.getSalon()`).

- [ ] **Step 2: Write the failing test**

```tsx
import { render, screen, fireEvent } from '@testing-library/react';

const getInstagramAuthUrl = vi.fn().mockResolvedValue({ url: 'https://oauth' });
vi.mock('@/lib/hooks/use-instagram-status', () => ({
  useInstagramStatus: () => ({ data: { connected: false, salonId: 's1' } }),
}));
vi.mock('@/lib/api-client', () => ({ instagramApi: { getInstagramAuthUrl } }));

import { ConnectInstagramBanner } from '../connect-instagram-banner';

it('shows when not connected and starts the connect flow', async () => {
  // jsdom doesn't implement navigation; stub it
  const assign = vi.fn();
  Object.defineProperty(window, 'location', { value: { href: '', assign }, writable: true });
  render(<ConnectInstagramBanner />);
  expect(screen.getByText(/connect instagram/i)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /connect/i }));
  expect(getInstagramAuthUrl).toHaveBeenCalledWith('s1');
});

it('renders nothing when already connected', () => {
  vi.doMock('@/lib/hooks/use-instagram-status', () => ({
    useInstagramStatus: () => ({ data: { connected: true, salonId: 's1' } }),
  }));
  // re-import under the new mock or assert null render per the repo's pattern
});
```

(Adapt the second case to the repo's re-mock pattern; the key assertion is "nothing renders when connected.")

- [ ] **Step 3: Implement `connect-instagram-banner.tsx`**

A small component: read IG status (reuse settings' query, or extract a `useInstagramStatus` hook if cleaner — match existing hook patterns). If `connected !== false` (i.e. connected or still loading), render `null`. Otherwise render a compact banner (editorial style, mobile-first): headline "Connect Instagram to go live", one line "Your AI receptionist answers Instagram DMs — connect your account to start.", and a "Connect Instagram" `<Button>` whose handler does `const { url } = await instagramApi.getInstagramAuthUrl(salonId); window.location.href = url;`. Disable the button while the request is in flight.

- [ ] **Step 4: Render the banner on the dashboard home**

Import and place `<ConnectInstagramBanner />` at the top of the dashboard home page content (above the existing widgets). It self-hides when connected, so no conditional needed at the call site.

- [ ] **Step 5: Run it — expect PASS; typecheck; commit**

```bash
git add apps/web/src/components/dashboard/connect-instagram-banner.tsx <dashboard-home-path> <test-path> <hook-path-if-created>
git commit -m "feat(auth): dashboard Connect Instagram banner for email/password signups"
```

---

## Task 7: Full verification

- [ ] **Step 1: Web typecheck**

Run: `pnpm --filter @receptionist/web run check-types`
Expected: 0 errors.

- [ ] **Step 2: All new + existing auth/onboarding/dashboard tests**

Run: `pnpm --filter @receptionist/web exec vitest run src/pages src/components/onboarding src/components/dashboard`
Expected: all green.

- [ ] **Step 3: Lint changed files**

Run: `pnpm --filter @receptionist/web exec eslint apps/web/src/pages apps/web/src/components/dashboard apps/web/src/components/onboarding/steps/salon-profile-step.tsx` (adjust paths)
Expected: clean.

- [ ] **Step 4: Manual smoke (dev server)** — `just dev`, then: register a new email/password account → lands in onboarding → step 0 creates the salon → finish wizard → dashboard shows the "Connect Instagram" banner → click → OAuth → returns connected → banner gone. Also: log out → log in with the same credentials; forgot-password → reset via the emailed link.

---

## Notes / guardrails

- **No backend changes.** If you find yourself editing anything under `services/api`, stop — the endpoints already exist; the gap is UI only.
- Match the existing auth-page styling and the `useState`-based form pattern in `login.tsx`/`signup.tsx` (not react-hook-form) for consistency within these files.
- Keep "Continue with Instagram" prominent on both pages — email/password is an addition, not a replacement.
- Client-side password rule is `>= 8` chars to mirror `RegisterDto`'s `@MinLength(8)`.
- The dashboard banner self-hides when connected; don't gate the whole dashboard on IG connection.
</content>
