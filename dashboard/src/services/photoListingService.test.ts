/**
 * Contract tests for the photo-to-listing client. The axios instance is mocked,
 * so these assert URL/body wiring and the discriminated result mapping — not the
 * backend's vision provider call, prompt building, or fair-housing rules.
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
  analyzePhoto,
  applyFacts,
  listAnalyses,
  type PhotoAnalysis,
} from './photoListingService';

const mockedGet = api.get as unknown as jest.Mock;
const mockedPost = api.post as unknown as jest.Mock;

const envelope = <T>(data: T) => ({ data: { success: true, data } });

const httpError = (status: number, data: unknown) => ({ response: { status, data } });

const analysis: PhotoAnalysis = {
  id: 'pa-1',
  rentalId: 'rental-1',
  imageId: 7,
  imageUrl: '/uploads/listings/rental-1/front.jpg',
  provider: 'openai',
  model: 'gpt-4o',
  status: 'COMPLETED',
  roomType: 'LIVING_ROOM',
  condition: 'GOOD',
  lighting: 'BRIGHT',
  observations: [
    { label: 'Hardwood floors', category: 'FEATURE', confidence: 0.92 },
  ],
  proposedAmenities: ['Hardwood floors', 'Fireplace'],
  proposedAppliances: ['Refrigerator'],
  warnings: [],
  disclosureLabel: 'AI-extracted from photo',
  disclosureRequired: true,
  createdAt: '2026-12-06T17:00:00.000Z',
  completedAt: '2026-12-06T17:00:10.000Z',
  appliedAt: null,
  appliedAmenities: [],
  appliedAppliances: [],
};

const appliedAnalysis: PhotoAnalysis = {
  ...analysis,
  appliedAt: '2026-12-06T17:05:00.000Z',
  appliedAmenities: ['Hardwood floors'],
  appliedAppliances: ['Refrigerator'],
};

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('photoListingService.listAnalyses', () => {
  it('GETs the analyses path and unwraps data.items newest first', async () => {
    const older = { ...analysis, id: 'pa-2', createdAt: '2026-12-05T10:00:00.000Z' };
    mockedGet.mockResolvedValue(envelope({ items: [analysis, older] }));

    const result = await listAnalyses('rental-1');

    expect(mockedGet).toHaveBeenCalledWith('/ai/listings/rental-1/photos/analyses');
    expect(result.outcome).toBe('success');
    if (result.outcome !== 'success') throw new Error('Expected a success result');
    expect(result.items.map((item) => item.id)).toEqual(['pa-1', 'pa-2']);
    expect(result.items[0]).toEqual(analysis);
  });

  it('URL-encodes the rental id in the path', async () => {
    mockedGet.mockResolvedValue(envelope({ items: [] }));

    await listAnalyses('rental/with space');

    expect(mockedGet).toHaveBeenCalledWith(
      '/ai/listings/rental%2Fwith%20space/photos/analyses'
    );
  });

  it('drops malformed analysis rows instead of handing the panel broken entries', async () => {
    mockedGet.mockResolvedValue(
      envelope({ items: [analysis, null, { id: 42 }, 'nope'] })
    );

    const result = await listAnalyses('rental-1');

    if (result.outcome !== 'success') throw new Error('Expected a success result');
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe('pa-1');
  });

  it('treats a missing items array as an empty history', async () => {
    mockedGet.mockResolvedValue(envelope({}));

    await expect(listAnalyses('rental-1')).resolves.toEqual({
      outcome: 'success',
      items: [],
    });
  });

  it('maps 401 to forbidden with the session-expired message', async () => {
    mockedGet.mockRejectedValue(httpError(401, { success: false }));

    await expect(listAnalyses('rental-1')).resolves.toEqual({
      outcome: 'forbidden',
      message: 'Your session has expired. Sign in again to load photo analyses.',
    });
  });

  it('maps 403 to forbidden with the backend message', async () => {
    mockedGet.mockRejectedValue(
      httpError(403, { success: false, error: { message: 'You do not have access to this rental.' } })
    );

    await expect(listAnalyses('rental-1')).resolves.toEqual({
      outcome: 'forbidden',
      message: 'You do not have access to this rental.',
    });
  });

  it('maps 404 to notFound', async () => {
    mockedGet.mockRejectedValue(httpError(404, { success: false, message: 'Rental not found' }));

    await expect(listAnalyses('missing')).resolves.toEqual({
      outcome: 'notFound',
      message: 'Rental not found',
    });
  });

  it('maps a 200 envelope that is not a success to error', async () => {
    mockedGet.mockResolvedValue({ data: { success: false, message: 'Nope' } });

    await expect(listAnalyses('rental-1')).resolves.toEqual({
      outcome: 'error',
      status: null,
      message: 'Nope',
    });
  });

  it('maps 500 to error with its status and message', async () => {
    mockedGet.mockRejectedValue(
      httpError(500, { success: false, error: { message: 'Analysis query failed.' } })
    );

    await expect(listAnalyses('rental-1')).resolves.toEqual({
      outcome: 'error',
      status: 500,
      message: 'Analysis query failed.',
    });
  });

  it('maps a transport failure to error and logs it without throwing', async () => {
    mockedGet.mockRejectedValue(new Error('Network Error'));
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await listAnalyses('rental-1');

    expect(result).toEqual({
      outcome: 'error',
      status: null,
      message: 'Could not load photo analyses for this rental.',
    });
    expect(logged).toHaveBeenCalled();
  });
});

describe('photoListingService.analyzePhoto', () => {
  it('POSTs the analyze path and unwraps the analysis plus image', async () => {
    mockedPost.mockResolvedValue(
      envelope({
        analysis,
        image: { id: 7, url: '/uploads/listings/rental-1/front.jpg' },
      })
    );

    const result = await analyzePhoto('rental-1', 7);

    expect(mockedPost).toHaveBeenCalledWith('/ai/listings/rental-1/photos/7/analyze');
    expect(result).toEqual({
      outcome: 'success',
      analysis,
      image: { id: 7, url: '/uploads/listings/rental-1/front.jpg' },
    });
  });

  it('URL-encodes the rental id in the analyze path', async () => {
    mockedPost.mockResolvedValue(
      envelope({ analysis, image: { id: 7, url: '/uploads/a.jpg' } })
    );

    await analyzePhoto('rental/with space', 7);

    expect(mockedPost).toHaveBeenCalledWith(
      '/ai/listings/rental%2Fwith%20space/photos/7/analyze'
    );
  });

  it('maps 422 to blocked and preserves every violation field', async () => {
    mockedPost.mockRejectedValue(
      httpError(422, {
        success: false,
        error: {
          code: 'FAIR_HOUSING_VIOLATION',
          message: 'The photo implies a preference about who should live here.',
          violations: [
            {
              ruleId: 'FH-ADULTS_ONLY',
              code: 'ADULTS_ONLY',
              severity: 'HIGH',
              excerpt: 'ideal for young professionals',
              rationale: 'Implies an age preference.',
            },
          ],
        },
      })
    );

    await expect(analyzePhoto('rental-1', 7)).resolves.toEqual({
      outcome: 'blocked',
      message: 'The photo implies a preference about who should live here.',
      violations: [
        {
          ruleId: 'FH-ADULTS_ONLY',
          code: 'ADULTS_ONLY',
          severity: 'HIGH',
          excerpt: 'ideal for young professionals',
          rationale: 'Implies an age preference.',
        },
      ],
    });
  });

  it('accepts a top-level 422 body and defaults missing violation fields', async () => {
    mockedPost.mockRejectedValue(
      httpError(422, { code: 'FAIR_HOUSING_VIOLATION', violations: [{ excerpt: 'families only' }] })
    );

    const result = await analyzePhoto('rental-1', 7);

    expect(result.outcome).toBe('blocked');
    if (result.outcome !== 'blocked') throw new Error('Expected a blocked result');
    expect(result.message).toMatch(/fair-housing/);
    expect(result.violations).toEqual([{ severity: 'UNKNOWN', excerpt: 'families only' }]);
  });

  it('maps 503 PHOTO_ANALYSIS_NOT_CONFIGURED to unconfigured', async () => {
    mockedPost.mockRejectedValue(
      httpError(503, {
        success: false,
        error: { code: 'PHOTO_ANALYSIS_NOT_CONFIGURED', message: 'No vision provider.' },
      })
    );

    await expect(analyzePhoto('rental-1', 7)).resolves.toEqual({
      outcome: 'unconfigured',
      message: 'No vision provider.',
    });
  });

  it('falls back to the safe unconfigured copy when 503 has no body', async () => {
    mockedPost.mockRejectedValue(httpError(503, { success: false }));

    await expect(analyzePhoto('rental-1', 7)).resolves.toEqual({
      outcome: 'unconfigured',
      message: 'Photo fact extraction is not configured for this deployment.',
    });
  });

  it('maps any other 503 to unavailable', async () => {
    mockedPost.mockRejectedValue(
      httpError(503, { success: false, error: { code: 'SOMETHING_ELSE' } })
    );

    await expect(analyzePhoto('rental-1', 7)).resolves.toEqual({
      outcome: 'unavailable',
      message: 'Photo fact extraction is unavailable right now.',
    });
  });

  it('maps 502 to unavailable with the safe retry copy', async () => {
    mockedPost.mockRejectedValue(httpError(502, { success: false }));

    await expect(analyzePhoto('rental-1', 7)).resolves.toEqual({
      outcome: 'unavailable',
      message: 'Photo fact extraction is unavailable right now.',
    });
  });

  it('maps 403 to forbidden with the backend message', async () => {
    mockedPost.mockRejectedValue(
      httpError(403, { success: false, error: { message: 'Photo belongs to another rental.' } })
    );

    await expect(analyzePhoto('rental-1', 7)).resolves.toEqual({
      outcome: 'forbidden',
      message: 'Photo belongs to another rental.',
    });
  });

  it('maps 404 to notFound', async () => {
    mockedPost.mockRejectedValue(httpError(404, { success: false, message: 'Image not found' }));

    await expect(analyzePhoto('rental-1', 7)).resolves.toEqual({
      outcome: 'notFound',
      message: 'Image not found',
    });
  });

  it('maps another 4xx to invalid', async () => {
    mockedPost.mockRejectedValue(
      httpError(400, { success: false, error: { message: 'imageId is required' } })
    );

    await expect(analyzePhoto('rental-1', 0)).resolves.toEqual({
      outcome: 'invalid',
      message: 'imageId is required',
    });
  });

  it('maps 500 to error and never rejects', async () => {
    mockedPost.mockRejectedValue(
      httpError(500, { success: false, error: { message: 'Vision call crashed.' } })
    );

    await expect(analyzePhoto('rental-1', 7)).resolves.toEqual({
      outcome: 'error',
      status: 500,
      message: 'Vision call crashed.',
    });
  });

  it('maps a transport failure to error and logs it', async () => {
    mockedPost.mockRejectedValue(new Error('Network Error'));
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await analyzePhoto('rental-1', 7);

    expect(result).toEqual({
      outcome: 'error',
      status: null,
      message: 'Photo fact extraction failed.',
    });
    expect(logged).toHaveBeenCalled();
  });

  it('rejects a success envelope with no analysis row', async () => {
    mockedPost.mockResolvedValue({ data: { success: true, data: {} } });

    await expect(analyzePhoto('rental-1', 7)).resolves.toEqual({
      outcome: 'error',
      status: null,
      message: 'Photo fact extraction returned an unexpected response.',
    });
  });
});

describe('photoListingService.applyFacts', () => {
  it('POSTs only the selected facts and unwraps the applied analysis', async () => {
    mockedPost.mockResolvedValue(
      envelope({
        analysis: appliedAnalysis,
        rentalFacts: {
          amenities: ['Hardwood floors'],
          appliances: ['Refrigerator'],
        },
      })
    );

    const result = await applyFacts('rental-1', 'pa-1', {
      amenities: [' Hardwood floors '],
      appliances: ['Refrigerator'],
    });

    expect(mockedPost).toHaveBeenCalledWith(
      '/ai/listings/rental-1/photos/analyses/pa-1/apply',
      { amenities: ['Hardwood floors'], appliances: ['Refrigerator'] }
    );
    expect(result).toEqual({
      outcome: 'success',
      analysis: appliedAnalysis,
      rentalFacts: {
        amenities: ['Hardwood floors'],
        appliances: ['Refrigerator'],
      },
    });
  });

  it('omits an empty selected list from the body', async () => {
    mockedPost.mockResolvedValue(
      envelope({ analysis: appliedAnalysis, rentalFacts: { amenities: [], appliances: [] } })
    );

    await applyFacts('rental-1', 'pa-1', { amenities: [], appliances: [' Oven '] });

    expect(mockedPost).toHaveBeenCalledWith(
      '/ai/listings/rental-1/photos/analyses/pa-1/apply',
      { appliances: ['Oven'] }
    );
  });

  it('encodes the analysis id and never sends ids or image URLs', async () => {
    mockedPost.mockResolvedValue(
      envelope({ analysis: appliedAnalysis, rentalFacts: { amenities: [], appliances: [] } })
    );

    await applyFacts('rental/1', 'pa/1', { amenities: ['Pool'] });

    expect(mockedPost).toHaveBeenCalledWith(
      '/ai/listings/rental%2F1/photos/analyses/pa%2F1/apply',
      { amenities: ['Pool'] }
    );
  });

  it('maps 409 to conflict with the backend message', async () => {
    mockedPost.mockRejectedValue(
      httpError(409, { success: false, error: { code: 'ALREADY_APPLIED', message: 'Already applied.' } })
    );

    await expect(applyFacts('rental-1', 'pa-1', { amenities: ['Pool'] })).resolves.toEqual({
      outcome: 'conflict',
      message: 'Already applied.',
    });
  });

  it('maps 400 INVALID_FACTS to invalid', async () => {
    mockedPost.mockRejectedValue(
      httpError(400, {
        success: false,
        error: { code: 'INVALID_FACTS', message: 'Unknown amenity.' },
      })
    );

    await expect(applyFacts('rental-1', 'pa-1', { amenities: ['Nope'] })).resolves.toEqual({
      outcome: 'invalid',
      message: 'Unknown amenity.',
    });
  });

  it('maps 404 ANALYSIS_NOT_FOUND to notFound', async () => {
    mockedPost.mockRejectedValue(
      httpError(404, { success: false, error: { code: 'ANALYSIS_NOT_FOUND' } })
    );

    await expect(applyFacts('rental-1', 'missing', {})).resolves.toEqual({
      outcome: 'notFound',
      message: 'That analysis was not found.',
    });
  });

  it('maps 403 to forbidden', async () => {
    mockedPost.mockRejectedValue(
      httpError(403, { success: false, error: { message: 'You do not have access to this rental.' } })
    );

    await expect(applyFacts('rental-1', 'pa-1', { amenities: ['Pool'] })).resolves.toEqual({
      outcome: 'forbidden',
      message: 'You do not have access to this rental.',
    });
  });

  it('maps 500 to error without throwing', async () => {
    mockedPost.mockRejectedValue(
      httpError(500, { success: false, error: { message: 'Apply transaction failed.' } })
    );

    await expect(applyFacts('rental-1', 'pa-1', { amenities: ['Pool'] })).resolves.toEqual({
      outcome: 'error',
      status: 500,
      message: 'Apply transaction failed.',
    });
  });

  it('maps a transport failure to error and logs it', async () => {
    mockedPost.mockRejectedValue(new Error('Network Error'));
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await applyFacts('rental-1', 'pa-1', { amenities: ['Pool'] });

    expect(result).toEqual({
      outcome: 'error',
      status: null,
      message: 'The selected facts could not be applied.',
    });
    expect(logged).toHaveBeenCalled();
  });

  it('rejects a success envelope with no analysis row', async () => {
    mockedPost.mockResolvedValue({ data: { success: true, data: {} } });

    await expect(applyFacts('rental-1', 'pa-1', {})).resolves.toEqual({
      outcome: 'error',
      status: null,
      message: 'Applying facts returned an unexpected response.',
    });
  });
});
