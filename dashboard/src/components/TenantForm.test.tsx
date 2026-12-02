import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns';
import theme from '../design-system/theme';
import TenantForm from './TenantForm';
import { dashboardService, Tenant } from '../services/dashboardService';

// Mock the dashboard service
jest.mock('../services/dashboardService', () => ({
  ...jest.requireActual('../services/dashboardService'),
  dashboardService: {
    createTenant: jest.fn(),
    updateTenant: jest.fn(),
  },
}));

const mockCreateTenant = dashboardService.createTenant as jest.MockedFunction<typeof dashboardService.createTenant>;
const mockUpdateTenant = dashboardService.updateTenant as jest.MockedFunction<typeof dashboardService.updateTenant>;

// Dates must satisfy the schema's "today or later" bound, so build them
// relative to the current clock instead of hard-coding a year.
const daysFromNow = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().split('T')[0];
};

const renderTenantForm = (props: Partial<Parameters<typeof TenantForm>[0]> = {}) => {
  const defaultProps = {
    open: true,
    onClose: jest.fn(),
    onSubmitSuccess: jest.fn(),
    initialValues: {},
    isEdit: false,
    tenantId: undefined,
  };
  return render(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns}>
        <TenantForm {...defaultProps} {...props} />
      </LocalizationProvider>
    </ThemeProvider>
  );
};

// jsdom does not run a form's submit when its submit button is clicked, so
// dispatch the submit event directly (the same path form submission takes).
const submitForm = () => {
  fireEvent.submit(document.querySelector('form') as HTMLFormElement);
};

const chooseStatus = (label: string) => {
  fireEvent.mouseDown(screen.getByLabelText(/status/i));
  fireEvent.click(screen.getByRole('option', { name: label }));
};

describe('TenantForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateTenant.mockResolvedValue({ id: 'new' } as Tenant);
    mockUpdateTenant.mockResolvedValue({ id: 'updated' } as Tenant);
  });

  it('renders form fields when open', () => {
    renderTenantForm();

    expect(screen.getByLabelText(/name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/phone/i)).toBeInTheDocument();
    // The date pickers render a labelled group plus a hidden input, so match
    // the group by its accessible name.
    expect(screen.getByRole('group', { name: /lease start/i })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /lease end/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/status/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
  });

  it('closes form on cancel click', async () => {
    const mockOnClose = jest.fn();
    renderTenantForm({ onClose: mockOnClose });

    const cancelButton = screen.getByRole('button', { name: /cancel/i });
    fireEvent.click(cancelButton);

    expect(mockOnClose).toHaveBeenCalled();
  });

  it('shows validation errors on submit with invalid data', async () => {
    renderTenantForm();

    submitForm();

    await waitFor(() => {
      expect(screen.getByText('Name is required')).toBeInTheDocument();
      expect(screen.getByText('Email is required')).toBeInTheDocument();
    });
    // Status defaults to "pending" and is therefore already valid.
    expect(mockCreateTenant).not.toHaveBeenCalled();
  });

  it('shows email validation error on invalid email', async () => {
    renderTenantForm();

    const emailInput = screen.getByLabelText(/email/i);
    fireEvent.change(emailInput, { target: { value: 'invalid-email' } });

    submitForm();

    await waitFor(() => {
      expect(screen.getByText('Invalid email format')).toBeInTheDocument();
    });
  });

  it('shows date validation error if leaseEnd before leaseStart', async () => {
    renderTenantForm({
      initialValues: {
        name: 'Test Tenant',
        email: 'test@example.com',
        status: 'active',
        leaseStart: daysFromNow(20),
        leaseEnd: daysFromNow(10),
      },
    });

    submitForm();

    await waitFor(() => {
      expect(screen.getByText('Lease end must be after start date')).toBeInTheDocument();
    });
  });

  it('submits create tenant with valid data and calls onSubmitSuccess', async () => {
    const mockOnSubmitSuccess = jest.fn();
    renderTenantForm({
      onSubmitSuccess: mockOnSubmitSuccess,
      initialValues: {
        leaseStart: daysFromNow(10),
        leaseEnd: daysFromNow(365),
      },
    });

    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'New Tenant' } });
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'new@example.com' } });
    fireEvent.change(screen.getByLabelText(/phone/i), { target: { value: '123-456-7890' } });

    chooseStatus('Pending');

    submitForm();

    await waitFor(() => {
      expect(mockCreateTenant).toHaveBeenCalledWith({
        name: 'New Tenant',
        email: 'new@example.com',
        phone: '123-456-7890',
        leaseStart: daysFromNow(10),
        leaseEnd: daysFromNow(365),
        status: 'pending',
      });
      expect(mockOnSubmitSuccess).toHaveBeenCalled();
    });
  });

  it('submits update tenant with initialValues and calls onSubmitSuccess', async () => {
    const mockOnSubmitSuccess = jest.fn();
    const initialTenant: Partial<Tenant> = {
      id: '1',
      name: 'Existing Tenant',
      email: 'existing@example.com',
      status: 'active',
      leaseStart: daysFromNow(10),
      leaseEnd: daysFromNow(365),
    };
    renderTenantForm({ onSubmitSuccess: mockOnSubmitSuccess, initialValues: initialTenant, isEdit: true, tenantId: '1' });

    // Verify pre-filled values
    expect(screen.getByLabelText(/name/i)).toHaveValue('Existing Tenant');
    expect(screen.getByLabelText(/email/i)).toHaveValue('existing@example.com');
    expect(screen.getByLabelText(/status/i)).toHaveTextContent('Active');

    // Change phone
    const phoneInput = screen.getByLabelText(/phone/i);
    fireEvent.change(phoneInput, { target: { value: '987-654-3210' } });

    submitForm();

    await waitFor(() => {
      expect(mockUpdateTenant).toHaveBeenCalledWith('1', {
        name: 'Existing Tenant',
        email: 'existing@example.com',
        phone: '987-654-3210',
        leaseStart: daysFromNow(10),
        leaseEnd: daysFromNow(365),
        status: 'active',
      });
      expect(mockOnSubmitSuccess).toHaveBeenCalled();
    });
  });

  it('does not submit if form is invalid', async () => {
    renderTenantForm();

    // Only fill name
    const nameInput = screen.getByLabelText(/name/i);
    fireEvent.change(nameInput, { target: { value: 'Test' } });

    submitForm();

    await waitFor(() => {
      expect(mockCreateTenant).not.toHaveBeenCalled();
    });
  });
});
