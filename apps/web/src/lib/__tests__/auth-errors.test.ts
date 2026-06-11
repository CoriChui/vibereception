import { describe, it, expect } from 'vitest';
import { friendlyAuthError } from '../auth-errors';
import { ApiClientError } from '../api-client';

const apiErr = (code: string) =>
  new ApiClientError(401, { errors: [{ code, message: code }] });

describe('friendlyAuthError', () => {
  it('maps invalid credentials by structured code', () => {
    expect(friendlyAuthError(apiErr('AUTH.INVALID_CREDENTIALS'))).toBe(
      'Invalid email or password.',
    );
  });

  it('maps email-already-exists', () => {
    expect(friendlyAuthError(apiErr('AUTH.EMAIL_ALREADY_EXISTS'))).toMatch(/already exists/i);
  });

  it('distinguishes expired vs invalid reset tokens', () => {
    expect(friendlyAuthError(apiErr('AUTH.RESET_TOKEN_EXPIRED'))).toMatch(/expired/i);
    expect(friendlyAuthError(apiErr('AUTH.RESET_TOKEN_INVALID'))).toMatch(/invalid/i);
  });

  it('falls back to the code when carried only in the message string', () => {
    expect(friendlyAuthError(new Error('AUTH.INVALID_CREDENTIALS'))).toBe(
      'Invalid email or password.',
    );
  });

  it('uses the provided fallback for unknown/network errors (never leaks a raw code)', () => {
    expect(friendlyAuthError(new Error('Failed to fetch'), 'Invalid email or password.')).toBe(
      'Invalid email or password.',
    );
    expect(friendlyAuthError(apiErr('SOME.UNKNOWN_CODE'))).toBe(
      'Something went wrong. Please try again.',
    );
  });
});
