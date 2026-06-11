import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConnectInstagramBanner } from '../connect-instagram-banner';

const { getSalon, getInstagramAuthUrl, apiClient } = vi.hoisted(() => ({
  getSalon: vi.fn(),
  getInstagramAuthUrl: vi.fn(),
  apiClient: vi.fn(),
}));

vi.mock('@/lib/api-client', () => ({
  apiClient,
  salonApi: { getSalon },
  instagramApi: { getInstagramAuthUrl },
}));

function renderBanner() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ConnectInstagramBanner />
    </QueryClientProvider>,
  );
}

describe('ConnectInstagramBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSalon.mockResolvedValue({ id: 's1' });
    getInstagramAuthUrl.mockResolvedValue({ url: 'https://oauth' });
  });

  it('renders the banner and starts the connect flow when Instagram is not connected', async () => {
    apiClient.mockResolvedValue({ connected: false, connection: null });

    // jsdom doesn't implement navigation — stub the href setter so the
    // component's redirect doesn't throw "Not implemented: navigation".
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: { ...originalLocation, href: '' },
    });

    renderBanner();

    const button = await screen.findByRole('button', { name: /connect instagram/i });
    expect(screen.getByText(/connect instagram to go live/i)).toBeInTheDocument();

    fireEvent.click(button);

    await waitFor(() => {
      expect(getInstagramAuthUrl).toHaveBeenCalledWith('s1');
    });
    await waitFor(() => {
      expect(window.location.href).toBe('https://oauth');
    });

    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: originalLocation,
    });
  });

  it('renders nothing when Instagram is already connected', async () => {
    apiClient.mockResolvedValue({
      connected: true,
      connection: { instagramUsername: 'salon_ig' },
    });

    renderBanner();

    // Give the queries a tick to resolve, then assert nothing rendered.
    await waitFor(() => {
      expect(getSalon).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(apiClient).toHaveBeenCalled();
    });

    expect(screen.queryByText(/connect instagram to go live/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /connect instagram/i })).not.toBeInTheDocument();
  });

  it('renders nothing while the status query is loading', async () => {
    // status query never resolves — banner must stay hidden during loading
    apiClient.mockReturnValue(new Promise(() => {}));

    const { queryByText } = renderBanner();

    // getSalon resolves normally but status is still pending
    await waitFor(() => {
      expect(getSalon).toHaveBeenCalled();
    });

    expect(queryByText(/connect instagram/i)).toBeNull();
  });

  it('renders nothing when the status query rejects', async () => {
    // status query rejects — banner must self-hide to avoid false-positive
    apiClient.mockRejectedValue(new Error('500 Internal Server Error'));

    const { queryByText } = renderBanner();

    await waitFor(() => {
      expect(apiClient).toHaveBeenCalled();
    });

    expect(queryByText(/connect instagram/i)).toBeNull();
  });
});
