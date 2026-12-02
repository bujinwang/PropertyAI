import axios from 'axios';
import { predictiveAnalyticsService } from '../../services/predictiveAnalytics.service';

const ML_API_URL = process.env.ML_API_URL || 'http://localhost:5001';

describe('Backend to ML API Integration Tests', () => {
  beforeAll(() => {
    jest.setTimeout(15000);
  });

  // Error-path tests stub the HTTP boundary (axios) so they are deterministic:
  // they must not depend on a dead port, a real outage, or network timing.
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('Predictive Analytics Service', () => {
    it('should fetch churn predictions from ML API', async () => {
      const propertyId = 'test-prop-123';
      const tenantId = 'test-tenant-456';
      const features = {
        paymentHistory: [1200, 1200, 1150, 1200, 1100],
        maintenanceRequests: 3,
        monthsInProperty: 18
      };

      const result = await predictiveAnalyticsService.predictChurnRisk(
        propertyId,
        tenantId,
        features
      );

      expect(result).toBeDefined();
      expect(result).toHaveProperty('propertyId');
      expect(result).toHaveProperty('tenantId');
      expect(result).toHaveProperty('churnProbability');
      expect(result).toHaveProperty('riskLevel');
      expect(result).toHaveProperty('factors');
      expect(result).toHaveProperty('recommendations');
      // Proves the result came from the live Flask API, not the local fallback.
      expect(result.modelUsed).toBe('rule_based');
      expect(result.propertyId).toBe(propertyId);
      expect(result.tenantId).toBe(tenantId);
      expect(result.churnProbability).toBeGreaterThanOrEqual(0);
      expect(result.churnProbability).toBeLessThanOrEqual(1);
      expect(['low', 'medium', 'high']).toContain(result.riskLevel);
      expect(result.factors.length).toBeGreaterThan(0);
      expect(result.recommendations.length).toBeGreaterThan(0);
    });

    it('should fetch maintenance predictions from ML API', async () => {
      const propertyId = 'test-prop-789';
      const features = {
        propertyAge: 15,
        lastMaintenanceCost: 3000,
        systemAges: {
          HVAC: 12,
          Plumbing: 8,
          Electrical: 10
        }
      };

      const result = await predictiveAnalyticsService.predictMaintenanceCost(
        propertyId,
        features
      );

      expect(result).toBeDefined();
      expect(result).toHaveProperty('propertyId');
      expect(result).toHaveProperty('predictedCost');
      expect(result).toHaveProperty('confidence');
      expect(result).toHaveProperty('breakdown');
      expect(result).toHaveProperty('insights');
      // Proves the result came from the live Flask API, not the local fallback.
      expect(result.modelUsed).toBe('rule_based');
      expect(result.propertyId).toBe(propertyId);
      expect(result.predictedCost).toBeGreaterThan(0);
      expect(result.confidence).toBeGreaterThan(0);
      expect(result.confidence).toBeLessThanOrEqual(1);
      expect(result.breakdown).toHaveProperty('HVAC');
      expect(result.breakdown).toHaveProperty('Plumbing');
      expect(result.breakdown).toHaveProperty('Electrical');
      expect(result.insights.length).toBeGreaterThan(0);
    });

    it('should handle ML API unavailability gracefully', async () => {
      // Simulate the ML API being unreachable at the HTTP boundary instead of
      // pointing at a dead port (deterministic, no network timing dependency).
      const connectionError = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5001'), {
        code: 'ECONNREFUSED',
      });
      const postSpy = jest.spyOn(axios, 'post').mockRejectedValue(connectionError);

      const result = await predictiveAnalyticsService.predictChurnRisk(
        'prop-test',
        'tenant-test',
        { paymentHistory: [1200], maintenanceRequests: 2, monthsInProperty: 12 }
      );

      expect(postSpy).toHaveBeenCalledTimes(1);
      const [calledUrl, calledBody, calledConfig] = postSpy.mock.calls[0];
      expect(calledUrl).toContain('/predict/churn');
      expect(calledBody).toEqual({
        propertyId: 'prop-test',
        tenantId: 'tenant-test',
        features: { paymentHistory: [1200], maintenanceRequests: 2, monthsInProperty: 12 },
      });
      expect(calledConfig?.headers).toMatchObject({ 'Content-Type': 'application/json' });
      expect(calledConfig?.timeout).toBeGreaterThan(0);

      // Falls back to the local rule-based prediction.
      expect(result).toBeDefined();
      expect(result).toHaveProperty('churnProbability');
      expect(result.propertyId).toBe('prop-test');
      expect(result.tenantId).toBe('tenant-test');
      expect(result.modelUsed).toBe('rule_based_fallback');
      expect(result.churnProbability).toBeGreaterThanOrEqual(0);
      expect(result.churnProbability).toBeLessThanOrEqual(1);
      expect(['low', 'medium', 'high']).toContain(result.riskLevel);
      expect(result.factors.length).toBeGreaterThan(0);
      expect(result.recommendations.length).toBeGreaterThan(0);
    });

    it('should return mock data when ML API returns error', async () => {
      // Simulate a 5xx response from the ML API.
      const apiError = Object.assign(new Error('Request failed with status code 500'), {
        response: { status: 500, data: { error: 'inference failed' } },
      });
      const postSpy = jest.spyOn(axios, 'post').mockRejectedValue(apiError);

      const result = await predictiveAnalyticsService.predictChurnRisk(
        'error-prop',
        'error-tenant',
        { paymentHistory: [1200, 900], maintenanceRequests: 8, monthsInProperty: 3 }
      );

      expect(postSpy).toHaveBeenCalledTimes(1);

      // Should still return a complete, valid prediction from the fallback.
      expect(result).toBeDefined();
      expect(result.propertyId).toBe('error-prop');
      expect(result.tenantId).toBe('error-tenant');
      expect(result.modelUsed).toBe('rule_based_fallback');
      expect(result.churnProbability).toBeGreaterThan(0);
      expect(result.churnProbability).toBeLessThanOrEqual(1);
      expect(['low', 'medium', 'high']).toContain(result.riskLevel);
      expect(result.factors.length).toBeGreaterThan(0);
      expect(result.recommendations.length).toBeGreaterThan(0);
    });
  });

  describe('ML Health Check Integration', () => {
    it('should verify ML API is reachable from backend', async () => {
      const response = await axios.get(`${ML_API_URL}/health`);

      expect(response.status).toBe(200);
      expect(response.data.status).toBe('healthy');
      expect(response.data.mode).toBe('rule_based_only');
    });
  });

  describe('End-to-End Prediction Flow', () => {
    it('should complete full churn prediction workflow', async () => {
      // Step 1: Call ML API directly
      const mlRequest = {
        propertyId: 'e2e-prop-1',
        tenantId: 'e2e-tenant-1',
        features: {
          paymentHistory: [1200, 1200, 1100, 1000, 900],
          maintenanceRequests: 7,
          monthsInProperty: 6
        }
      };

      const mlResponse = await axios.post(
        `${ML_API_URL}/predict/churn`,
        mlRequest,
        { headers: { 'Content-Type': 'application/json' } }
      );

      expect(mlResponse.status).toBe(200);
      const mlData = mlResponse.data;

      // Step 2: Call through backend service
      const serviceResult = await predictiveAnalyticsService.predictChurnRisk(
        mlRequest.propertyId,
        mlRequest.tenantId,
        mlRequest.features
      );

      // Step 3: Verify consistency
      expect(serviceResult.propertyId).toBe(mlData.propertyId);
      expect(serviceResult.tenantId).toBe(mlData.tenantId);
      expect(serviceResult.modelUsed).toBe(mlData.modelUsed);
      expect(serviceResult.churnProbability).toBe(mlData.churnProbability);
      expect(serviceResult.riskLevel).toBe(mlData.riskLevel);
      expect(serviceResult.churnProbability).toBeGreaterThanOrEqual(0);
      expect(serviceResult.churnProbability).toBeLessThanOrEqual(1);
    });

    it('should complete full maintenance prediction workflow', async () => {
      // Step 1: Call ML API directly
      const mlRequest = {
        propertyId: 'e2e-prop-2',
        features: {
          propertyAge: 20,
          lastMaintenanceCost: 4000,
          systemAges: {
            HVAC: 16,
            Plumbing: 18,
            Electrical: 15
          }
        }
      };

      const mlResponse = await axios.post(
        `${ML_API_URL}/predict/maintenance`,
        mlRequest,
        { headers: { 'Content-Type': 'application/json' } }
      );

      expect(mlResponse.status).toBe(200);
      const mlData = mlResponse.data;

      // Step 2: Call through backend service
      const serviceResult = await predictiveAnalyticsService.predictMaintenanceCost(
        mlRequest.propertyId,
        mlRequest.features
      );

      // Step 3: Verify consistency
      expect(serviceResult.propertyId).toBe(mlData.propertyId);
      expect(serviceResult.modelUsed).toBe(mlData.modelUsed);
      expect(serviceResult.predictedCost).toBe(mlData.predictedCost);
      expect(serviceResult.predictedCost).toBeGreaterThan(0);
      expect(serviceResult.breakdown).toBeDefined();
      expect(serviceResult.breakdown.HVAC).toBeGreaterThan(0);
      expect(serviceResult.insights.length).toBeGreaterThan(0);
    });
  });

  describe('Error Handling', () => {
    it('should handle network timeouts gracefully', async () => {
      // Simulate axios aborting the request at its configured timeout.
      const timeoutError = Object.assign(new Error('timeout of 5000ms exceeded'), {
        code: 'ECONNABORTED',
      });
      jest.spyOn(axios, 'post').mockRejectedValue(timeoutError);

      const result = await predictiveAnalyticsService.predictChurnRisk(
        'timeout-test',
        'timeout-tenant',
        { paymentHistory: [1200], maintenanceRequests: 1, monthsInProperty: 12 }
      );

      // Should return a complete fallback prediction rather than rejecting.
      expect(result).toBeDefined();
      expect(result).toHaveProperty('churnProbability');
      expect(result.propertyId).toBe('timeout-test');
      expect(result.tenantId).toBe('timeout-tenant');
      expect(result.modelUsed).toBe('rule_based_fallback');
      expect(result.churnProbability).toBeGreaterThanOrEqual(0);
      expect(result.churnProbability).toBeLessThanOrEqual(1);
      expect(result.factors.length).toBeGreaterThan(0);
      expect(result.recommendations.length).toBeGreaterThan(0);
    });

    it('should handle malformed responses', async () => {
      // A 200 response whose body does not match the prediction contract.
      jest.spyOn(axios, 'post').mockResolvedValue({
        data: { propertyId: 'malformed-test', predictedCost: 'not-a-number', confidence: null },
      });

      const result = await predictiveAnalyticsService.predictMaintenanceCost(
        'malformed-test',
        { propertyAge: 10, lastMaintenanceCost: 2000, systemAges: {} }
      );

      // Should still return valid data structure (fallback), not the bad payload.
      expect(result).toBeDefined();
      expect(result).toHaveProperty('predictedCost');
      expect(result.propertyId).toBe('malformed-test');
      expect(result.modelUsed).toBe('rule_based_fallback');
      expect(typeof result.predictedCost).toBe('number');
      expect(result.predictedCost).toBeGreaterThan(0);
      expect(typeof result.confidence).toBe('number');
      expect(result.confidence).toBeGreaterThan(0);
      expect(result.confidence).toBeLessThanOrEqual(1);
      expect(result.breakdown).toHaveProperty('HVAC');
      expect(result.breakdown).toHaveProperty('Plumbing');
      expect(result.breakdown).toHaveProperty('Electrical');
      expect(result.insights.length).toBeGreaterThan(0);
    });
  });

  describe('Performance', () => {
    it('should complete churn prediction within reasonable time', async () => {
      const startTime = Date.now();

      const result = await predictiveAnalyticsService.predictChurnRisk(
        'perf-test-1',
        'perf-tenant-1',
        {
          paymentHistory: [1200, 1200, 1200],
          maintenanceRequests: 2,
          monthsInProperty: 12
        }
      );

      const duration = Date.now() - startTime;
      expect(duration).toBeLessThan(5000); // Should complete within 5 seconds
      expect(result.propertyId).toBe('perf-test-1');
      expect(result.tenantId).toBe('perf-tenant-1');
      expect(result.churnProbability).toBeGreaterThanOrEqual(0);
      expect(result.churnProbability).toBeLessThanOrEqual(1);
    });

    it('should complete maintenance prediction within reasonable time', async () => {
      const startTime = Date.now();

      const result = await predictiveAnalyticsService.predictMaintenanceCost(
        'perf-test-2',
        {
          propertyAge: 10,
          lastMaintenanceCost: 2000,
          systemAges: { HVAC: 8, Plumbing: 6, Electrical: 7 }
        }
      );

      const duration = Date.now() - startTime;
      expect(duration).toBeLessThan(5000); // Should complete within 5 seconds
      expect(result.propertyId).toBe('perf-test-2');
      expect(result.predictedCost).toBeGreaterThan(0);
      expect(result.insights.length).toBeGreaterThan(0);
    });
  });
});
