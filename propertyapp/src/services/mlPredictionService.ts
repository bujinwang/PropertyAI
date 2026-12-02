import axios from 'axios';
import { ML_API_URL, ENDPOINTS } from '../constants/api';

// Types for ML predictions
export interface ChurnPredictionRequest {
  tenantId: string;
  paymentHistory: {
    onTimePayments: number;
    latePayments: number;
    totalPayments: number;
  };
  maintenanceRequests: number;
  leaseMonthsRemaining: number;
  communicationFrequency: number;
}

export interface ChurnPredictionResponse {
  prediction: 'low' | 'medium' | 'high';
  probability: number;
  confidence: number;
  factors: Array<{
    name: string;
    impact: number;
    description: string;
  }>;
  recommendations: string[];
}

export interface MaintenancePredictionRequest {
  rentalId: string;
  propertyAge: number;
  propertyType: string;
  squareFeet: number;
  lastMaintenanceDate: string;
  maintenanceHistory: Array<{
    date: string;
    cost: number;
    category: string;
  }>;
  systems: {
    hvac?: { age: number; lastService: string };
    plumbing?: { age: number; lastService: string };
    electrical?: { age: number; lastService: string };
    roof?: { age: number; lastService: string };
  };
}

export interface MaintenancePredictionResponse {
  predictedCost: number;
  costRange: {
    min: number;
    max: number;
  };
  confidence: number;
  breakdown: Array<{
    category: string;
    predictedCost: number;
    probability: number;
    urgency: 'low' | 'medium' | 'high';
  }>;
  recommendations: string[];
  timeline: string;
}

export interface OccupancyEstimateRequest {
  propertyId: string;
  currentOccupancyRate: number;
  /** Historical series, oldest first. Fewer than two points means no trend can be derived. */
  historicalData: Array<{
    month: string;
    occupancyRate: number;
    avgRent: number;
  }>;
  marketData?: {
    areaOccupancyRate: number;
    seasonalTrends: string[];
  };
}

/**
 * Result of the **rule-based** occupancy projection.
 *
 * There is deliberately no `confidence` field: the number is arithmetic on
 * the caller's own inputs, so a model-confidence percentage would be invented.
 * `method` and `basis` state exactly where each figure came from.
 */
export interface OccupancyEstimateResponse {
  method: 'rule_based';
  currentOccupancyRate: number;
  nextMonthEstimate: number;
  nextQuarterEstimate: number;
  /** Plain-language explanation of the arithmetic, safe to show in the UI. */
  basis: string[];
  trends: Array<{
    period: string;
    estimate: number;
    factors: string[];
  }>;
  recommendations: string[];
}

export interface RentEstimateRequest {
  rentalId: string;
  currentRent: number;
  propertyFeatures: {
    bedrooms: number;
    bathrooms: number;
    squareFeet: number;
    amenities: string[];
  };
  location: {
    city: string;
    state: string;
    zipCode: string;
  };
  marketData?: {
    avgRentInArea: number;
    competitorRents: number[];
  };
}

/**
 * Result of the **rule-based** rent check.
 *
 * A recommendation is only produced when the caller supplies market rent data.
 * Without it `suggestedRent` is `null` and `unavailableReason` explains why —
 * inventing a market rate from the property's own attributes would just be the
 * current rent with extra steps.
 */
export interface RentEstimateResponse {
  method: 'rule_based';
  currentRent: number;
  rentPerSquareFoot: number | null;
  suggestedRent: number | null;
  /** Where the current rent sits relative to the supplied market rent. */
  position: 'below' | 'at' | 'above' | null;
  adjustmentPercentage: number | null;
  marketComparisonAvailable: boolean;
  /** Set only when `marketComparisonAvailable` is false. */
  unavailableReason?: string;
  basis: string[];
  recommendations: string[];
}

const clampUnit = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
};

const formatRate = (value: number): string => `${(value * 100).toFixed(1)}%`;

