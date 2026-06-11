/**
 * Maps backend auth error codes to human-friendly messages.
 *
 * The API returns errors as `{ errors: [{ code, message }] }` where, for auth
 * failures, the message is the bare code (e.g. "AUTH.INVALID_CREDENTIALS").
 * `ApiClientError.message` therefore carries that raw code, which must never be
 * shown to a user. This helper translates known codes (matched against the
 * structured `apiError.errors[0].code` when available, falling back to the
 * message string) into friendly copy, with a safe generic fallback.
 */
import { ApiClientError } from './api-client';

const FRIENDLY: Record<string, string> = {
  'AUTH.INVALID_CREDENTIALS': 'Invalid email or password.',
  'AUTH.EMAIL_ALREADY_EXISTS': 'An account with this email already exists — log in instead.',
  'AUTH.RESET_TOKEN_EXPIRED': 'This reset link has expired. Request a new one.',
  'AUTH.RESET_TOKEN_INVALID': 'This reset link is invalid. Request a new one.',
  'AUTH.GOOGLE_AUTH_FAILED': 'Google sign-in failed. Please try again.',
};

/** Resolve the error code from an unknown thrown value, if present. */
function codeOf(err: unknown): string | undefined {
  if (err instanceof ApiClientError) {
    const code = err.apiError.errors?.[0]?.code;
    if (code) return code;
  }
  // Fallback: the message often equals the code for auth failures.
  if (err instanceof Error) {
    const match = Object.keys(FRIENDLY).find((c) => err.message.includes(c));
    if (match) return match;
  }
  return undefined;
}

/**
 * Friendly message for an auth-related error. `fallback` is used when the
 * error isn't a known auth code (e.g. a network failure).
 */
export function friendlyAuthError(
  err: unknown,
  fallback = 'Something went wrong. Please try again.',
): string {
  const code = codeOf(err);
  return (code && FRIENDLY[code]) ?? fallback;
}
