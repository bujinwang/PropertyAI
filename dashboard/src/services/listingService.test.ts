/**
 * Contract tests for the grounded-listing client. The axios instance is mocked,
 * so these assert URL/body wiring and the discriminated result mapping — not the
 * backend's generation or grounding behaviour.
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
  countGroundedFacts,
  generateGroundedListing,
  type GroundedListing,
  type ListingViolation,
} from './listingService';

const mockedPost = api.post as unknown as jest.Mock;

const envelope = <T>(data: T) => ({ data: { success: true, data } });

const violation: ListingViolation = {
  code: 'FAIR_HOUSING_FAMILIAL_STATUS',
  severity: 'HIGH',
  excerpt: 'perfect for young families',
  rationale: 'Familial-status preference is a fair-housing violation.',
};

const listing: GroundedListing = {
  text: 'Sunny two-bedroom apartment with a pool and gym, available December 15.',
  facts: {
    bedrooms: 2,
    bathrooms: 1.5,
    size: 980,
    rent: 1850,
    deposit: 1850,
    propertyType: 'APARTMENT',
    city: 'Austin',
    state: 'TX',
    zipCode: '78701',
    yearBuilt: 2015,
    unitNumber: '4B',
    floorNumber: 2,
    availableDate: '2026-12-15T00:00:00.000Z',
    amenities: ['Pool', 'Gym'],
    appliances: ['Dishwasher'],
    leaseTerms: '12 months',
  },
  grounding: {
    version: '1.0.0',
    passed: true,
    attempts: 1,
    violations: [],
    warnings: [],
  },
  scan: { status: 'PASSED', issues: [] },
  disclosureId: 'disclosure-1',
};

const httpError = (status: number, data: unknown) => ({ response: { status, data } });

describe('listingService.generateGroundedListing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('POSTs the tone/length and unwraps the 200 { success, data } envelope', async () => {
    mockedPost.mockResolvedValue(envelope(listing));

    const result = await generateGroundedListing('rental-1', {
      tone: 'WARM',
      length: 'SHORT',
    });

    expect(mockedPost).toHaveBeenCalledWith('/ai/listings/rental-1/generate', {
      tone: 'WARM',
      length: 'SHORT',
    });
    expect(result.outcome).toBe('success');
    if (result.outcome !== 'success') throw new Error('Expected a success result');

    expect(result.data).toEqual(listing);
    expect(result.data.text).toBe(listing.text);
    expect(result.data.scan.status).toBe('PASSED');
  });

  it('sends an empty body when no preferences are chosen', async () => {
    mockedPost.mockResolvedValue(envelope(listing));

    await generateGroundedListing('rental-1');

    expect(mockedPost).toHaveBeenCalledWith('/ai/listings/rental-1/generate', {});
  });

  it('maps 422 to violations and never carries the generated text', async () => {
    mockedPost.mockRejectedValue(
      httpError(422, {
        success: false,
        error: {
          code: 'FAIR_HOUSING_VIOLATION',
          message: 'Generated copy failed the fair-housing check.',
          violations: [violation],
          attempts: 2,
        },
      })
    );

    const result = await generateGroundedListing('rental-1', {
      tone: 'PROFESSIONAL',
      length: 'STANDARD',
    });

    expect(result.outcome).toBe('rejected');
    if (result.outcome !== 'rejected') throw new Error('Expected a rejected result');

    expect(result.code).toBe('FAIR_HOUSING_VIOLATION');
    expect(result.message).toBe('Generated copy failed the fair-housing check.');
    expect(result.violations).toEqual([violation]);
    expect(result.attempts).toBe(2);
    expect(result).not.toHaveProperty('text');
  });

  it('defaults an unrecognized 422 code to UNGROUNDED_OUTPUT', async () => {
    mockedPost.mockRejectedValue(
      httpError(422, {
        success: false,
        error: {
          code: 'SOMETHING_ELSE',
          message: 'Copy did not match the facts.',
          violations: [],
          attempts: 2,
        },
      })
    );

    const result = await generateGroundedListing('rental-1');

    expect(result.outcome).toBe('rejected');
    if (result.outcome !== 'rejected') throw new Error('Expected a rejected result');
    expect(result.code).toBe('UNGROUNDED_OUTPUT');
    expect(result.violations).toEqual([]);
  });

  it('maps 403 to a forbidden result with the backend message', async () => {
    mockedPost.mockRejectedValue(
      httpError(403, { success: false, message: 'You do not have access to this rental' })
    );

    await expect(generateGroundedListing('rental-1')).resolves.toEqual({
      outcome: 'forbidden',
      message: 'You do not have access to this rental',
    });
  });

  it('maps 404 to a notFound result', async () => {
    mockedPost.mockRejectedValue(
      httpError(404, { success: false, message: 'Rental not found' })
    );

    await expect(generateGroundedListing('missing-rental')).resolves.toEqual({
      outcome: 'notFound',
      message: 'Rental not found',
    });
  });

  it('maps 502 to unavailable with the safe provider-failure message', async () => {
    mockedPost.mockRejectedValue(
      httpError(502, {
        success: false,
        message: 'Listing generation is unavailable right now.',
      })
    );

    await expect(generateGroundedListing('rental-1')).resolves.toEqual({
      outcome: 'unavailable',
      message: 'Listing generation is unavailable right now.',
    });
  });

  it('falls back to the safe 502 copy when the body has no message', async () => {
    mockedPost.mockRejectedValue(httpError(502, {}));

    await expect(generateGroundedListing('rental-1')).resolves.toEqual({
      outcome: 'unavailable',
      message: 'Listing generation is unavailable right now.',
    });
  });

  it('maps a transport failure to error and logs it', async () => {
    mockedPost.mockRejectedValue(new Error('Network Error'));

    const result = await generateGroundedListing('rental-1');

    expect(result).toEqual({
      outcome: 'error',
      status: null,
      message: 'Listing generation is unavailable right now.',
    });
    expect(console.error).toHaveBeenCalled();
  });

  it('counts populated fact fields for the grounded line', () => {
    expect(countGroundedFacts(listing.facts)).toBe(16);
    expect(
      countGroundedFacts({
        ...listing.facts,
        amenities: [],
        appliances: [],
        leaseTerms: null,
      })
    ).toBe(13);
  });
});
