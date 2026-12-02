import axios from 'axios';
import { mlPredictionService } from '../mlPredictionService';
import { ML_API_URL, ENDPOINTS } from '../../constants/api';

jest.mock('axios');

const mockedPost = axios.post as jest.Mock;
const mockedGet = axios.get as jest.Mock;

describe('mlPredictionService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('predictChurnRisk', () => {
    it('should successfully predict churn risk', async () => {
      const mlApiResponse = {
        propertyId: 'tenant123',
        tenantId: 'tenant123',
        churnProbability: 0.75,
        riskLevel: 'high',
        factors: ['Late or reduced payments in last 3 months', 'Multiple maintenance requests'],
        recommendations: ['Follow up with tenant', 'Offer payment plan'],
        modelUsed: 'rule_based',
      };

      mockedPost.mockResolvedValue({ data: mlApiResponse });

      const result = await mlPredictionService.predictChurnRisk({
        tenantId: 'tenant123',
        paymentHistory: {
          onTimePayments: 18,
          latePayments: 6,
          totalPayments: 24,
        },
        maintenanceRequests: 8,
        leaseMonthsRemaining: 3,
        communicationFrequency: 12,
      });

      // The service transforms the raw ML API response into its own shape.
      expect(result).toEqual({
        prediction: 'high',
        probability: 0.75,
        confidence: 0.75,
        factors: mlApiResponse.factors.map((factor) => ({
          name: factor,
          impact: 0.15,
          description: factor,
        })),
        recommendations: mlApiResponse.recommendations,
      });

      expect(mockedPost).toHaveBeenCalledWith(
        `${ML_API_URL}${ENDPOINTS.ML.PREDICT_CHURN}`,
        expect.any(Object)
      );
    });

    it('should handle errors gracefully', async () => {
      mockedPost.mockRejectedValue(new Error('Network error'));

      // The service catches the error and returns a fallback prediction; it does
      // not rethrow, so we assert the fallback shape rather than a rejection.
      const result = await mlPredictionService.predictChurnRisk({
        tenantId: 'tenant123',
        paymentHistory: {
          onTimePayments: 18,
          latePayments: 6,
          totalPayments: 24,
        },
        maintenanceRequests: 8,
        leaseMonthsRemaining: 3,
        communicationFrequency: 12,
      });

      expect(result).toEqual({
        prediction: 'medium',
        probability: 0.5,
        confidence: 0.6,
        factors: [
          {
            name: 'Insufficient Data',
            impact: 0.1,
            description: 'Unable to calculate accurate prediction',
          },
        ],
        recommendations: ['Gather more tenant data for better predictions'],
      });
    });
  });

  describe('predictMaintenanceCosts', () => {
    it('should successfully predict maintenance costs', async () => {
      const mlApiResponse = {
        propertyId: 'rental123',
        predictedCost: 3500,
        confidence: 0.8,
        timeframe: 'next_quarter',
        breakdown: { HVAC: 1500, Plumbing: 1000, Electrical: 1000 },
        insights: ['Schedule HVAC maintenance'],
        modelUsed: 'rule_based',
      };

      mockedPost.mockResolvedValue({ data: mlApiResponse });

      const result = await mlPredictionService.predictMaintenanceCosts({
        rentalId: 'rental123',
        propertyAge: 15,
        propertyType: 'apartment',
        squareFeet: 1200,
        lastMaintenanceDate: '2024-01-15',
        maintenanceHistory: [
          { date: '2024-01-15', cost: 450, category: 'plumbing' },
        ],
        systems: {
          hvac: { age: 12, lastService: '2023-11-10' },
        },
      });

      expect(result.predictedCost).toBe(3500);
      expect(result.costRange).toEqual({ min: 2800, max: 4200 });
      expect(result.confidence).toBe(0.8);
      expect(result.breakdown).toEqual([
        { category: 'HVAC', predictedCost: 1500, probability: 0.75, urgency: 'high' },
        { category: 'Plumbing', predictedCost: 1000, probability: 0.75, urgency: 'medium' },
        { category: 'Electrical', predictedCost: 1000, probability: 0.75, urgency: 'medium' },
      ]);
      expect(result.recommendations).toEqual(['Schedule HVAC maintenance']);
      expect(result.timeline).toBe('Next 6-12 months');

      expect(mockedPost).toHaveBeenCalledWith(
        `${ML_API_URL}${ENDPOINTS.ML.PREDICT_MAINTENANCE}`,
        expect.any(Object)
      );
    });
  });

  describe('getModelHealth', () => {
    it('should get ML model health status', async () => {
      mockedGet.mockResolvedValue({
        data: {
          status: 'healthy',
          timestamp: '2024-09-01T00:00:00.000000',
          models_loaded: ['tenant_behavior'],
          mode: 'rule_based_only',
        },
      });

      const result = await mlPredictionService.getModelHealth();

      expect(result).toEqual({
        status: 'healthy',
        models: [
          {
            name: 'tenant_behavior',
            version: 'rule_based',
            accuracy: 0,
            lastTrained: '2024-09-01T00:00:00.000000',
          },
        ],
      });

      expect(mockedGet).toHaveBeenCalledWith(`${ML_API_URL}${ENDPOINTS.ML.HEALTH}`);
    });
  });

  describe('batchPredictChurn', () => {
    it('should predict churn for multiple tenants', async () => {
      const mlApiResponse = {
        propertyId: 'tenant1',
        tenantId: 'tenant1',
        churnProbability: 0.75,
        riskLevel: 'high',
        factors: [],
        recommendations: [],
        modelUsed: 'rule_based',
      };

      mockedPost.mockResolvedValue({ data: mlApiResponse });

      const result = await mlPredictionService.batchPredictChurn(['tenant1', 'tenant2']);

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        tenantId: 'tenant1',
        prediction: 'high',
        probability: 0.75,
        confidence: 0.75,
        factors: [],
        recommendations: [],
      });
      expect(result[1]).toEqual({
        tenantId: 'tenant2',
        prediction: 'high',
        probability: 0.75,
        confidence: 0.75,
        factors: [],
        recommendations: [],
      });

      // One request per tenant id (no batch backend route exists).
      expect(mockedPost).toHaveBeenCalledTimes(2);
    });
  });

  describe('estimateOccupancy (rule-based, no HTTP call)', () => {
    it('projects the average historical change and labels itself rule-based', async () => {
      const result = await mlPredictionService.estimateOccupancy({
        propertyId: 'portfolio',
        currentOccupancyRate: 0.9,
        historicalData: [
          { month: '2026-08', occupancyRate: 0.8, avgRent: 1800 },
          { month: '2026-09', occupancyRate: 0.85, avgRent: 1850 },
          { month: '2026-10', occupancyRate: 0.9, avgRent: 1900 },
        ],
      });

      // Average change = (0.9 - 0.8) / 2 intervals = +0.05 per period.
      expect(result.method).toBe('rule_based');
      expect(result.currentOccupancyRate).toBe(0.9);
      expect(result.nextMonthEstimate).toBeCloseTo(0.95, 5);
      // 0.9 + 0.05 * 3 = 1.05, clamped to 1.
      expect(result.nextQuarterEstimate).toBe(1);
      expect(result.basis.join(' ')).toContain('Average change of +5.00 points per period across 3 historical periods');
      expect(result.basis.join(' ')).toContain('no trained occupancy model');
      // No invented model confidence.
      expect(result).not.toHaveProperty('confidence');
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('carries the current rate forward when there is no history', async () => {
      const result = await mlPredictionService.estimateOccupancy({
        propertyId: 'portfolio',
        currentOccupancyRate: 0.6,
        historicalData: [],
      });

      expect(result.nextMonthEstimate).toBe(0.6);
      expect(result.nextQuarterEstimate).toBe(0.6);
      expect(result.basis.join(' ')).toContain('carried forward with no trend');
      expect(result.recommendations[0]).toContain('below 85%');
    });

    it('clamps out-of-range input instead of trusting it', async () => {
      const result = await mlPredictionService.estimateOccupancy({
        propertyId: 'portfolio',
        currentOccupancyRate: 1.4,
        historicalData: [],
      });

      expect(result.currentOccupancyRate).toBe(1);
      expect(result.nextMonthEstimate).toBe(1);
    });
  });

  describe('estimateRent (rule-based, no HTTP call)', () => {
    it('reports the comparison as unavailable when no market data is supplied', async () => {
      const result = await mlPredictionService.estimateRent({
        rentalId: 'rental1',
        currentRent: 1800,
        propertyFeatures: { bedrooms: 2, bathrooms: 1, squareFeet: 1200, amenities: [] },
        location: { city: 'Austin', state: 'TX', zipCode: '78701' },
      });

      expect(result.method).toBe('rule_based');
      expect(result.rentPerSquareFoot).toBe(1.5);
      expect(result.marketComparisonAvailable).toBe(false);
      expect(result.suggestedRent).toBeNull();
      expect(result.position).toBeNull();
      expect(result.adjustmentPercentage).toBeNull();
      expect(result.unavailableReason).toContain('No market rent data was supplied');
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('compares against a supplied area average rent', async () => {
      const result = await mlPredictionService.estimateRent({
        rentalId: 'rental1',
        currentRent: 1800,
        propertyFeatures: { bedrooms: 2, bathrooms: 1, squareFeet: 1200, amenities: ['parking'] },
        location: { city: 'Austin', state: 'TX', zipCode: '78701' },
        marketData: { avgRentInArea: 2000, competitorRents: [] },
      });

      expect(result.marketComparisonAvailable).toBe(true);
      expect(result.suggestedRent).toBe(2000);
      // Current rent is more than 5% below the supplied market rent.
      expect(result.position).toBe('below');
      expect(result.adjustmentPercentage).toBe(11.1);
      expect(result.basis.join(' ')).toContain('Area average rent of $2000');
    });

    it('falls back to the median competitor rent and rounds to $25', async () => {
      const result = await mlPredictionService.estimateRent({
        rentalId: 'rental1',
        currentRent: 2000,
        propertyFeatures: { bedrooms: 2, bathrooms: 1, squareFeet: 1000, amenities: [] },
        location: { city: 'Austin', state: 'TX', zipCode: '78701' },
        marketData: { avgRentInArea: 0, competitorRents: [1900, 2010, 2100] },
      });

      // Median = 2010, rounded to the nearest 25 = 2000.
      expect(result.suggestedRent).toBe(2000);
      expect(result.position).toBe('at');
      expect(result.adjustmentPercentage).toBe(0);
      expect(result.basis.join(' ')).toContain('Median of 3 competitor rents');
    });

    it('omits rent per square foot when square footage is missing', async () => {
      const result = await mlPredictionService.estimateRent({
        rentalId: 'rental1',
        currentRent: 1800,
        propertyFeatures: { bedrooms: 2, bathrooms: 1, squareFeet: 0, amenities: [] },
        location: { city: 'Austin', state: 'TX', zipCode: '78701' },
      });

      expect(result.rentPerSquareFoot).toBeNull();
      expect(result.basis.join(' ')).toContain('Square footage was not supplied');
    });
  });
});
