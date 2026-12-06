import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import ScreeningCasePanel from './ScreeningCasePanel';
import screeningService from '../../services/screeningService';
import type { ScreeningCaseFile, ScreeningCaseSummary } from '../../types/screening';
import type { ScreeningCriteria } from '../../types/compliance';

jest.mock('../../services/screeningService', () => ({
  __esModule: true,
  default: {
    listCases: jest.fn(),
    getCase: jest.fn(),
    recordDecision: jest.fn(),
    reviewDecision: jest.fn(),
    runFairHousingReport: jest.fn(),
  },
}));

jest.mock('../../contexts/AuthContext', () => ({
  __esModule: true,
  useAuth: () => ({ user: { id: 'reviewer-1', email: 'reviewer@example.com' } }),
}));

const mockedService = screeningService as jest.Mocked<typeof screeningService>;

const criteria: ScreeningCriteria = {
  id: 'criteria-1',
  rentalId: 'rental-1',
  version: 3,
  isActive: true,
  minCreditScore: 620,
  maxRentToIncome: 0.4,
  maxEvictions: 0,
  criminalPolicy: 'Case-by-case individualized assessment',
  incomeVerifiedBy: 'Pay stubs',
  petPolicy: null,
  occupancyStandard: null,
  writtenById: 'user-1',
  approvedById: 'user-2',
  approvedAt: '2026-01-02T00:00:00.000Z',
  effectiveFrom: '2026-01-01T00:00:00.000Z',
};

const summary: ScreeningCaseSummary = {
  id: 'application-1',
  status: 'PENDING',
  appliedDate: '2026-02-01T12:00:00.000Z',
  applicant: { id: 'applicant-1', name: 'Ada Lovelace', email: 'ada@example.com' },
  criteria: { id: criteria.id, version: criteria.version, isActive: true },
  report: {
    id: 'report-1',
    provider: 'Example Bureau',
    score: 720,
    createdAt: '2026-02-02T12:00:00.000Z',
    criteriaVersion: 3,
  },
  decision: null,
  notices: [],
  canDecide: true,
  canReview: false,
};

const buildCase = (overrides: Partial<ScreeningCaseFile> = {}): ScreeningCaseFile => ({
  application: {
    id: 'application-1',
    status: 'PENDING',
    appliedDate: '2026-02-01T12:00:00.000Z',
    notes: null,
    applicant: { id: 'applicant-1', name: 'Ada Lovelace', email: 'ada@example.com' },
    rental: {
      id: 'rental-1',
      title: 'Maple Court',
      address: '10 Maple St',
      city: 'Springfield',
      state: 'IL',
      rent: 2000,
    },
  },
  pinnedCriteria: criteria,
  report: {
    id: 'report-1',
    provider: 'Example Bureau',
    permissiblePurpose: 'Tenant screening',
    score: 720,
    scoreFactors: null,
    creditSummary: null,
    criminalRecords: [],
    evictionRecords: [],
    rawReportUrl: null,
    createdAt: '2026-02-02T12:00:00.000Z',
    criteria,
    consent: { id: 'consent-1', type: 'SCREENING', agreedAt: '2026-02-01T12:00:00.000Z' },
  },
  decision: null,
  notices: [],
  evaluation: {
    version: '1.0.0',
    evaluatedAt: '2026-02-02T12:00:00.000Z',
    criteria: {
      id: criteria.id,
      version: criteria.version,
      minCreditScore: criteria.minCreditScore,
      maxRentToIncome: criteria.maxRentToIncome,
      maxEvictions: criteria.maxEvictions,
      criminalPolicy: criteria.criminalPolicy,
      incomeVerifiedBy: criteria.incomeVerifiedBy,
    },
    rent: 2000,
    monthlyIncome: 6000,
    criminalHistoryPresent: false,
    recommendation: 'MEETS_CRITERIA',
    factors: [
      {
        code: 'CREDIT_SCORE',
        label: 'Credit score',
        status: 'PASS',
        observed: 720,
        threshold: 620,
        detail: 'Equifax score meets the published minimum.',
      },
    ],
    adverseReasons: [],
    missingFacts: [],
    note: 'Deterministic worksheet.',
  },
  evaluationIssue: null,
  evaluationVersion: '1.0.0',
  ...overrides,
});

describe('ScreeningCasePanel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedService.listCases.mockResolvedValue({ ok: true, data: [summary] });
  });

  it('renders the queue with applicant, report, criteria and decision state', async () => {
    render(<ScreeningCasePanel rentalId="rental-1" />);

    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.getByText('ada@example.com')).toBeInTheDocument();
    expect(screen.getByText('Example Bureau')).toBeInTheDocument();
    expect(screen.getByText('720')).toBeInTheDocument();
    expect(screen.getByText('v3')).toBeInTheDocument();
    expect(screen.getByText('Awaiting decision')).toBeInTheDocument();
    expect(mockedService.listCases).toHaveBeenCalledWith('rental-1');
  });

  it('opens a case and renders the worksheet and decision aid', async () => {
    mockedService.getCase.mockResolvedValue({ ok: true, data: buildCase() });
    render(<ScreeningCasePanel rentalId="rental-1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));

    expect(await screen.findByText('Pinned criteria')).toBeInTheDocument();
    expect(screen.getByText('Screening report')).toBeInTheDocument();
    expect(screen.getByText('Evaluation worksheet')).toBeInTheDocument();
    expect(screen.getByText('Credit score')).toBeInTheDocument();
    expect(screen.getByText(/The worksheet is a decision aid/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record approval' })).toBeEnabled();
    expect(mockedService.getCase).toHaveBeenCalledWith('application-1');
  });

  it('enforces the denial fields and surfaces a 409 guardrail message', async () => {
    const criminalCase = buildCase({
      report: {
        ...buildCase().report!,
        criminalRecords: [{ offense: 'misdemeanor' }],
      },
      evaluation: {
        ...buildCase().evaluation!,
        criminalHistoryPresent: true,
        recommendation: 'MANUAL_REVIEW',
        adverseReasons: [
          { code: 'CREDIT_SCORE', label: 'Credit score below minimum', detail: 'Score 590 < 620.' },
        ],
      },
    });
    mockedService.getCase.mockResolvedValue({ ok: true, data: criminalCase });
    mockedService.recordDecision.mockResolvedValue({
      ok: false,
      kind: 'conflict',
      status: 409,
      message:
        'The report contains criminal history. HUD guidance requires a recorded individualized assessment before an adverse decision.',
    });
    const showToast = jest.fn();

    render(<ScreeningCasePanel rentalId="rental-1" showToast={showToast} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    fireEvent.click(await screen.findByLabelText('Deny (adverse action)'));

    expect(await screen.findByLabelText(/Individualized assessment/)).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Record denial' });
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Rationale/), {
      target: { value: 'Credit score below the published minimum.' },
    });
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Individualized assessment/), {
      target: { value: 'Record is old and unrelated to tenancy.' },
    });
    expect(submit).toBeEnabled();

    fireEvent.click(submit);

    const message =
      'The report contains criminal history. HUD guidance requires a recorded individualized assessment before an adverse decision.';
    await waitFor(() => {
      expect(screen.getByText(message)).toBeInTheDocument();
    });
    expect(showToast).toHaveBeenCalledWith(message, 'error');
    expect(mockedService.recordDecision).toHaveBeenCalledWith('application-1', {
      decision: 'REJECTED',
      rationale: 'Credit score below the published minimum.',
      individualizedAssessment: 'Record is old and unrelated to tenancy.',
      aiAssisted: false,
    });
  });
});
