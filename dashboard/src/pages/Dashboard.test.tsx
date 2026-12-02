import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { MemoryRouter } from 'react-router-dom';
import Dashboard from '../pages/Dashboard';
import { dashboardService } from '../services/dashboardService';

// The dashboard composes three data-driven summary cards, so the page (like
// every page in the app) needs the query provider the app shell supplies.
jest.mock('../services/dashboardService', () => ({
  ...jest.requireActual('../services/dashboardService'),
  dashboardService: {
    getVacantUnits: jest.fn(),
    getMaintenanceRequests: jest.fn(),
    getOverduePayments: jest.fn(),
  },
}));

const mockGetVacantUnits = dashboardService.getVacantUnits as jest.MockedFunction<typeof dashboardService.getVacantUnits>;
const mockGetMaintenanceRequests = dashboardService.getMaintenanceRequests as jest.MockedFunction<typeof dashboardService.getMaintenanceRequests>;
const mockGetOverduePayments = dashboardService.getOverduePayments as jest.MockedFunction<typeof dashboardService.getOverduePayments>;

const theme = createTheme();

const renderDashboard = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={theme}>
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe('Dashboard Page', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetVacantUnits.mockResolvedValue([]);
    mockGetMaintenanceRequests.mockResolvedValue({ data: [], total: 0 });
    mockGetOverduePayments.mockResolvedValue([]);
  });

  it('renders the main dashboard title', () => {
    renderDashboard();

    expect(screen.getByRole('heading', { name: /dashboard/i })).toBeInTheDocument();
  });

  it('renders the summary card for Vacant Units', async () => {
    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText('Vacant Units Summary')).toBeInTheDocument();
      expect(screen.getByText('No vacant units')).toBeInTheDocument();
    });
  });

  it('renders the card for Recent Maintenance Requests', async () => {
    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText('Recent Maintenance Requests')).toBeInTheDocument();
      expect(screen.getByText('No maintenance requests')).toBeInTheDocument();
    });
  });

  it('renders the Alerts card', async () => {
    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText('Overdue Payments Alerts')).toBeInTheDocument();
      expect(screen.getByText('No overdue payments')).toBeInTheDocument();
    });
  });
});
