jest.mock('./api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));

import api from './api';
import {
  dispatchVendor,
  getTriage,
  listMaintenanceRequests,
  runTriage,
  type Triage,
} from './maintenanceTriageService';

const mockedGet = api.get as unknown as jest.Mock;
const mockedPost = api.post as unknown as jest.Mock;

const httpError = (status: number, data: unknown) => ({ response: { status, data } });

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
      reasons: ['Specialty matches Plumbing'],
    },
  ],
  recommendedVendorId: 'vendor-1',
  requestUpdatedAt: '2026-12-05T10:00:00.000Z',
  aiAssisted: false,
  stale: false,
  createdAt: '2026-12-05T10:00:00.000Z',
  updatedAt: '2026-12-05T10:00:00.000Z',
};

describe('maintenanceTriageService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it('unwraps the request collection from GET /maintenance', async () => {
    mockedGet.mockResolvedValue({ data: { data: [{ id: 'request-1', title: 'Gas smell' }] } });

    const result = await listMaintenanceRequests();

    expect(mockedGet).toHaveBeenCalledWith('/maintenance');
    expect(result).toMatchObject({ kind: 'success' });
    if (result.kind === 'success') expect(result.requests).toHaveLength(1);
  });

  it('maps a missing triage row to notTriaged instead of an error', async () => {
    mockedGet.mockRejectedValue(
      httpError(404, { success: false, error: { code: 'TRIAGE_NOT_FOUND', message: 'Not triaged yet.' } })
    );

    await expect(getTriage('request-1')).resolves.toEqual({ kind: 'notTriaged' });
  });

  it('unwraps a saved triage', async () => {
    mockedGet.mockResolvedValue({ data: { success: true, data: { triage } } });

    const result = await getTriage('request-1');

    expect(result).toEqual({ kind: 'success', triage });
  });

  it('POSTs to the triage endpoint and returns the new classification', async () => {
    mockedPost.mockResolvedValue({ data: { success: true, data: { triage } } });

    const result = await runTriage('request-1');

    expect(mockedPost).toHaveBeenCalledWith('/maintenance/request-1/triage');
    expect(result).toEqual({ kind: 'success', triage });
  });

  it('sends the chosen vendor when dispatching and omits the body otherwise', async () => {
    const dispatch = { workOrderId: 'wo-1', assignmentId: 'a-1', vendorId: 'vendor-1', vendorName: 'Ace Plumbing' };
    mockedPost.mockResolvedValue({ data: { success: true, data: dispatch } });

    const chosen = await dispatchVendor('request-1', 'vendor-1');
    expect(mockedPost).toHaveBeenCalledWith('/maintenance/request-1/dispatch', { vendorId: 'vendor-1' });
    expect(chosen).toEqual({ kind: 'success', dispatch });

    await dispatchVendor('request-1');
    expect(mockedPost).toHaveBeenLastCalledWith('/maintenance/request-1/dispatch', {});
  });

  it('maps tenancy, conflict and closed-window failures without throwing', async () => {
    mockedGet.mockRejectedValueOnce(httpError(403, { error: { message: 'Forbidden' } }));
    await expect(getTriage('request-1')).resolves.toMatchObject({ kind: 'forbidden' });

    mockedPost.mockRejectedValueOnce(
      httpError(409, { error: { code: 'WORK_ORDER_EXISTS', message: 'A work order already exists.' } })
    );
    await expect(dispatchVendor('request-1', 'vendor-1')).resolves.toMatchObject({
      kind: 'conflict',
      code: 'WORK_ORDER_EXISTS',
    });

    mockedPost.mockRejectedValueOnce(
      httpError(422, { error: { code: 'NO_VENDOR_AVAILABLE', message: 'No vendor selected.' } })
    );
    await expect(dispatchVendor('request-1')).resolves.toMatchObject({
      kind: 'invalid',
      code: 'NO_VENDOR_AVAILABLE',
    });
  });
});
