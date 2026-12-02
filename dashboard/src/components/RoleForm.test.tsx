import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import RoleForm from './RoleForm';
import { dashboardService } from '../services/dashboardService';

// Mock the dashboard service
jest.mock('../services/dashboardService', () => ({
  dashboardService: {
    createRole: jest.fn(),
    updateRole: jest.fn(),
    getPermissions: jest.fn(),
  },
}));

const mockDashboardService = dashboardService as jest.Mocked<typeof dashboardService>;

const submitForm = () => {
  fireEvent.submit(document.querySelector('form') as HTMLFormElement);
};

const openPermissions = () => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: /permissions/i }));
};

// While the Select menu is open the rest of the dialog is aria-hidden, so the
// option must be queried by role inside the popover and closed from there.
const choosePermissionOption = (label: string) => {
  const option = screen.getByRole('option', { name: label });
  fireEvent.click(option);
  fireEvent.keyDown(option, { key: 'Escape' });
};

const selectPermission = (label: string) => {
  openPermissions();
  choosePermissionOption(label);
};

describe('RoleForm', () => {
  const mockPermissions = [
    { id: '1', name: 'users:create', description: 'Create users', resource: 'users', action: 'create', createdAt: '', updatedAt: '' },
    { id: '2', name: 'users:read', description: 'Read users', resource: 'users', action: 'read', createdAt: '', updatedAt: '' },
  ];

  const mockRole = {
    id: '1',
    name: 'Test Role',
    description: 'Test description',
    permissions: ['users:create'],
    level: 3,
    customPermissions: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockDashboardService.getPermissions.mockResolvedValue(mockPermissions);
  });

  it('renders create form correctly', () => {
    render(<RoleForm open onClose={() => {}} />);

    expect(screen.getByText('Create New Role')).toBeInTheDocument();
    expect(screen.getByLabelText(/role name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/description/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/role level/i)).toBeInTheDocument();
  });

  it('renders edit form with initial values', () => {
    render(
      <RoleForm
        open
        onClose={() => {}}
        isEdit
        initialValues={mockRole}
      />
    );

    expect(screen.getByText('Edit Role')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Test Role')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Test description')).toBeInTheDocument();
  });

  it('validates required fields', async () => {
    render(<RoleForm open onClose={() => {}} />);

    submitForm();

    await waitFor(() => {
      expect(screen.getByText('Name is required')).toBeInTheDocument();
      expect(screen.getByText('Description is required')).toBeInTheDocument();
      expect(screen.getByText('At least one permission is required')).toBeInTheDocument();
    });
  });

  it('submits create form successfully', async () => {
    const mockOnSubmitSuccess = jest.fn();
    mockDashboardService.createRole.mockResolvedValue(mockRole);

    render(
      <RoleForm
        open
        onClose={() => {}}
        onSubmitSuccess={mockOnSubmitSuccess}
      />
    );

    // Fill form
    fireEvent.change(screen.getByLabelText(/role name/i), { target: { value: 'New Role' } });
    fireEvent.change(screen.getByLabelText(/description/i), { target: { value: 'New description' } });

    // Select permissions (the UI labels them "<Resource> - <Action>").
    selectPermission('Users - Create');

    submitForm();

    await waitFor(() => {
      expect(mockDashboardService.createRole).toHaveBeenCalledWith({
        name: 'New Role',
        description: 'New description',
        level: 4, // Default level
        permissions: ['users:create'],
        customPermissions: false,
      });
      expect(mockOnSubmitSuccess).toHaveBeenCalled();
    });
  });

  it('submits edit form successfully', async () => {
    const mockOnSubmitSuccess = jest.fn();
    mockDashboardService.updateRole.mockResolvedValue(mockRole);

    render(
      <RoleForm
        open
        onClose={() => {}}
        onSubmitSuccess={mockOnSubmitSuccess}
        isEdit
        roleId="1"
        initialValues={mockRole}
      />
    );

    // Change name
    fireEvent.change(screen.getByDisplayValue('Test Role'), { target: { value: 'Updated Role' } });

    submitForm();

    await waitFor(() => {
      expect(mockDashboardService.updateRole).toHaveBeenCalledWith('1', {
        name: 'Updated Role',
        description: 'Test description',
        level: 3,
        permissions: ['users:create'],
        customPermissions: false,
      });
      expect(mockOnSubmitSuccess).toHaveBeenCalled();
    });
  });

  it('handles permission selection', async () => {
    render(<RoleForm open onClose={() => {}} />);

    const permissionSelect = screen.getByRole('combobox', { name: /permissions/i });
    fireEvent.mouseDown(permissionSelect);

    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Users - Create' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'Users - Read' })).toBeInTheDocument();
    });

    choosePermissionOption('Users - Create');

    expect(screen.getByText('Selected Permissions (1):')).toBeInTheDocument();
    expect(screen.getAllByText('Users - Create').length).toBeGreaterThan(0);
  });

  it('handles custom permissions toggle', () => {
    render(<RoleForm open onClose={() => {}} />);

    const customPermissionsSwitch = screen.getByLabelText(/allow custom permissions/i);
    fireEvent.click(customPermissionsSwitch);

    expect(customPermissionsSwitch).toBeChecked();
  });

  it('removes selected permissions', async () => {
    render(
      <RoleForm
        open
        onClose={() => {}}
        initialValues={{ permissions: ['users:create', 'users:read'] }}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Selected Permissions (2):')).toBeInTheDocument();
    });

    // Deselect the first permission through the multi-select.
    openPermissions();
    choosePermissionOption('Users - Create');

    expect(screen.getByText('Selected Permissions (1):')).toBeInTheDocument();
    // The closed menu's options stay mounted, so assert on the selected-value
    // rendering inside the combobox instead of the whole document.
    await waitFor(() => {
      expect(document.getElementById('role-permissions')?.textContent).not.toContain('Users - Create');
    });
  });

  it('handles API errors', async () => {
    mockDashboardService.createRole.mockRejectedValue(new Error('API Error'));

    render(<RoleForm open onClose={() => {}} />);

    // Fill required fields
    fireEvent.change(screen.getByLabelText(/role name/i), { target: { value: 'Test' } });
    fireEvent.change(screen.getByLabelText(/description/i), { target: { value: 'Test' } });
    selectPermission('Users - Create');

    submitForm();

    await waitFor(() => {
      expect(screen.getByText(/failed to save role/i)).toBeInTheDocument();
    });
  });

  it('calls onClose when cancel is clicked', () => {
    const mockOnClose = jest.fn();
    render(<RoleForm open onClose={mockOnClose} />);

    const cancelButton = screen.getByText('Cancel');
    fireEvent.click(cancelButton);

    expect(mockOnClose).toHaveBeenCalled();
  });

  it('loads permissions on mount', () => {
    render(<RoleForm open onClose={() => {}} />);

    expect(mockDashboardService.getPermissions).toHaveBeenCalled();
  });
});