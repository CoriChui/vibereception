import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { resetPassword } = vi.hoisted(() => ({
  resetPassword: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/api-client', () => ({ authApi: { resetPassword } }));

import ResetPasswordPage from '../reset-password';

describe('ResetPasswordPage', () => {
  beforeEach(() => resetPassword.mockClear());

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

  it('shows the invalid/expired state and hides the password input when no token is present', () => {
    render(
      <MemoryRouter initialEntries={['/reset-password']}>
        <ResetPasswordPage />
      </MemoryRouter>,
    );
    expect(screen.getByText(/invalid|expired/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/new password/i)).toBeNull();
  });
});
