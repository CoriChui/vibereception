import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { forgotPassword } = vi.hoisted(() => ({
  forgotPassword: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/api-client', () => ({ authApi: { forgotPassword } }));

import ForgotPasswordPage from '../forgot-password';

describe('ForgotPasswordPage', () => {
  beforeEach(() => forgotPassword.mockClear());
  it('submits email and shows a neutral confirmation', async () => {
    render(
      <MemoryRouter>
        <ForgotPasswordPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send|reset/i }));
    await waitFor(() => expect(forgotPassword).toHaveBeenCalledWith('a@b.com'));
    await waitFor(() => expect(screen.getByText(/if an account exists/i)).toBeInTheDocument());
  });
});
