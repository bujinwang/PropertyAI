import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import LeaseList from '../pages/LeaseList';
import AssociationModal from './AssociationModal';
import { dashboardService } from '../services/dashboardService';

// MUI X v7 renders its date fields as editable contenteditable sections, which
// cannot be driven by a plain `change` event. The workflow under test is the
// renewal/association flow, so replace the picker with a native date input that
// exercises the same `onChange(new Date)` contract.
jest.mock('@mui/x-date-pickers/DatePicker', () => ({
  DatePicker: ({ label, value, onChange, slotProps }: any) => (
    <div>
      <label htmlFor={`date-picker-${label}`}>{label}</label>
      <input
        id={`date-picker-${label}`}
        type="date"
        value={value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString().slice(0, 10) : ''}
        onChange={(event) =>
          onChange(
            event.target.value ? new Date(`${event.target.value}T00:00:00`) : null
          )
        }
        required={Boolean(slotProps?.textField?.required)}
      />
    </div>
  ),
}));

// Mock the dashboard service
jest.mock('../services/dashboardService', () => ({
  dashboardService: {
    getLeases: jest.fn(),
    associateLeaseToTenantUnit: jest.fn(),
    renewLease: jest.fn(),
    getAvailableTenants: jest.fn(),
    getVacantUnitOptions: jest.fn(),
  },
}));

const mockDashboardService = dashboardService as jest.Mocked<typeof dashboardService>;

const createQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});