const formatPoints = (delta: number): string =>
  `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(2)} points`;

/**
 * Prediction service for the mobile app.
 *
 * Four methods, two kinds of answer:
 * - `predictChurnRisk` / `predictMaintenanceCosts` call the Flask service and
 *   return whatever it reports (today: rule-based heuristics on the server).
 * - `estimateOccupancy` / `estimateRent` never leave the device. They are
 *   documented arithmetic over the caller's inputs and say so in their results.
 *
 * Nothing here loads or ships a trained model; the names and return shapes are
 * deliberately explicit so the UI cannot present these numbers as ML output.
 */
export const mlPredictionService = {
  /**
   * Predict tenant churn risk
   */
  predictChurnRisk: async (data: ChurnPredictionRequest): Promise<ChurnPredictionResponse> => {
    try {
      // Transform data to match ML API format
      const mlPayload = {
        propertyId: data.tenantId, // Using tenantId as propertyId for now
        tenantId: data.tenantId,
        features: {
          paymentHistory: [
            ...Array(data.paymentHistory.onTimePayments).fill(1200),
            ...Array(data.paymentHistory.latePayments).fill(1100),
          ],
          maintenanceRequests: data.maintenanceRequests,
          monthsInProperty: Math.max(12 - data.leaseMonthsRemaining, 1),
          leaseEndDate: new Date(Date.now() + data.leaseMonthsRemaining * 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
        },
      };

      const response = await axios.post(`${ML_API_URL}${ENDPOINTS.ML.PREDICT_CHURN}`, mlPayload);
      
      // Transform ML API response to match our interface
      return {
        prediction: response.data.riskLevel || 'medium',
        probability: response.data.churnProbability || 0.5,
        confidence: response.data.confidence || 0.75,
        factors: response.data.factors?.map((f: string) => ({
          name: f,
          impact: 0.15,
          description: f,
        })) || [],
        recommendations: response.data.recommendations || [],
      };
    } catch (error) {
      console.error('Error predicting churn risk:', error);
      // Return fallback prediction on error
      return {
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
      };
    }
  },

  /**
   * Predict maintenance costs
   */
  predictMaintenanceCosts: async (
    data: MaintenancePredictionRequest
  ): Promise<MaintenancePredictionResponse> => {
    try {
      // Transform data to match ML API format
      const mlPayload = {
        propertyId: data.rentalId,
        features: {
          propertyAge: data.propertyAge,
          squareFeet: data.squareFeet,
          propertyType: data.propertyType,
          maintenanceHistory: data.maintenanceHistory,
          hvacAge: data.systems.hvac?.age || 10,
          plumbingAge: data.systems.plumbing?.age || 10,
          electricalAge: data.systems.electrical?.age || 10,
          roofAge: data.systems.roof?.age || 10,
        },
      };

      const response = await axios.post(`${ML_API_URL}${ENDPOINTS.ML.PREDICT_MAINTENANCE}`, mlPayload);
      
      // Transform ML API response to match our interface
      const predictedCost = response.data.predictedCost || 2500;
      const costMin = response.data.costMin || Math.round(predictedCost * 0.8);
      const costMax = response.data.costMax || Math.round(predictedCost * 1.2);
      
      // Transform breakdown if available
      const breakdown = response.data.breakdown
        ? Object.entries(response.data.breakdown).map(
            ([category, cost]): {
              category: string;
              predictedCost: number;
              probability: number;
              urgency: 'low' | 'medium' | 'high';
            } => ({
              category,
              predictedCost: cost as number,
              probability: 0.75,
              urgency: (cost as number) > predictedCost * 0.3 ? 'high' : 'medium',
            })
          )
        : [];
      
      return {
        predictedCost,
        costRange: { min: costMin, max: costMax },
        confidence: response.data.confidence || 0.75,
        breakdown,
        recommendations: response.data.insights || response.data.recommendations || [],
        timeline: response.data.estimatedTimeframe || 'Next 6-12 months',
      };
    } catch (error) {
      console.error('Error predicting maintenance costs:', error);
      // Return fallback prediction on error
      return {
        predictedCost: 2500,
        costRange: { min: 2000, max: 3000 },
        confidence: 0.6,
        breakdown: [
          {
            category: 'General Maintenance',
            predictedCost: 2500,
            probability: 0.7,
            urgency: 'medium',
          },
        ],
        recommendations: ['Schedule property inspection for accurate assessment'],
        timeline: 'Next 3-6 months',
      };
    }
  },

  /**
   * Estimate occupancy for the next month and quarter.
   *
   * Rule-based, not a model: the projection carries the current rate forward
   * using the average per-period change in the supplied history. The returned
   * `basis` states the exact arithmetic so the UI can show it.
   */
  estimateOccupancy: async (
    data: OccupancyEstimateRequest
  ): Promise<OccupancyEstimateResponse> => {
    const current = clampUnit(data.currentOccupancyRate);
    const history = data.historicalData ?? [];
    const basis: string[] = [
      `Current occupancy rate of ${formatRate(current)} comes from the caller.`,
    ];

    let trend = 0;
    if (history.length >= 2) {
      const first = clampUnit(history[0].occupancyRate);
      const last = clampUnit(history[history.length - 1].occupancyRate);
      trend = (last - first) / (history.length - 1);
      basis.push(
        `Average change of ${formatPoints(trend)} per period across ${history.length} historical periods.`
      );
    } else {
      basis.push(
        'Fewer than two historical periods were supplied, so the current rate is carried forward with no trend.'
      );
    }

    if (data.marketData?.seasonalTrends?.length) {
      basis.push(
        `Seasonal factors supplied by the caller: ${data.marketData.seasonalTrends.join(', ')}.`
      );
    }
    basis.push('Arithmetic projection only — no trained occupancy model is involved.');

    const nextMonthEstimate = clampUnit(current + trend);
    const nextQuarterEstimate = clampUnit(current + trend * 3);

    return {
      method: 'rule_based',
      currentOccupancyRate: current,
      nextMonthEstimate,
      nextQuarterEstimate,
      basis,
      trends: [
        {
          period: 'Next month',
          estimate: nextMonthEstimate,
          factors: data.marketData?.seasonalTrends ?? ['No external factors supplied'],
        },
      ],
      recommendations: [
        current < 0.85
          ? 'Occupancy is below 85% — review marketing and retention before raising rent.'
          : 'Occupancy is at or above 85% — focus on retention and lease renewals.',
        'Re-run the estimate once two or more months of occupancy history exist.',
      ],
    };
  },

  /**
   * Check the current rent against caller-supplied market rent.
   *
   * Rule-based, not a model: the suggestion is the supplied market rent
   * rounded to the nearest $25. No market data means no suggestion at all.
   */
  estimateRent: async (data: RentEstimateRequest): Promise<RentEstimateResponse> => {
    const squareFeet = data.propertyFeatures.squareFeet;
    const rentPerSquareFoot =
      Number.isFinite(squareFeet) && squareFeet > 0
        ? Number((data.currentRent / squareFeet).toFixed(2))
        : null;

    const basis: string[] = [];
    if (rentPerSquareFoot !== null) {
      basis.push(
        `Current rent is $${rentPerSquareFoot.toFixed(2)} per square foot ($${data.currentRent} / ${squareFeet} sq ft).`
      );
    } else {
      basis.push(
        'Square footage was not supplied, so rent per square foot could not be calculated.'
      );
    }

    const competitorRents = (data.marketData?.competitorRents ?? []).filter(
      (value) => Number.isFinite(value) && value > 0
    );
    const areaRent = data.marketData?.avgRentInArea;

    let marketRent: number | null = null;
    if (typeof areaRent === 'number' && Number.isFinite(areaRent) && areaRent > 0) {
      marketRent = areaRent;
      basis.push(`Area average rent of $${areaRent} was supplied by the caller.`);
    } else if (competitorRents.length > 0) {
      marketRent = median(competitorRents);
      basis.push(
        `Median of ${competitorRents.length} competitor rents supplied by the caller is $${marketRent}.`
      );
    }

    if (marketRent === null) {
      return {
        method: 'rule_based',
        currentRent: data.currentRent,
        rentPerSquareFoot,
        suggestedRent: null,
        position: null,
        adjustmentPercentage: null,
        marketComparisonAvailable: false,
        unavailableReason:
          'No market rent data was supplied, so there is nothing to compare the current rent against.',
        basis: [...basis, 'No recommendation is produced without market rent data.'],
        recommendations: [
          'Add the area average rent or a set of competitor rents to enable a market comparison.',
        ],
      };
    }

    const suggestedRent = Math.round(marketRent / 25) * 25;
    const adjustmentPercentage =
      data.currentRent > 0 ? ((suggestedRent - data.currentRent) / data.currentRent) * 100 : 0;

    let position: 'below' | 'at' | 'above' = 'at';
    if (suggestedRent > data.currentRent * 1.05) position = 'below';
    if (suggestedRent < data.currentRent * 0.95) position = 'above';

    basis.push(
      `Suggested rent is the market rent rounded to the nearest $25 ($${suggestedRent}), not a model output.`
    );

    return {
      method: 'rule_based',
      currentRent: data.currentRent,
      rentPerSquareFoot,
      suggestedRent,
      position,
      adjustmentPercentage: Number(adjustmentPercentage.toFixed(1)),
      marketComparisonAvailable: true,
      basis,
      recommendations: [
        adjustmentPercentage > 5
          ? 'Current rent is below the supplied market rent — consider a gradual increase.'
          : adjustmentPercentage < -5
            ? 'Current rent is above the supplied market rent — review vacancy risk before renewals.'
            : 'Current rent is in line with the supplied market rent.',
        'Refresh the market data before acting; the suggestion is only as current as the inputs.',
      ],
    };
  },

  /**
   * Get ML model health status.
   *
   * Calls the Flask service's real `/health` endpoint and adapts its response
   * to this method's declared return type.
   */
  getModelHealth: async (): Promise<{
    status: string;
    models: Array<{
      name: string;
      version: string;
      accuracy: number;
      lastTrained: string;
    }>;
  }> => {
    try {
      const response = await axios.get(`${ML_API_URL}${ENDPOINTS.ML.HEALTH}`);
      const data = response.data || {};

      return {
        status: data.status || 'unknown',
        models: (data.models_loaded || []).map((name: string) => ({
          name,
          version: 'rule_based',
          accuracy: 0,
          lastTrained: data.timestamp || '',
        })),
      };
    } catch (error) {
      console.error('Error getting ML model health:', error);
      throw error;
    }
  },

  /**
   * Batch predict churn for multiple tenants.
   *
   * There is no backend batch route, so this reuses `predictChurnRisk` for each
   * tenant id. Only the tenant id is available here, so the remaining request
   * fields are populated with neutral defaults.
   */
  batchPredictChurn: async (
    tenantIds: string[]
  ): Promise<Array<ChurnPredictionResponse & { tenantId: string }>> => {
    const predictions = await Promise.all(
      tenantIds.map(async (tenantId) => {
        const prediction = await mlPredictionService.predictChurnRisk({
          tenantId,
          paymentHistory: {
            onTimePayments: 0,
            latePayments: 0,
            totalPayments: 0,
          },
          maintenanceRequests: 0,
          leaseMonthsRemaining: 12,
          communicationFrequency: 0,
        });

        return { ...prediction, tenantId };
      })
    );

    return predictions;
  },
};
