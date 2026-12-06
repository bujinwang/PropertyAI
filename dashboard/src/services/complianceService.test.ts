/**
 * Contract tests for the dashboard compliance client. The axios instance is
 * mocked, so these assert URL/params/body wiring and envelope unwrapping — not
 * the backend's behaviour.
 */
jest.mock('./api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

import api from './api';
import { complianceService } from './complianceService';

const mockedGet = api.get as unknown as jest.Mock;
const mockedPost = api.post as unknown as jest.Mock;

const envelope = <T>(data: T) => ({ data: { success: true, data } });

describe('complianceService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('lists criteria and forwards rentalId as a query param', async () => {
    mockedGet.mockResolvedValue(envelope([{ id: 'criteria-1' }]));

    await expect(complianceService.listCriteria('rental-1')).resolves.toEqual([
      { id: 'criteria-1' },
    ]);
    expect(mockedGet).toHaveBeenCalledWith('/compliance/screening-criteria', {
      params: { rentalId: 'rental-1' },
    });
  });

  it('returns null when the rental has no active criteria', async () => {
    mockedGet.mockResolvedValue(envelope(null));

    await expect(complianceService.getActiveCriteria('rental-1')).resolves.toBeNull();
    expect(mockedGet).toHaveBeenCalledWith('/compliance/screening-criteria/active', {
      params: { rentalId: 'rental-1' },
    });
  });

  it('creates criteria from the caller payload', async () => {
    const payload = {
      rentalId: 'rental-1',
      version: 3,
      writtenById: 'user-1',
      minCreditScore: 620,
    };
    mockedPost.mockResolvedValue(envelope({ id: 'criteria-3', ...payload }));

    const created = await complianceService.createCriteria(payload);

    expect(created.id).toBe('criteria-3');
    expect(mockedPost).toHaveBeenCalledWith('/compliance/screening-criteria', payload);
  });

  it('approves criteria for the rental in the body', async () => {
    mockedPost.mockResolvedValue(
      envelope({ id: 'criteria-3', approvedById: 'user-2', approvedAt: '2026-02-01T12:00:00.000Z' })
    );

    const approved = await complianceService.approveCriteria('criteria-3', 'rental-1');

    expect(approved.approvedById).toBe('user-2');
    expect(mockedPost).toHaveBeenCalledWith(
      '/compliance/screening-criteria/criteria-3/approve',
      { rentalId: 'rental-1' }
    );
  });

  it('activates criteria with the rental id in the body', async () => {
    mockedPost.mockResolvedValue(envelope({ id: 'criteria-2', isActive: true }));

    await complianceService.activateCriteria('criteria-2', 'rental-1');

    expect(mockedPost).toHaveBeenCalledWith(
      '/compliance/screening-criteria/criteria-2/activate',
      { rentalId: 'rental-1' }
    );
  });

  it('creates a decision with a rationale', async () => {
    const payload = {
      screeningReportId: 'report-1',
      decision: 'REJECTED' as const,
      decidedById: 'user-1',
      rationale: 'Income below policy',
      aiAssisted: false,
    };
    mockedPost.mockResolvedValue(envelope({ id: 'decision-1', ...payload }));

    await complianceService.createDecision(payload);

    expect(mockedPost).toHaveBeenCalledWith('/compliance/screening-decisions', payload);
  });

  it('advances an adverse action notice without a body', async () => {
    mockedPost.mockResolvedValue(envelope({ id: 'notice-1', stage: 'ADVERSE' }));

    await expect(complianceService.advanceNotice('notice-1')).resolves.toMatchObject({
      stage: 'ADVERSE',
    });
    expect(mockedPost).toHaveBeenCalledWith('/compliance/adverse-action/notice-1/advance');
  });

  it('sends rentalId as both path and query on the audit trail', async () => {
    mockedGet.mockResolvedValue(envelope([{ id: 'audit-1' }]));

    await complianceService.getRentalAuditTrail('rental-1', {
      from: '2026-01-01T00:00:00.000Z',
    });

    expect(mockedGet).toHaveBeenCalledWith('/compliance/fair-housing-audit/rental-1', {
      params: { rentalId: 'rental-1', from: '2026-01-01T00:00:00.000Z' },
    });
  });

  it('unwraps paginated disclosures', async () => {
    mockedGet.mockResolvedValue({
      data: {
        success: true,
        data: [{ id: 'disclosure-1' }],
        pagination: { total: 1, limit: 10, offset: 0 },
      },
    });

    const page = await complianceService.listDisclosures({ acknowledged: false, limit: 10 });

    expect(page.items).toHaveLength(1);
    expect(page.pagination).toEqual({ total: 1, limit: 10, offset: 0 });
    expect(mockedGet).toHaveBeenCalledWith('/ai/disclosures', {
      params: { acknowledged: false, limit: 10 },
    });
  });

  it('unwraps the disclosure banner array', async () => {
    mockedGet.mockResolvedValue(envelope([{ id: 'disclosure-1', acknowledgmentRequired: true }]));

    const banner = await complianceService.getDisclosureBanner();

    expect(banner[0].acknowledgmentRequired).toBe(true);
    expect(mockedGet).toHaveBeenCalledWith('/ai/disclosures/banner');
  });

  it('acknowledges a disclosure with an empty POST body', async () => {
    mockedPost.mockResolvedValue(envelope({ id: 'disclosure-1', acknowledgedAt: '2026-01-01' }));

    await complianceService.acknowledgeDisclosure('disclosure-1');

    expect(mockedPost).toHaveBeenCalledWith('/ai/disclosures/disclosure-1/acknowledge');
  });

  it('filters flags by status and forwards an optional resolve note', async () => {
    mockedGet.mockResolvedValue(envelope([{ id: 'flag-1' }]));
    mockedPost.mockResolvedValue(envelope({ id: 'flag-1', status: 'RESOLVED' }));

    await complianceService.listFairHousingFlags('rental-1', 'OPEN');
    await complianceService.resolveFairHousingFlag('flag-1', 'Fixed the listing copy');

    expect(mockedGet).toHaveBeenCalledWith('/compliance/flags/rental-1', {
      params: { status: 'OPEN' },
    });
    expect(mockedPost).toHaveBeenCalledWith('/compliance/flags/flag-1/resolve', {
      note: 'Fixed the listing copy',
    });
  });

  it('runs a scan with the minimal payload and lists scans with their actor', async () => {
    mockedPost.mockResolvedValue(
      envelope({ id: 'scan-1', rentalId: 'rental-1', status: 'PASSED' })
    );
    mockedGet.mockResolvedValue(envelope([{ id: 'scan-1', ScannedBy: null }]));

    const scan = await complianceService.runComplianceScan({ rentalId: 'rental-1' });
    const scans = await complianceService.listComplianceScans('rental-1');

    expect(scan.status).toBe('PASSED');
    expect(mockedPost).toHaveBeenCalledWith('/compliance/scans', { rentalId: 'rental-1' });
    expect(scans[0].ScannedBy).toBeNull();
    expect(mockedGet).toHaveBeenCalledWith('/compliance/scans/rental-1');
  });

  it('surfaces the backend message when success is false', async () => {
    mockedGet.mockResolvedValue({
      data: { success: false, message: 'Criteria not found for this rental' },
    });

    await expect(complianceService.getActiveCriteria('rental-1')).rejects.toThrow(
      'Criteria not found for this rental'
    );
  });

  it('rethrows transport errors unchanged', async () => {
    const failure = Object.assign(new Error('Request failed with status code 404'), {
      response: { status: 404 },
    });
    mockedGet.mockRejectedValue(failure);

    await expect(complianceService.getDecision('missing')).rejects.toBe(failure);
    expect(console.error).toHaveBeenCalled();
  });
});
