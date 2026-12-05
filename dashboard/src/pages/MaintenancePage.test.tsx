import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import MaintenancePage from './MaintenancePage';
import {
  dispatchVendor,
  getTriage,
  listMaintenanceRequests,
  runTriage,
  type Triage,
} from '../services/maintenanceTriageService';

jest.mock('../services/maintenanceTriageService', () => ({
  listMaintenanceRequests: jest.fn(),
  getTriage: jest.fn(),
  runTriage: jest.fn(),
  dispatchVendor: jest.fn(),
}));

const mockedList = listMaintenanceRequests as jest.Mock;
const mockedGet = getTriage as jest.Mock;
const mockedRun = runTriage as jest.Mock;
const mockedDispatch = dispatchVendor as jest.Mock;

const requestRow = {
  id: 'request-1',
  title: 'Smell of gas in the kitchen',
  description: 'I can smell gas near the stove.',
  status: 'OPEN',
  priority: 'MEDIUM' as const,
  createdAt: '2026-12-05T10:00:00.000Z',
  updatedAt: '2026-12-05T10:00:00.000Z',
  Rental: { id: 'rental-1', title: 'Unit 4B' },
};

const triage: Triage = {
  id: 'triage-1',
  maintenanceRequestId: 'request-1',
  version: '1.0.0',
  severity: 'EMERGENCY',
  recommendedPriority: 'EMERGENCY',
  category: 'Plumbing',
  responseTargetHours: 1,
  summary: 'Emergency Plumbing request. Matched: gas leak or smell of gas.',
  signals: [
    {
      ruleId: 'GAS_LEAK',
      label: 'Gas leak or smell of gas',
      severity: 'EMERGENCY',
      category: 'Plumbing',
      field: 'title',
      excerpt: 'smell of gas',
    },
  ],
  safetyFlags: ['GAS_LEAK'],
  vendorCandidates: [
    {
      vendorId: 'vendor-1',
      name: 'Ace Plumbing',
      score: 0.88,
      specialty: 'PLUMBING',
      serviceAreaMatch: true,
      averageRating: 4.6,
      ratingCount: 4,
      openWorkOrders: 1,
      hourlyRate: 95,
      reasons: ['Specialty matches Plumbing', 'Service area covers this property'],
    },
  ],
  recommendedVendorId: 'vendor-1',
  requestUpdatedAt: '2026-12-05T10:00:00.000Z',
  aiAssisted: false,
  stale: false,
  createdAt: '2026-12-05T10:00:00.000Z',
  updatedAt: '2026-12-05T10:00:00.000Z',
};

describe('MaintenancePage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedList.mockResolvedValue({ kind: 'success', requests: [requestRow] });
    mockedGet.mockResolvedValue({ kind: 'success', triage });
  });

  it('loads the request list, selects the first request and shows its triage', async () => {
    render(<MaintenancePage />);

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Smell of gas in the kitchen' })).toBeInTheDocument()
    );
    expect(mockedGet).toHaveBeenCalledWith('request-1');
    await waitFor(() =>
      expect(screen.getByText(/Emergency Plumbing request/)).toBeInTheDocument()
    );
    expect(screen.getAllByText('EMERGENCY').length).toBeGreaterThan(0);
    expect(screen.getByText('Ace Plumbing')).toBeInTheDocument();
    expect(screen.getByText(/Specialty matches Plumbing/)).toBeInTheDocument();
  });

  it('offers a run button when the request has no saved triage', async () => {
    mockedGet.mockResolvedValue({ kind: 'notTriaged' });
    mockedRun.mockResolvedValue({ kind: 'success', triage });

    render(<MaintenancePage />);

    await waitFor(() =>
      expect(screen.getByText(/has not been triaged yet/i)).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run triage' }));

    await waitFor(() => expect(mockedRun).toHaveBeenCalledWith('request-1'));
    expect(await screen.findByText(/Emergency Plumbing request/)).toBeInTheDocument();
  });

  it('dispatches the recommended vendor after confirmation', async () => {
    mockedDispatch.mockResolvedValue({
      kind: 'success',
      dispatch: {
        workOrderId: 'wo-1',
        assignmentId: 'assignment-1',
        vendorId: 'vendor-1',
        vendorName: 'Ace Plumbing',
      },
    });

    render(<MaintenancePage />);

    await waitFor(() => expect(screen.getByText('Ace Plumbing')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Dispatch selected vendor' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dispatch' }));

    await waitFor(() => expect(mockedDispatch).toHaveBeenCalledWith('request-1', 'vendor-1'));
    expect(await screen.findByText(/Work order wo-1 created for Ace Plumbing/)).toBeInTheDocument();
  });
});
