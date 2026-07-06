/**
 * Maps backend auth error codes to human-friendly, localized messages.
 *
 * The API returns errors as `{ errors: [{ code, message }] }` where, for auth
 * failures, the message is the bare code (e.g. "AUTH.INVALID_CREDENTIALS").
 * `ApiClientError.message` therefore carries that raw code, which must never be
 * shown to a user. This helper translates known codes (matched against the
 * structured `apiError.errors[0].code` when available, falling back to the
 * message string) into friendly copy via i18next, with a safe generic fallback.
 */
import i18n from '@/lib/i18n';
import { ApiClientError } from './api-client';

/** Backend error code → fully-qualified key in the `errors` i18n namespace. */
const CODE_TO_KEY = {
  'AUTH.INVALID_CREDENTIALS': 'errors:auth.invalidCredentials',
  'AUTH.EMAIL_ALREADY_EXISTS': 'errors:auth.emailAlreadyExists',
  'AUTH.RESET_TOKEN_EXPIRED': 'errors:auth.resetTokenExpired',
  'AUTH.RESET_TOKEN_INVALID': 'errors:auth.resetTokenInvalid',
  'AUTH.GOOGLE_AUTH_FAILED': 'errors:auth.googleAuthFailed',
} as const;

type KnownCode = keyof typeof CODE_TO_KEY;

function isKnownCode(code: string): code is KnownCode {
  return code in CODE_TO_KEY;
}

/** Resolve the error code from an unknown thrown value, if present. */
function codeOf(err: unknown): string | undefined {
  if (err instanceof ApiClientError) {
    const code = err.apiError.errors?.[0]?.code;
    if (code) return code;
  }
  // Fallback: the message often equals the code for auth failures.
  if (err instanceof Error) {
    const match = Object.keys(CODE_TO_KEY).find((c) => err.message.includes(c));
    if (match) return match;
  }
  return undefined;
}

/**
 * Friendly, localized message for an auth-related error. `fallback` is used when
 * the error isn't a known auth code (e.g. a network failure).
 */
export function friendlyAuthError(err: unknown, fallback?: string): string {
  const code = codeOf(err);
  if (code && isKnownCode(code)) return i18n.t(CODE_TO_KEY[code]);
  return fallback ?? i18n.t('errors:generic');
}
