import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiClient, getSalon, createSalon, updateSalon, extractProfile, MockApiClientError } =
  vi.hoisted(() => ({
    apiClient: vi.fn(),
    getSalon: vi.fn(),
    createSalon: vi.fn(),
    updateSalon: vi.fn(),
    extractProfile: vi.fn(),
    MockApiClientError: class ApiClientError extends Error {
      status: number;
      constructor(message: string, status = 500) {
        super(message);
        this.name = 'ApiClientError';
        this.status = status;
      }
    },
  }));

vi.mock('@/lib/api-client', () => ({
  apiClient,
  salonApi: { getSalon, createSalon, updateSalon },
  instagramApi: { extractProfile },
  ApiClientError: MockApiClientError,
}));

import { SalonProfileStep } from '../salon-profile-step';

function renderStep(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('SalonProfileStep without Instagram', () => {
  beforeEach(() => {
    apiClient.mockReset();
    getSalon.mockReset();
    createSalon.mockReset();
    updateSalon.mockReset();
    extractProfile.mockReset();
  });

  it('keeps the salon-name field editable when extractProfile + getSalon fail', async () => {
    // No salon yet (404) and no Instagram connection — both reject.
    getSalon.mockRejectedValue(new MockApiClientError('Salon not found', 404));
    extractProfile.mockRejectedValue(new Error('no instagram connection'));
    // /instagram/status: not connected.
    apiClient.mockResolvedValue({ connected: false, connection: null });

    renderStep(<SalonProfileStep onNext={vi.fn()} />);

    // The form (not a blocking error screen) renders with an editable name input.
    const nameInput = await screen.findByLabelText(/salon name/i);
    expect(nameInput).toBeInTheDocument();

    fireEvent.change(nameInput, { target: { value: 'Glow Studio' } });
    expect((nameInput as HTMLInputElement).value).toBe('Glow Studio');

    // No blocking error UI replaced the form: the submit/continue button is present.
    expect(screen.getByRole('button', { name: /continue/i })).toBeInTheDocument();

    // The extract failure was best-effort — never surfaced and never blocked render.
    await waitFor(() => expect(getSalon).toHaveBeenCalled());
  });
});
