/**
 * Contract tests for the virtual-staging client. The axios instance is mocked,
 * so these assert URL/body wiring and the discriminated result mapping — not
 * the backend's provider call, prompt building, or moderation rules.
 */
jest.mock('./api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
    // The real instance is created with baseURL ".../api"; resolveUploadUrl
    // needs it to strip the API prefix off the uploads path.
    defaults: { baseURL: 'http://localhost:3001/api' },
  },
}));

import api from './api';
import {
  fetchStagingImage,
  listSources,
  parseSourceItems,
  requestStaging,
  resolveUploadUrl,
  type StagedImage,
  type StagingRequestInput,
} from './stagingService';

const mockedGet = api.get as unknown as jest.Mock;
const mockedPost = api.post as unknown as jest.Mock;
const defaults = api.defaults as { baseURL?: string };
const ORIGINAL_BASE_URL = defaults.baseURL;

const envelope = <T>(data: T) => ({ data: { success: true, data } });

const httpError = (status: number, data: unknown) => ({ response: { status, data } });

const staged: StagedImage = {
  id: 'stage-1',
  status: 'COMPLETED',
  roomType: 'LIVING_ROOM',
  style: 'MODERN',
  disclosureLabel: 'Virtually staged',
  disclosureRequired: true,
  outputUrl: '/uploads/listings/rental-1/staged-stage-1.png',
  outputMimeType: 'image/png',
  provider: 'openai',
  model: 'gpt-image-1',
  createdAt: '2026-12-04T17:00:00.000Z',
  completedAt: '2026-12-04T17:00:20.000Z',
};

const baseInput: StagingRequestInput = {
  sourceImageId: 7,
  roomType: 'LIVING_ROOM',
  style: 'MODERN',
  notes: 'Add a light-grey sofa and a floor lamp.',
};

beforeEach(() => {
  jest.clearAllMocks();
  defaults.baseURL = ORIGINAL_BASE_URL;
});

afterEach(() => {
  jest.restoreAllMocks();
  defaults.baseURL = ORIGINAL_BASE_URL;
});

