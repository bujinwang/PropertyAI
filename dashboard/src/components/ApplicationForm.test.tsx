import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import ApplicationForm from '../pages/ApplicationForm';

const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();

const renderWithProviders = (ui: React.ReactElement) => {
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

describe('ApplicationForm', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    global.fetch = mockFetch;
  });

  test('renders form fields and submit button', () => {
    renderWithProviders(<ApplicationForm />);
    expect(screen.getByLabelText('Your Notes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /submit/i })).toBeInTheDocument();
  });

  test('submits application and triggers screening', async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, applicationId: 'app1', screeningId: 'report1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    renderWithProviders(<ApplicationForm />);
    fireEvent.change(screen.getByLabelText('Your Notes'), { target: { value: 'Interested in property' } });
    fireEvent.click(screen.getByRole('button', { name: /submit/i }));

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith('/api/application/submit', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ tenantId: '', applicationNotes: 'Interested in property', propertyId: 'prop1' }),
      }));
    });
  });

  test('handles submission error', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Submission failed'));

    renderWithProviders(<ApplicationForm />);
    fireEvent.change(screen.getByLabelText('Your Notes'), { target: { value: 'Test' } });
    fireEvent.click(screen.getByRole('button', { name: /submit/i }));

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalled();
    });
  });
});