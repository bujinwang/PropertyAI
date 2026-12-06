/**
 * Contract tests for the dashboard screening client. The axios instance is
 * mocked, so these assert URL/params/body wiring, envelope unwrapping, and the
 * discriminated failure results the panel relies on — not backend behaviour.
 */
jest.mock('./api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

import api from './api';
import screeningService from './screeningService';

const mockedGet = api.get as unknown as jest.Mock;
const mockedPost = api.post as unknown as jest.Mock;

const envelope = <T>(data: T) => ({ data: { success: true, data } });

const httpError = (status: number, message: string) =>
  Object.assign(new Error('Request failed with status code ' + status), {
    response: { status, data: { success: false, message } },
  });

const summary = {
  id: 'application-1',
  status: 'PENDING' as const,
  appliedDate: '2026-02-01T12:00:00.000Z',
  applicant: { id: 'user-1', name: 'Ada Lovelace', email: 'ada@example.com' },
  criteria: { id: 'criteria-1', version: 3, isActive: true },
  report: {
    id: 'report-1',
    provider: 'EXAMPLE_CRA',
    score: 700,
    createdAt: '2026-02-01T12:05:00.000Z',
    criteriaVersion: 3,
  },
  decision: null,
  notices: [],
  canDecide: true,
};

describe('screeningService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('unwraps the queue items and forwards rentalId as a query param', async () => {
    mockedGet.mockResolvedValue(envelope({ items: [summary] }));

    const result = await screeningService.listCases('rental-1');

    expect(result).toEqual({ ok: true, data: [summary] });
    expect(mockedGet).toHaveBeenCalledWith('/screening', {
      params: { rentalId: 'rental-1' },
    });
  });

  it('normalizes a queue response with no items array to an empty list', async () => {
    mockedGet.mockResolvedValue(envelope({}));

    const result = await screeningService.listCases('rental-1');

    expect(result).toEqual({ ok: true, data: [] });
  });

  it('loads a case file and encodes the application id', async () => {
    const caseFile = { application: { id: 'application 1' }, evaluation: null };
    mockedGet.mockResolvedValue(envelope(caseFile));

    const result = await screeningService.getCase('application 1');

    expect(result).toEqual({ ok: true, data: caseFile });
    expect(mockedGet).toHaveBeenCalledWith('/screening/application%201');
  });

  it('records a decision with the caller payload and never sends decidedById', async () => {
    const payload = {
      decision: 'REJECTED' as const,
      rationale: 'Income below the published threshold',
      individualizedAssessment: 'Reviewed the record and mitigating evidence',
      aiAssisted: false,
      modelVersion: 'screening-eval-1.0.0',
    };
    const response = {
      decision: { id: 'decision-1', decision: 'REJECTED' },
      case: { application: { id: 'application-1' }, decision: { id: 'decision-1' } },
    };
    mockedPost.mockResolvedValue(envelope(response));

    const result = await screeningService.recordDecision('application-1', payload);

    expect(result).toEqual({ ok: true, data: response });
    expect(mockedPost).toHaveBeenCalledWith(
      '/screening/application-1/decision',
      payload
    );
    expect(mockedPost.mock.calls[0][1]).not.toHaveProperty('decidedById');
  });

  it('reviews a denial with the caller note and never sends a reviewer id', async () => {
    const response = { decision: { id: 'decision-1', decision: 'REJECTED' }, case: {} };
    mockedPost.mockResolvedValue(envelope(response));

    const result = await screeningService.reviewDecision('application-1', {
      reviewNote: 'Independent review confirms the stated reason.',
    });

    expect(result).toEqual({ ok: true, data: response });
    expect(mockedPost).toHaveBeenCalledWith(
      '/screening/application-1/decision/review',
      { reviewNote: 'Independent review confirms the stated reason.' }
    );
    expect(mockedPost.mock.calls[0][1]).not.toHaveProperty('reviewedById');
  });

  it('returns a conflict result with the backend guardrail message on 409', async () => {
    const guardrail =
      'A decision is already recorded for this screening report. Decision records are immutable.';
    mockedPost.mockRejectedValue(httpError(409, guardrail));

    const result = await screeningService.recordDecision('application-1', {
      decision: 'RECOMMENDED',
    });

    expect(result).toEqual({
      ok: false,
      kind: 'conflict',
      status: 409,
      message: guardrail,
    });
    expect(console.error).toHaveBeenCalled();
  });

  it('classifies permission failures instead of throwing', async () => {
    mockedGet.mockRejectedValue(httpError(403, 'You cannot access this rental'));

    const result = await screeningService.getCase('application-1');

    expect(result).toEqual({
      ok: false,
      kind: 'forbidden',
      status: 403,
      message: 'You cannot access this rental',
    });
  });

  it('falls back to status copy when a 404 body has no message', async () => {
    mockedGet.mockRejectedValue(
      Object.assign(new Error('Not Found'), { response: { status: 404 } })
    );

    const result = await screeningService.getCase('missing');

    expect(result).toEqual({
      ok: false,
      kind: 'not_found',
      status: 404,
      message: 'The screening record could not be found.',
    });
  });

  it('classifies a transport failure with no response as network', async () => {
    mockedGet.mockRejectedValue(new Error('Network Error'));

    const result = await screeningService.listCases('rental-1');

    expect(result).toEqual({
      ok: false,
      kind: 'network',
      status: null,
      message: 'Failed to load the screening queue',
    });
    expect(mockedGet).toHaveBeenCalledWith('/screening', {
      params: { rentalId: 'rental-1' },
    });
  });

  it('surfaces the message from an unsuccessful envelope', async () => {
    mockedGet.mockResolvedValue({ data: { success: false, message: 'Rental not found' } });

    const result = await screeningService.getCase('application-1');

    expect(result).toEqual({
      ok: false,
      kind: 'unknown',
      status: 200,
      message: 'Rental not found',
    });
  });

  it('runs the fair-housing report with only rentalId when no range is given', async () => {
    const report = { rentalId: 'rental-1', totals: { decisions: 0 }, warnings: [] };
    mockedGet.mockResolvedValue(envelope(report));

    const result = await screeningService.runFairHousingReport('rental-1');

    expect(result).toEqual({ ok: true, data: report });
    expect(mockedGet).toHaveBeenCalledWith('/compliance/fair-housing-report', {
      params: { rentalId: 'rental-1' },
    });
  });

  it('forwards an explicit from/to range to the fair-housing report', async () => {
    mockedGet.mockResolvedValue(envelope({ rentalId: 'rental-1' }));

    await screeningService.runFairHousingReport('rental-1', {
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-31T23:59:59.999Z',
    });

    expect(mockedGet).toHaveBeenCalledWith('/compliance/fair-housing-report', {
      params: {
        rentalId: 'rental-1',
        from: '2026-01-01T00:00:00.000Z',
        to: '2026-01-31T23:59:59.999Z',
      },
    });
  });
});