describe('stagingService.listSources', () => {
  it('GETs the sources path and unwraps the { success, data } envelope', async () => {
    mockedGet.mockResolvedValue(
      envelope({
        items: [
          { id: 7, url: '/uploads/listings/rental-1/front.jpg', isFeatured: true, createdAt: '2026-12-01T00:00:00.000Z' },
          { id: 8, url: '/uploads/listings/rental-1/kitchen.jpg', isFeatured: false, createdAt: '2026-12-02T00:00:00.000Z' },
        ],
      })
    );

    const result = await listSources('rental-1');

    expect(mockedGet).toHaveBeenCalledWith('/ai/listings/rental-1/staging/sources');
    expect(result.outcome).toBe('success');
    if (result.outcome !== 'success') throw new Error('Expected a success result');

    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toEqual({
      id: 7,
      url: '/uploads/listings/rental-1/front.jpg',
      isFeatured: true,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    expect(result.items[1].isFeatured).toBe(false);
  });

  it('URL-encodes the rental id in the path', async () => {
    mockedGet.mockResolvedValue(envelope({ items: [] }));

    await listSources('rental/with space');

    expect(mockedGet).toHaveBeenCalledWith(
      '/ai/listings/rental%2Fwith%20space/staging/sources'
    );
  });

  it('drops malformed source entries instead of handing the picker broken rows', async () => {
    mockedGet.mockResolvedValue(
      envelope({
        items: [
          { id: 7, url: '/uploads/a.jpg' },
          { id: 'not-a-number', url: '/uploads/b.jpg' },
          { id: 9, url: '   ' },
          { id: 10, url: 42 },
          null,
          'nope',
        ],
      })
    );

    const result = await listSources('rental-1');

    if (result.outcome !== 'success') throw new Error('Expected a success result');
    expect(result.items).toEqual([
      { id: 7, url: '/uploads/a.jpg', isFeatured: false, createdAt: '' },
    ]);
  });

  it('treats a missing items array as an empty photo list', async () => {
    mockedGet.mockResolvedValue(envelope({}));

    const result = await listSources('rental-1');

    expect(result).toEqual({ outcome: 'success', items: [] });
  });

  it('maps 401 to forbidden with the session-expired message', async () => {
    mockedGet.mockRejectedValue(httpError(401, { success: false }));

    await expect(listSources('rental-1')).resolves.toEqual({
      outcome: 'forbidden',
      message: 'Your session has expired. Sign in again to load the photo list.',
    });
  });

  it('maps 403 to forbidden with the backend message', async () => {
    mockedGet.mockRejectedValue(
      httpError(403, { success: false, error: { message: 'You do not have access to this rental.' } })
    );

    await expect(listSources('rental-1')).resolves.toEqual({
      outcome: 'forbidden',
      message: 'You do not have access to this rental.',
    });
  });

  it('maps 404 to notFound', async () => {
    mockedGet.mockRejectedValue(httpError(404, { success: false, message: 'Rental not found' }));

    await expect(listSources('missing')).resolves.toEqual({
      outcome: 'notFound',
      message: 'Rental not found',
    });
  });

  it('maps 400 to invalid', async () => {
    mockedGet.mockRejectedValue(httpError(400, { success: false, message: 'rentalId is required' }));

    await expect(listSources('')).resolves.toEqual({
      outcome: 'invalid',
      message: 'rentalId is required',
    });
  });

  it('maps 500 to error with its status and message', async () => {
    mockedGet.mockRejectedValue(
      httpError(500, { success: false, error: { message: 'Rental image query failed.' } })
    );

    await expect(listSources('rental-1')).resolves.toEqual({
      outcome: 'error',
      status: 500,
      message: 'Rental image query failed.',
    });
  });

  it('maps a transport failure to error and logs it', async () => {
    mockedGet.mockRejectedValue(new Error('Network Error'));
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await listSources('rental-1');

    expect(result).toEqual({
      outcome: 'error',
      status: null,
      message: 'Could not load photos for this rental.',
    });
    expect(logged).toHaveBeenCalled();
  });

  it('rejects a 200 envelope that is not a success', async () => {
    mockedGet.mockResolvedValue({ data: { success: false, message: 'Nope' } });

    await expect(listSources('rental-1')).resolves.toEqual({
      outcome: 'error',
      status: null,
      message: 'Nope',
    });
  });
});

describe('stagingService.requestStaging', () => {
  it('POSTs the contract body and unwraps the 201 { success, data } envelope', async () => {
    mockedPost.mockResolvedValue({ data: { success: true, data: { staging: staged } } });

    const result = await requestStaging('rental-1', {
      ...baseInput,
      notes: '  Add a light-grey sofa and a floor lamp.  ',
    });

    expect(mockedPost).toHaveBeenCalledWith('/ai/listings/rental-1/staging', {
      sourceImageId: 7,
      roomType: 'LIVING_ROOM',
      style: 'MODERN',
      notes: 'Add a light-grey sofa and a floor lamp.',
    });
    expect(result).toEqual({ outcome: 'success', staging: staged });
  });

  it('omits an absent photo id and whitespace-only notes from the body', async () => {
    mockedPost.mockResolvedValue({ data: { success: true, data: { staging: staged } } });

    await requestStaging('rental-1', {
      roomType: 'BEDROOM',
      style: 'MINIMAL',
      notes: '   ',
    });

    expect(mockedPost).toHaveBeenCalledWith('/ai/listings/rental-1/staging', {
      roomType: 'BEDROOM',
      style: 'MINIMAL',
    });
  });

  it('drops a non-integer photo id rather than sending a malformed one', async () => {
    mockedPost.mockResolvedValue({ data: { success: true, data: { staging: staged } } });

    await requestStaging('rental-1', { roomType: 'KITCHEN', style: 'INDUSTRIAL', sourceImageId: 1.5 });

    expect(mockedPost).toHaveBeenCalledWith('/ai/listings/rental-1/staging', {
      roomType: 'KITCHEN',
      style: 'INDUSTRIAL',
    });
  });

  it('URL-encodes the rental id in the path', async () => {
    mockedPost.mockResolvedValue({ data: { success: true, data: { staging: staged } } });

    await requestStaging('rental/with space', baseInput);

    expect(mockedPost).toHaveBeenCalledWith(
      '/ai/listings/rental%2Fwith%20space/staging',
      expect.any(Object)
    );
  });

  it('maps 422 FAIR_HOUSING_VIOLATION to blocked with its violations', async () => {
    mockedPost.mockRejectedValue(
      httpError(422, {
        success: false,
        error: {
          code: 'FAIR_HOUSING_VIOLATION',
          message: 'The staged room implies a preference about who should live here.',
          violations: [
            { ruleId: 'FH-ADULTS_ONLY', severity: 'HIGH', excerpt: 'perfect for young professionals' },
          ],
        },
      })
    );

    const result = await requestStaging('rental-1', baseInput);

    expect(result.outcome).toBe('blocked');
    if (result.outcome !== 'blocked') throw new Error('Expected a blocked result');

    expect(result.code).toBe('FAIR_HOUSING_VIOLATION');
    expect(result.message).toBe(
      'The staged room implies a preference about who should live here.'
    );
    expect(result.violations).toEqual([
      { ruleId: 'FH-ADULTS_ONLY', severity: 'HIGH', excerpt: 'perfect for young professionals' },
    ]);
  });

  it('maps 422 STRUCTURAL_CLAIM to blocked and keeps the code', async () => {
    mockedPost.mockRejectedValue(
      httpError(422, {
        success: false,
        error: { code: 'STRUCTURAL_CLAIM', message: 'Structural edits are not staging.' },
      })
    );

    const result = await requestStaging('rental-1', baseInput);

    expect(result.outcome).toBe('blocked');
    if (result.outcome !== 'blocked') throw new Error('Expected a blocked result');
    expect(result.code).toBe('STRUCTURAL_CLAIM');
    expect(result.violations).toEqual([]);
  });

  it('defaults an unknown 422 code to FAIR_HOUSING_VIOLATION and normalizes bad violations', async () => {
    mockedPost.mockRejectedValue(
      httpError(422, {
        success: false,
        error: {
          code: 'SOMETHING_ELSE',
          violations: [{ ruleId: 42 }, null, 'nope'],
        },
      })
    );

    const result = await requestStaging('rental-1', baseInput);

    if (result.outcome !== 'blocked') throw new Error('Expected a blocked result');
    expect(result.code).toBe('FAIR_HOUSING_VIOLATION');
    expect(result.message).toMatch(/Nothing was generated/);
    expect(result.violations).toEqual([
      { ruleId: 'UNKNOWN', severity: 'UNKNOWN', excerpt: '' },
    ]);
  });

  it('maps 409 NO_SOURCE_IMAGE to noSource', async () => {
    mockedPost.mockRejectedValue(
      httpError(409, {
        success: false,
        error: { code: 'NO_SOURCE_IMAGE', message: 'Upload a photo to this rental first.' },
      })
    );

    await expect(requestStaging('rental-1', baseInput)).resolves.toEqual({
      outcome: 'noSource',
      code: 'NO_SOURCE_IMAGE',
      message: 'Upload a photo to this rental first.',
    });
  });

  it('maps 409 SOURCE_IMAGE_NOT_FOUND to noSource and keeps the code', async () => {
    mockedPost.mockRejectedValue(
      httpError(409, {
        success: false,
        error: { code: 'SOURCE_IMAGE_NOT_FOUND', message: 'That photo was deleted.' },
      })
    );

    const result = await requestStaging('rental-1', baseInput);

    expect(result.outcome).toBe('noSource');
    if (result.outcome !== 'noSource') throw new Error('Expected a noSource result');
    expect(result.code).toBe('SOURCE_IMAGE_NOT_FOUND');
    expect(result.message).toBe('That photo was deleted.');
  });

  it('maps 503 to unconfigured with the deployment message', async () => {
    mockedPost.mockRejectedValue(
      httpError(503, {
        success: false,
        error: { code: 'STAGING_PROVIDER_NOT_CONFIGURED', message: 'No image provider.' },
      })
    );

    await expect(requestStaging('rental-1', baseInput)).resolves.toEqual({
      outcome: 'unconfigured',
      message: 'No image provider.',
    });
  });

  it('falls back to the safe unconfigured copy when 503 has no body', async () => {
    mockedPost.mockRejectedValue(httpError(503, { success: false }));

    await expect(requestStaging('rental-1', baseInput)).resolves.toEqual({
      outcome: 'unconfigured',
      message: 'Virtual staging is not configured for this deployment.',
    });
  });

  it('maps 502 to unavailable with the safe retry copy', async () => {
    mockedPost.mockRejectedValue(httpError(502, { success: false }));

    await expect(requestStaging('rental-1', baseInput)).resolves.toEqual({
      outcome: 'unavailable',
      message: 'The staging provider failed to produce an image. Try again in a moment.',
    });
  });

  it('maps 401 to forbidden with the session-expired message', async () => {
    mockedPost.mockRejectedValue(httpError(401, { success: false }));

    await expect(requestStaging('rental-1', baseInput)).resolves.toEqual({
      outcome: 'forbidden',
      message: 'Your session has expired. Sign in again to stage this room.',
    });
  });

  it('maps 403 to forbidden with the backend message', async () => {
    mockedPost.mockRejectedValue(
      httpError(403, { success: false, error: { message: 'You do not have access to this rental.' } })
    );

    await expect(requestStaging('rental-1', baseInput)).resolves.toEqual({
      outcome: 'forbidden',
      message: 'You do not have access to this rental.',
    });
  });

  it('maps 404 to notFound', async () => {
    mockedPost.mockRejectedValue(httpError(404, { success: false, message: 'Rental not found' }));

    await expect(requestStaging('missing', baseInput)).resolves.toEqual({
      outcome: 'notFound',
      message: 'Rental not found',
    });
  });

  it('maps 400 to invalid', async () => {
    mockedPost.mockRejectedValue(httpError(400, { success: false, message: 'rentalId is required' }));

    await expect(requestStaging('', baseInput)).resolves.toEqual({
      outcome: 'invalid',
      message: 'rentalId is required',
    });
  });

  it('maps 500 to error with its status and message', async () => {
    mockedPost.mockRejectedValue(
      httpError(500, { success: false, error: { message: 'Staging insert failed.' } })
    );

    await expect(requestStaging('rental-1', baseInput)).resolves.toEqual({
      outcome: 'error',
      status: 500,
      message: 'Staging insert failed.',
    });
  });

  it('maps a transport failure to error and logs it', async () => {
    mockedPost.mockRejectedValue(new Error('Network Error'));
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await requestStaging('rental-1', baseInput);

    expect(result).toEqual({
      outcome: 'error',
      status: null,
      message: 'Virtual staging is unavailable right now.',
    });
    expect(logged).toHaveBeenCalled();
  });

  it('rejects a 200 envelope that is not a success', async () => {
    mockedPost.mockResolvedValue({ data: { success: false, message: 'Nope' } });

    await expect(requestStaging('rental-1', baseInput)).resolves.toEqual({
      outcome: 'error',
      status: null,
      message: 'Nope',
    });
  });

  it('rejects a success envelope with no staging row', async () => {
    mockedPost.mockResolvedValue({ data: { success: true, data: {} } });

    await expect(requestStaging('rental-1', baseInput)).resolves.toEqual({
      outcome: 'error',
      status: null,
      message: 'Virtual staging returned an unexpected response.',
    });
  });
});

describe('stagingService.parseSourceItems', () => {
  it('returns an empty list for a non-array payload', () => {
    expect(parseSourceItems(null)).toEqual([]);
    expect(parseSourceItems({ items: [] })).toEqual([]);
  });
});

describe('stagingService.resolveUploadUrl', () => {
  it('resolves an uploads path against the API origin, not the /api prefix', () => {
    expect(resolveUploadUrl('/uploads/listings/a.png')).toBe(
      'http://localhost:3001/uploads/listings/a.png'
    );
  });

  it('handles a relative uploads path and a path-only base URL', () => {
    defaults.baseURL = '/api';
    expect(resolveUploadUrl('/uploads/a.png')).toBe('/uploads/a.png');
    expect(resolveUploadUrl('uploads/a.png')).toBe('/uploads/a.png');
  });

  it('leaves absolute and blob/data URLs untouched', () => {
    expect(resolveUploadUrl('https://cdn.example.com/a.png')).toBe(
      'https://cdn.example.com/a.png'
    );
    expect(resolveUploadUrl('blob:http://localhost:3001/abc')).toBe(
      'blob:http://localhost:3001/abc'
    );
    expect(resolveUploadUrl('data:image/png;base64,AAAA')).toBe(
      'data:image/png;base64,AAAA'
    );
  });
});

describe('stagingService.fetchStagingImage', () => {
  it('fetches the resolved URL as a blob through the shared client', async () => {
    const blob = new Blob(['png'], { type: 'image/png' });
    mockedGet.mockResolvedValue({ data: blob });

    const result = await fetchStagingImage('/uploads/listings/a.png');

    expect(mockedGet).toHaveBeenCalledWith('http://localhost:3001/uploads/listings/a.png', {
      responseType: 'blob',
    });
    expect(result).toBe(blob);
  });
});
