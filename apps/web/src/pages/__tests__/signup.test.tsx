import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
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

describe('SignupPage email/password', () => {
  beforeEach(() => {
    register.mockClear();
    navigate.mockClear();
  });

  it('registers and navigates to onboarding', async () => {
    render(
      <MemoryRouter>
        <SignupPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'Jane' } });
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: /(create account|sign up)/i }));
    await waitFor(() => expect(register).toHaveBeenCalledWith('a@b.com', 'password123', 'Jane'));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/onboarding', { replace: true }));
  });

  it('blocks submit when password is under 8 chars', async () => {
    render(
      <MemoryRouter>
        <SignupPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: /(create account|sign up)/i }));
    await waitFor(() => expect(screen.getByText(/at least 8/i)).toBeInTheDocument());
    expect(register).not.toHaveBeenCalled();
  });

  it('links to the login page', () => {
    render(
      <MemoryRouter>
        <SignupPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /^log in$/i })).toHaveAttribute('href', '/login');
  });
});
