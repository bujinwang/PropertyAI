/**
 * Contract tests for the market-analysis client. The axios instance is mocked,
 * so these assert URL/body wiring and the discriminated result mapping — not
 * the backend's comparable-set maths or summary generation.
 */
jest.mock('./api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

import api from './api';
import {
  analyzeMarket,
  computeRentDelta,
  describeMarket,
  pickHeadline,
  type MarketAnalysis,
  type MarketAnalysisFilters,
  type RentStat,
} from './marketAnalysisService';

const mockedPost = api.post as unknown as jest.Mock;

const envelope = <T>(data: T) => ({ data: { success: true, data } });

const filters: MarketAnalysisFilters = {
  city: 'Austin',
  state: 'TX',
  propertyType: 'APARTMENT',
  bedroomsMin: 2,
  bedroomsMax: 2,
  askingWindow: 90,
  achievedWindowMonths: 12,
};

const asking: RentStat = {
  sampleSize: 6,
  median: 1900,
  p25: 1750,
  p75: 2050,
  min: 1600,
  max: 2200,
};

const achieved: RentStat = {
  sampleSize: 4,
  median: 1850,
  p25: 1780,
  p75: 1950,
  min: 1700,
  max: 2000,
};

const analysis: MarketAnalysis = {
  subject: {
    rentalId: 'rental-1',
    city: 'Austin',
    state: 'TX',
    propertyType: 'APARTMENT',
    bedrooms: 2,
    bathrooms: 1.5,
    size: 980,
    rent: 2000,
    deposit: 2000,
  },
  filters,
  asking,
  achieved,
  rentPerSqft: { sampleSize: 6, median: 1.94 },
  summary: {
    text: 'Asking rents in Austin are clustered around $1,900 for two-bedroom units.',
    source: 'MODEL',
    grounding: { version: '1.0.0', passed: true, attempts: 1, violations: [] },
  },
  notes: ['Median is computed from the operator\u2019s own records.'],
};

const httpError = (status: number, data: unknown) => ({ response: { status, data } });

describe('marketAnalysisService.analyzeMarket', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('POSTs an ignored empty body and unwraps the 200 { success, data } envelope', async () => {
    mockedPost.mockResolvedValue(envelope(analysis));

    const result = await analyzeMarket('rental-1');

    expect(mockedPost).toHaveBeenCalledWith('/ai/listings/rental-1/market-analysis', {});
    expect(result.outcome).toBe('success');
    if (result.outcome !== 'success') throw new Error('Expected a success result');

    expect(result.data).toEqual(analysis);
    expect(result.data.asking?.median).toBe(1900);
    expect(result.data.summary.source).toBe('MODEL');
  });

  it('URL-encodes the rental id in the path', async () => {
    mockedPost.mockResolvedValue(envelope(analysis));

    await analyzeMarket('rental/with space');

    expect(mockedPost).toHaveBeenCalledWith(
      '/ai/listings/rental%2Fwith%20space/market-analysis',
      {}
    );
  });

  it('maps 409 INSUFFICIENT_COMPARABLES to insufficient, not an error', async () => {
    mockedPost.mockRejectedValue(
      httpError(409, {
        success: false,
        error: {
          code: 'INSUFFICIENT_COMPARABLES',
          message: 'Need at least 3 comparable rentals.',
          minimum: 3,
          sampleSize: 2,
          filters,
        },
      })
    );

    const result = await analyzeMarket('rental-1');

    expect(result.outcome).toBe('insufficient');
    if (result.outcome !== 'insufficient') throw new Error('Expected an insufficient result');

    expect(result.code).toBe('INSUFFICIENT_COMPARABLES');
    expect(result.message).toBe('Need at least 3 comparable rentals.');
    expect(result.minimum).toBe(3);
    expect(result.sampleSize).toBe(2);
    expect(result.filters).toEqual(filters);
  });

  it('keeps 409 insufficient when the body omits the counts and filters', async () => {
    mockedPost.mockRejectedValue(httpError(409, { success: false, error: {} }));

    const result = await analyzeMarket('rental-1');

    expect(result.outcome).toBe('insufficient');
    if (result.outcome !== 'insufficient') throw new Error('Expected an insufficient result');

    expect(result.code).toBe('INSUFFICIENT_COMPARABLES');
    expect(result.minimum).toBe(0);
    expect(result.sampleSize).toBe(0);
    expect(result.filters).toBeNull();
    expect(result.message).toMatch(/Not enough comparable rentals/);
  });

  it('normalizes partial 409 filters field by field', async () => {
    mockedPost.mockRejectedValue(
      httpError(409, {
        success: false,
        error: {
          code: 'INSUFFICIENT_COMPARABLES',
          minimum: 3,
          sampleSize: 1,
          filters: { city: 'Austin', bedroomsMin: 2, askingWindow: 90 },
        },
      })
    );

    const result = await analyzeMarket('rental-1');

    if (result.outcome !== 'insufficient') throw new Error('Expected an insufficient result');
    expect(result.filters).toEqual({
      city: 'Austin',
      state: null,
      propertyType: null,
      bedroomsMin: 2,
      bedroomsMax: null,
      askingWindow: 90,
      achievedWindowMonths: null,
    });
  });

  it('maps 401 to forbidden with the session-expired message', async () => {
    mockedPost.mockRejectedValue(httpError(401, { success: false }));

    await expect(analyzeMarket('rental-1')).resolves.toEqual({
      outcome: 'forbidden',
      message: 'Your session has expired. Sign in again to run market analysis.',
    });
  });

  it('maps 403 to forbidden with the backend message', async () => {
    mockedPost.mockRejectedValue(
      httpError(403, { success: false, error: { message: 'You do not have access to this rental.' } })
    );

    await expect(analyzeMarket('rental-1')).resolves.toEqual({
      outcome: 'forbidden',
      message: 'You do not have access to this rental.',
    });
  });

  it('maps 404 to notFound', async () => {
    mockedPost.mockRejectedValue(
      httpError(404, { success: false, message: 'Rental not found' })
    );

    await expect(analyzeMarket('missing-rental')).resolves.toEqual({
      outcome: 'notFound',
      message: 'Rental not found',
    });
  });

  it('maps 400 to invalid', async () => {
    mockedPost.mockRejectedValue(
      httpError(400, { success: false, message: 'rentalId is required' })
    );

    await expect(analyzeMarket('')).resolves.toEqual({
      outcome: 'invalid',
      message: 'rentalId is required',
    });
  });

  it('maps 502/503 to unavailable with the safe retry copy', async () => {
    mockedPost.mockRejectedValueOnce(httpError(502, { success: false }));
    await expect(analyzeMarket('rental-1')).resolves.toEqual({
      outcome: 'unavailable',
      message: 'Market analysis is unavailable right now. Try again in a moment.',
    });

    mockedPost.mockRejectedValueOnce(httpError(503, { success: false }));
    await expect(analyzeMarket('rental-1')).resolves.toEqual({
      outcome: 'unavailable',
      message: 'Market analysis is unavailable right now. Try again in a moment.',
    });
  });

  it('maps 500 to error with its status and message', async () => {
    mockedPost.mockRejectedValue(
      httpError(500, { success: false, error: { message: 'Comparable query failed.' } })
    );

    await expect(analyzeMarket('rental-1')).resolves.toEqual({
      outcome: 'error',
      status: 500,
      message: 'Comparable query failed.',
    });
  });

  it('maps a transport failure to error and logs it', async () => {
    mockedPost.mockRejectedValue(new Error('Network Error'));

    const result = await analyzeMarket('rental-1');

    expect(result).toEqual({
      outcome: 'error',
      status: null,
      message: 'Market analysis is unavailable right now.',
    });
    expect(console.error).toHaveBeenCalled();
  });

  it('rejects a 200 envelope that is not a success', async () => {
    mockedPost.mockResolvedValue({ data: { success: false, message: 'Nope' } });

    await expect(analyzeMarket('rental-1')).resolves.toEqual({
      outcome: 'error',
      status: null,
      message: 'Nope',
    });
  });

  it('rejects a 200 envelope with no data', async () => {
    mockedPost.mockResolvedValue({ data: { success: true } });

    await expect(analyzeMarket('rental-1')).resolves.toEqual({
      outcome: 'error',
      status: null,
      message: 'Market analysis returned an unexpected response.',
    });
  });
});

