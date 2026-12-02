import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import OwnerReview from './OwnerReview';

const mockFetch = jest.fn();

const renderWithProviders = (
  ui: React.ReactElement,
  // The second argument was always ignored by this helper; it is kept so the
  // existing call sites keep the same behavior.
  _options?: { wrapper?: React.ComponentType<{ children: React.ReactNode }> }
) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        {ui}
      </BrowserRouter>
    </QueryClientProvider>
  );
};

// Route the queue fetch and the approve/reject mutations to their own mocks.
const installFetch = (applications: Array<{ id: string; tenant: { name: string }; property: { address: string } }>) => {
  mockFetch.mockImplementation(async (url: string) => {
    if (url === '/api/marketplace/applications/pending') {
      return { ok: true, json: async () => ({ applications }) };
    }
    return { ok: true, json: async () => ({ success: true }) };
  });
};

beforeEach(() => {
  mockFetch.mockReset();
  global.fetch = mockFetch;
});

describe('OwnerReview', () => {
  test('renders review queue', () => {
    renderWithProviders(<OwnerReview />);
    expect(screen.getByText('Owner Review Queue')).toBeInTheDocument();
  });

  test('approves application and invalidates queries', async () => {
    installFetch([{ id: 'app1', tenant: { name: 'Test Tenant' }, property: { address: '123 Test St' } }]);

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = jest.spyOn(client, 'invalidateQueries');
    render(
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <OwnerReview />
        </BrowserRouter>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: /approve/i }));

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith('/api/marketplace/application/app1/approve', expect.objectContaining({
        method: 'POST',
      }));
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['pendingApplications'] });
    });
  });

  test('rejects application and invalidates queries', async () => {
    installFetch([{ id: 'app2', tenant: { name: 'Test Tenant' }, property: { address: '456 Test St' } }]);

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = jest.spyOn(client, 'invalidateQueries');
    render(
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <OwnerReview />
        </BrowserRouter>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: /reject/i }));

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith('/api/marketplace/application/app2/reject', expect.objectContaining({
        method: 'POST',
      }));
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['pendingApplications'] });
    });
  });
});