import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import PublicSignPage from './PublicSignPage';
import {
  signPublicEnvelope,
  viewPublicEnvelope,
  type PublicEnvelope,
} from '../services/esignService';

jest.mock('../services/esignService', () => ({
  viewPublicEnvelope: jest.fn(),
  signPublicEnvelope: jest.fn(),
  declinePublicEnvelope: jest.fn(),
}));

const mockView = viewPublicEnvelope as jest.MockedFunction<typeof viewPublicEnvelope>;
const mockSign = signPublicEnvelope as jest.MockedFunction<typeof signPublicEnvelope>;

const envelope: PublicEnvelope = {
  envelopeId: 'env-1',
  status: 'SENT',
  content: 'LEASE AGREEMENT\nProperty: 1 Main St\nMonthly rent: $1500.00',
  contentHash: 'abc',
  contentVersion: '1.0.0',
  expiresAt: '2026-12-11T00:00:00.000Z',
  lease: {
    rentAmount: 1500,
    securityDeposit: 1500,
    startDate: '2026-01-01T00:00:00.000Z',
    endDate: '2026-12-31T00:00:00.000Z',
  },
  signer: { role: 'TENANT', name: 'Jane Tenant', status: 'VIEWED' },
  parties: [
    { role: 'TENANT', status: 'VIEWED', signedAt: null },
    { role: 'LANDLORD', status: 'SIGNED', signedAt: '2026-12-01T00:00:00.000Z' },
  ],
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/sign/token-123']}>
      <Routes>
        <Route path="/sign/:token" element={<PublicSignPage />} />
      </Routes>
    </MemoryRouter>
  );

describe('PublicSignPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows the document and requires a typed name and consent', async () => {
    mockView.mockResolvedValue({ kind: 'success', envelope });
    renderPage();

    expect(await screen.findByText(/review your lease/i)).toBeInTheDocument();
    expect(screen.getByText(/1 Main St/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign document/i })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/your full name/i), {
      target: { value: 'Jane Tenant' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: /sign document/i })).toBeEnabled();
  });

  it('records a signature and switches to the completed state', async () => {
    mockView.mockResolvedValue({ kind: 'success', envelope });
    mockSign.mockResolvedValue({
      kind: 'success',
      envelope: {
        ...envelope,
        status: 'COMPLETED',
        completedAt: '2026-12-04T00:00:00.000Z',
        signer: { ...envelope.signer, status: 'SIGNED' },
      },
    });
    renderPage();

    fireEvent.change(await screen.findByLabelText(/your full name/i), {
      target: { value: 'Jane Tenant' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /sign document/i }));

    await waitFor(() =>
      expect(screen.getByText(/your signature has been recorded/i)).toBeInTheDocument()
    );
    expect(mockSign).toHaveBeenCalledWith('token-123', {
      typedName: 'Jane Tenant',
      consent: true,
    });
  });

  it('explains an invalid link without rendering the document', async () => {
    mockView.mockResolvedValue({
      kind: 'notFound',
      message: 'This signing link is not valid. Ask the property manager for a new one.',
    });
    renderPage();

    expect(await screen.findByText(/this link cannot be opened/i)).toBeInTheDocument();
    expect(screen.getByText(/not valid/i)).toBeInTheDocument();
  });
});
