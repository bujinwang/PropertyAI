import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { ContactManagementModal } from './ContactManagementModal';
import {
  emergencyResponseService,
  EmergencyContact as ServiceEmergencyContact,
} from '../../services/emergencyResponseService';
import { EmergencyContact as TypesEmergencyContact } from '../../types/emergency-response';

// The backend emergency-response endpoints are 501 stubs, so the service is
// mocked in full. The mock keeps the real exported method names and signatures.
jest.mock('../../services/emergencyResponseService', () => ({
  emergencyResponseService: {
    createEmergencyContact: jest.fn(),
    updateEmergencyContact: jest.fn(),
    getEmergencyContacts: jest.fn(),
    deleteEmergencyContact: jest.fn(),
  },
}));

const createMock = jest.mocked(emergencyResponseService.createEmergencyContact);
const updateMock = jest.mocked(emergencyResponseService.updateEmergencyContact);

const serviceContact: ServiceEmergencyContact = {
  id: 'c-1',
  name: 'Jane Doe',
  role: 'Property Manager',
  department: 'Operations',
  primaryPhone: '+15551234567',
  email: 'jane@example.com',
  availability: { schedule: '9:00-17:00', currentStatus: 'available' },
  specializations: ['Fire Safety'],
  location: 'Building A',
  priority: 3,
  isActive: true,
};

// The component's prop type is the older types/ model; supply a fully typed
// instance of it for the edit-mode test (no casts needed).
const editContact: TypesEmergencyContact = {
  id: 'c-1',
  name: 'Jane Doe',
  role: 'Property Manager',
  department: 'Operations',
  phone: '+15551234567',
  email: 'jane@example.com',
  availability: { hours: '9:00-17:00', timezone: 'America/New_York', onCall: false },
  specialties: ['Fire Safety'],
  priority: 3,
};

const renderModal = (
  overrides: Partial<React.ComponentProps<typeof ContactManagementModal>> = {}
) => {
  const defaultProps = {
    open: true,
    mode: 'add' as const,
    contact: null,
    onClose: jest.fn(),
    onSave: jest.fn(),
  };
  return render(<ContactManagementModal {...defaultProps} {...overrides} />);
};

const fillRequiredFields = () => {
  fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'John Smith' } });

  const roleInput = screen.getByRole('combobox', { name: /Role\/Title/i });
  fireEvent.change(roleInput, { target: { value: 'Maintenance Supervisor' } });
  fireEvent.keyDown(roleInput, { key: 'Enter' });

  fireEvent.change(screen.getByLabelText(/Primary Phone/i), { target: { value: '+15557654321' } });
};

describe('ContactManagementModal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    createMock.mockResolvedValue(serviceContact);
    updateMock.mockResolvedValue(serviceContact);
  });

  it('renders the add-contact form with its main fields and sections', () => {
    renderModal();

    expect(screen.getByRole('dialog', { name: 'Add Emergency Contact' })).toBeInTheDocument();
    expect(screen.getByText('Basic Information')).toBeInTheDocument();
    expect(screen.getByText('Contact Information')).toBeInTheDocument();
    expect(screen.getByText('Availability')).toBeInTheDocument();
    expect(screen.getByLabelText(/Full Name/i)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /Role\/Title/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Primary Phone/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Contact' })).toBeInTheDocument();
  });

  it('submits valid data through the real createEmergencyContact service callback', async () => {
    const onSave = jest.fn();
    renderModal({ onSave });
    fillRequiredFields();

    fireEvent.click(screen.getByRole('button', { name: 'Add Contact' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        name: 'John Smith',
        role: 'Maintenance Supervisor',
        phone: '+15557654321',
      })
    );
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it('blocks an invalid submit and shows a validation error without calling the service', async () => {
    const onSave = jest.fn();
    renderModal({ onSave });

    fireEvent.click(screen.getByRole('button', { name: 'Add Contact' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Name is required');
    expect(createMock).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('rejects a malformed phone number even when the other required fields are filled', async () => {
    renderModal();
    fillRequiredFields();
    fireEvent.change(screen.getByLabelText(/Primary Phone/i), { target: { value: 'not-a-phone' } });

    fireEvent.click(screen.getByRole('button', { name: 'Add Contact' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Please enter a valid phone number');
    expect(createMock).not.toHaveBeenCalled();
  });

  it('closes on Cancel without saving', () => {
    const onClose = jest.fn();
    renderModal({ onClose });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(createMock).not.toHaveBeenCalled();
  });

  it('prefills an existing contact and updates it through the service in edit mode', async () => {
    const onSave = jest.fn();
    renderModal({ mode: 'edit', contact: editContact, onSave });

    expect(screen.getByRole('dialog', { name: 'Edit Emergency Contact' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Full Name/i)).toHaveValue('Jane Doe');

    fireEvent.click(screen.getByRole('button', { name: 'Update Contact' }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock.mock.calls[0][0]).toBe('c-1');
    expect(updateMock.mock.calls[0][1]).toEqual(
      expect.objectContaining({ name: 'Jane Doe', phone: '+15551234567' })
    );
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(createMock).not.toHaveBeenCalled();
  });
});