// A fresh cache per render keeps the three workflow tests independent.
const renderWithProviders = (component: React.ReactElement) => {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        {component}
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const selectAutocompleteOption = async (label: RegExp, search: string, optionText: string) => {
  const input = screen.getByRole('combobox', { name: label });
  fireEvent.change(input, { target: { value: search } });
  fireEvent.click(await screen.findByText(optionText));
};

describe('Lease Association Integration', () => {
  const mockLease = {
    id: 'lease-1',
    tenantId: '',
    unitId: '',
    startDate: '2024-01-01',
    endDate: '2024-12-31',
    rentAmount: 1500,
    paymentFrequency: 'monthly' as const,
    status: 'active' as const,
    createdAt: '2024-01-01',
    updatedAt: '2024-01-01',
    tenantName: undefined,
    unitAddress: undefined,
  };

  const mockTenants = [
    {
      id: 'tenant-1',
      name: 'John Doe',
      email: 'john@example.com',
      leaseStart: '2024-01-01',
      leaseEnd: undefined,
      status: 'active' as const,
      createdAt: '2024-01-01',
      updatedAt: '2024-01-01',
      unitId: undefined,
      phone: undefined,
    },
  ];

  const mockUnits = [
    { id: 'unit-1', unitNumber: '101', address: '123 Main St' },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    mockDashboardService.getLeases.mockResolvedValue({
      data: [mockLease],
      total: 1,
    });
    mockDashboardService.getAvailableTenants.mockResolvedValue(mockTenants);
    mockDashboardService.getVacantUnitOptions.mockResolvedValue(mockUnits);
    mockDashboardService.associateLeaseToTenantUnit.mockResolvedValue({
      ...mockLease,
      tenantId: 'tenant-1',
      unitId: 'unit-1',
      tenantName: 'John Doe',
      unitAddress: '123 Main St, Unit 101',
    });
  });

  it('should complete full association workflow from lease list', async () => {
    renderWithProviders(<LeaseList />);

    // Wait for lease list to load
    await waitFor(() => {
      expect(screen.getByText('Leases')).toBeInTheDocument();
    });

    // Click associate button
    const associateButton = screen.getByLabelText('Associate lease');
    fireEvent.click(associateButton);

    // Wait for modal to open
    await waitFor(() => {
      expect(screen.getByText('Associate Lease to Tenant & Unit')).toBeInTheDocument();
    });

    // Select tenant
    await selectAutocompleteOption(/select available tenant/i, 'John', 'John Doe (john@example.com)');

    // Select unit
    await selectAutocompleteOption(/select vacant unit/i, '101', '101 - 123 Main St');

    // Submit association (validation runs asynchronously before the form is
    // considered valid).
    const submitButton = screen.getByText('Associate');
    await waitFor(() => expect(submitButton).not.toBeDisabled());
    fireEvent.click(submitButton);

    // Wait for API call
    await waitFor(() => {
      expect(mockDashboardService.associateLeaseToTenantUnit).toHaveBeenCalledWith(
        'lease-1',
        'tenant-1',
        'unit-1'
      );
    });

    // Wait for success message
    await waitFor(() => {
      expect(screen.getByText('Lease associated successfully')).toBeInTheDocument();
    });
  });

  it('should handle renewal workflow with confirmation', async () => {
    mockDashboardService.renewLease.mockResolvedValue({
      ...mockLease,
      endDate: '2025-12-31',
      status: 'renewed',
    });

    renderWithProviders(<LeaseList />);

    // Wait for lease list to load
    await waitFor(() => {
      expect(screen.getByText('Leases')).toBeInTheDocument();
    });

    // Click renew button
    const renewButton = screen.getByLabelText('Renew lease');
    fireEvent.click(renewButton);

    // Wait for modal to open
    await waitFor(() => {
      expect(screen.getByText('Renew Lease')).toBeInTheDocument();
    });

    // Set new end date
    const dateInput = screen.getByLabelText('New End Date');
    fireEvent.change(dateInput, { target: { value: '2025-12-31' } });

    // Submit renewal
    const submitButton = screen.getByText('Renew');
    fireEvent.click(submitButton);

    // Wait for confirmation dialog
    await waitFor(() => {
      expect(screen.getByText('Confirm Lease Renewal')).toBeInTheDocument();
    });

    // Confirm renewal
    const confirmButton = screen.getByText('Confirm Renewal');
    fireEvent.click(confirmButton);

    // Wait for API call
    await waitFor(() => {
      expect(mockDashboardService.renewLease).toHaveBeenCalledWith('lease-1', '2025-12-31');
    });

    // Wait for success message
    await waitFor(() => {
      expect(screen.getByText('Lease renewed successfully')).toBeInTheDocument();
    });
  });

  it('should refresh lease list after association', async () => {
    // First call returns original lease
    mockDashboardService.getLeases
      .mockResolvedValueOnce({
        data: [mockLease],
        total: 1,
      })
      // Second call after association should return updated lease
      .mockResolvedValueOnce({
        data: [{
          ...mockLease,
          tenantId: 'tenant-1',
          unitId: 'unit-1',
          tenantName: 'John Doe',
          unitAddress: '123 Main St, Unit 101',
        }],
        total: 1,
      });

    renderWithProviders(<LeaseList />);

    // Wait for initial load
    await waitFor(() => {
      expect(screen.getByText('Leases')).toBeInTheDocument();
    });

    // Click associate button
    const associateButton = screen.getByLabelText('Associate lease');
    fireEvent.click(associateButton);

    // Complete association process
    await waitFor(() => {
      expect(screen.getByText('Associate Lease to Tenant & Unit')).toBeInTheDocument();
    });

    await selectAutocompleteOption(/select available tenant/i, 'John', 'John Doe (john@example.com)');
    await selectAutocompleteOption(/select vacant unit/i, '101', '101 - 123 Main St');

    const submitButton = screen.getByText('Associate');
    await waitFor(() => expect(submitButton).not.toBeDisabled());
    fireEvent.click(submitButton);

    // Wait for data refresh
    await waitFor(() => {
      expect(mockDashboardService.getLeases).toHaveBeenCalledTimes(2);
    });

    // Verify updated data is displayed
    await waitFor(() => {
      expect(screen.getByText('John Doe')).toBeInTheDocument();
    });
  });
});