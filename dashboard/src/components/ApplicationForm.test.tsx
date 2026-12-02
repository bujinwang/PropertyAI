import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ApplicationForm from '../pages/ApplicationForm';
import tenantScreeningService from '../services/tenantScreeningService';

// The page submits through the tenant screening service.
jest.mock('../services/tenantScreeningService', () => ({
  __esModule: true,
  default: {
    createApplication: jest.fn(),
    updateApplication: jest.fn(),
    getApplicationById: jest.fn(),
  },
}));

const mockCreateApplication = tenantScreeningService.createApplication as jest.MockedFunction<
  typeof tenantScreeningService.createApplication
>;

const renderForm = () =>
  render(
    <MemoryRouter initialEntries={['/tenant-screening/new']}>
      <Routes>
        <Route path="/tenant-screening/new" element={<ApplicationForm />} />
        <Route path="/tenant-screening" element={<div>Applications list</div>} />
      </Routes>
    </MemoryRouter>
  );

// Walk the wizard to the review step with the minimum data the page validates.
const completeApplication = () => {
  fireEvent.change(screen.getByLabelText(/property id/i), { target: { value: 'prop-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));

  fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: 'Ada' } });
  fireEvent.change(screen.getByLabelText(/last name/i), { target: { value: 'Lovelace' } });
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'ada@example.com' } });

  // Skip through Employment & Income and References to the Review step.
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
};

describe('ApplicationForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateApplication.mockResolvedValue({} as never);
  });

  test('renders form fields and submit button', () => {
    renderForm();

    expect(screen.getByRole('heading', { name: 'New Application' })).toBeInTheDocument();
    expect(screen.getByLabelText(/property id/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
  });

  test('submits application and triggers screening', async () => {
    renderForm();
    completeApplication();

    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

    await waitFor(() => {
      expect(mockCreateApplication).toHaveBeenCalledWith(
        expect.objectContaining({
          propertyId: 'prop-1',
          applicants: [
            expect.objectContaining({
              firstName: 'Ada',
              lastName: 'Lovelace',
              email: 'ada@example.com',
            }),
          ],
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Applications list')).toBeInTheDocument();
    });
  });

  test('handles submission error', async () => {
    mockCreateApplication.mockRejectedValueOnce(new Error('Screening unavailable'));

    renderForm();
    completeApplication();

    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

    await waitFor(() => {
      expect(mockCreateApplication).toHaveBeenCalled();
      expect(screen.getByText('Screening unavailable')).toBeInTheDocument();
    });
    // The wizard stays on the review step when submission fails.
    expect(screen.getByRole('button', { name: 'Submit' })).toBeInTheDocument();
  });
});
