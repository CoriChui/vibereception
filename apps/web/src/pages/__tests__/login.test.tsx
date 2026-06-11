import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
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

describe('LoginPage email/password', () => {
  it('submits email + password via loginWithEmail and navigates to dashboard', async () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: /^(log in|sign in)$/i }));
    await waitFor(() => expect(loginWithEmail).toHaveBeenCalledWith('a@b.com', 'password123'));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/dashboard', { replace: true }));
  });

  it('links to the signup page for registration', () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /create an account/i })).toHaveAttribute(
      'href',
      '/signup',
    );
  });
});