describe('marketAnalysisService.pickHeadline', () => {
  it('prefers asking rents when both series exist', () => {
    const headline = pickHeadline(analysis);
    expect(headline).not.toBeNull();
    expect(headline?.basis).toBe('ASKING');
    expect(headline?.stat).toBe(asking);
    expect(headline?.label).toBe('median asking rent');
  });

  it('falls back to signed leases when asking is null', () => {
    const headline = pickHeadline({ ...analysis, asking: null });
    expect(headline?.basis).toBe('ACHIEVED');
    expect(headline?.stat).toBe(achieved);
    expect(headline?.label).toBe('median signed-lease rent');
  });

  it('returns null when neither series exists', () => {
    expect(pickHeadline({ ...analysis, asking: null, achieved: null })).toBeNull();
  });
});

describe('marketAnalysisService.computeRentDelta', () => {
  it('reports a subject rent above the median', () => {
    const delta = computeRentDelta(2000, 1850);
    expect(delta).not.toBeNull();
    expect(delta?.absolute).toBe(150);
    expect(delta?.percent).toBeCloseTo(8.108, 2);
    expect(delta?.direction).toBe('above');
  });

  it('reports a subject rent below the median', () => {
    const delta = computeRentDelta(1700, 1850);
    expect(delta?.absolute).toBe(-150);
    expect(delta?.direction).toBe('below');
  });

  it('treats sub-dollar gaps as the same rent', () => {
    const delta = computeRentDelta(1850, 1850);
    expect(delta).toEqual({ absolute: 0, percent: 0, direction: 'at' });
  });

  it('returns null when the subject rent is missing', () => {
    expect(computeRentDelta(null, 1850)).toBeNull();
    expect(computeRentDelta(undefined, 1850)).toBeNull();
  });

  it('returns null when the median is missing or zero', () => {
    expect(computeRentDelta(2000, null)).toBeNull();
    expect(computeRentDelta(2000, 0)).toBeNull();
    expect(computeRentDelta(2000, Number.NaN)).toBeNull();
  });
});

describe('marketAnalysisService.describeMarket', () => {
  it('describes the full comparable set', () => {
    expect(describeMarket(filters)).toBe('Austin, TX \u00b7 Apartment \u00b7 2 bed');
  });

  it('formats a bedroom range and a minimum-only filter', () => {
    expect(
      describeMarket({ ...filters, city: null, state: null, propertyType: null, bedroomsMax: 3 })
    ).toBe('2\u20133 bed');
    expect(
      describeMarket({ ...filters, city: null, state: null, propertyType: null, bedroomsMax: null })
    ).toBe('2+ bed');
  });

  it('returns null when there is nothing to describe', () => {
    expect(describeMarket(null)).toBeNull();
    expect(
      describeMarket({
        city: null,
        state: null,
        propertyType: null,
        bedroomsMin: null,
        bedroomsMax: null,
        askingWindow: null,
        achievedWindowMonths: null,
      })
    ).toBeNull();
  });
});
