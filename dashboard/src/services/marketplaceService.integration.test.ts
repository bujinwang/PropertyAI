/**
 * Marketplace matching service tests.
 *
 * This file used to be a copy of a backend integration test: it imported
 * supertest/express, a live Express app, a Sequelize test database and the
 * server-side `models` connection. None of those dependencies belong to the
 * dashboard workspace (it has no copy of the API server), so the suite could
 * not even load.
 *
 * The dashboard does own `marketplaceService`, which implements the matching
 * logic that the API endpoint ultimately calls. These tests exercise that
 * logic with its server-side collaborators (Sequelize models, TensorFlow, the
 * tenant/property data layer) mocked at the module boundary.
 */

import { generateMatches } from './marketplaceService';
import MarketplaceMatch from '../models/MarketplaceMatch';
import propertyService from './propertyService';

type MockFn = jest.Mock;

interface MockModule {
  getTenant: MockFn;
  updateTenant: MockFn;
}

// The server-side modules below are not part of the dashboard bundle; they are
// mocked at the boundary the service imports them through.
jest.mock(
  '@tensorflow/tfjs-node',
  () => {
    // Every vector op returns the same chainable object; `dataSync` yields the
    // cosine similarity the service multiplies into the final score.
    const makeVector = () => {
      const vector: Record<string, jest.Mock> = {};
      const chain = () => vector;
      vector.dot = jest.fn(chain);
      vector.div = jest.fn(chain);
      vector.square = jest.fn(chain);
      vector.sum = jest.fn(chain);
      vector.sqrt = jest.fn(chain);
      vector.mul = jest.fn(chain);
      vector.dataSync = jest.fn(() => [0.5]);
      return vector;
    };
    return {
      tensor: jest.fn(() => makeVector()),
      tidy: jest.fn((fn: () => unknown) => fn()),
    };
  },
  { virtual: true }
);

jest.mock(
  './propertyService',
  () => ({
    __esModule: true,
    default: {
      getProperty: jest.fn(),
      getProperties: jest.fn(),
      updateProperty: jest.fn(),
    },
  }),
  { virtual: true }
);

jest.mock('./tenantService', () => ({
  getTenant: jest.fn(),
  updateTenant: jest.fn(),
  createTenant: jest.fn(),
}));

jest.mock('../models/MarketplaceMatch', () => ({
  __esModule: true,
  default: { create: jest.fn() },
}));

jest.mock('../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const mockTenantService = jest.requireMock('./tenantService') as MockModule;
const mockPropertyService = propertyService as unknown as {
  getProperty: MockFn;
  updateProperty: MockFn;
};
const mockMarketplaceMatch = MarketplaceMatch as unknown as { create: MockFn };

const tenantId = 'tenant-1';
const propertyId = 'property-1';

describe('Marketplace matching service', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockTenantService.getTenant.mockResolvedValue({
      id: tenantId,
      name: 'Test Tenant',
      income: 5000,
      leaseHistory: [],
      preferences: { location: 'Seattle', price: 2000, amenities: ['pool'] },
      screeningStatus: { status: 'completed', riskLevel: 'low' },
    });
    mockTenantService.updateTenant.mockResolvedValue({});

    mockPropertyService.getProperty.mockResolvedValue({
      id: propertyId,
      address: '123 Seattle St',
      city: 'Seattle',
      rent: 2000,
      amenities: ['pool'],
      matchingCriteria: { overallScore: 0, locationScore: 1, priceScore: 1, amenityScore: 1 },
    });
    mockPropertyService.updateProperty.mockResolvedValue({});

    mockMarketplaceMatch.create.mockResolvedValue({});
  });

  test('generateMatches creates a persisted match with a score for the requested property', async () => {
    const matches = await generateMatches(tenantId, [propertyId]);

    expect(mockPropertyService.getProperty).toHaveBeenCalledWith(propertyId);
    expect(mockMarketplaceMatch.create).toHaveBeenCalledTimes(1);
    expect(mockMarketplaceMatch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        propertyId,
        status: 'generated',
      })
    );

    expect(matches).toHaveLength(1);
    expect(matches[0].matchScore).toBeGreaterThan(0);
    expect(matches[0].status).toBe('generated');
    expect(typeof matches[0].recommendationReason).toBe('string');
  });

  test('generateMatches reports an error for an unknown tenant without persisting anything', async () => {
    mockTenantService.getTenant.mockResolvedValue(null);

    await expect(generateMatches('missing-tenant', [propertyId])).rejects.toThrow(
      'Tenant not found'
    );

    expect(mockMarketplaceMatch.create).not.toHaveBeenCalled();
  });
});
