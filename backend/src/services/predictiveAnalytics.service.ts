import { spawn } from 'child_process';
import path from 'path';
import axios from 'axios';
import { aiOrchestrationService } from './aiOrchestration.service';

/**
 * Canonical Python prediction service
 * (backend/src/predictive-analytics/api-simple.py) runs on port 5001. Port 5000 is
 * claimed by macOS ControlCenter (AirPlay Receiver), so it is not a usable default.
 * The Flask API speaks camelCase for the churn/maintenance contracts.
 */
const DEFAULT_ML_API_URL = 'http://localhost:5001';
const DEFAULT_ML_API_TIMEOUT_MS = 5000;

/**
 * The price and tenant-screening models used to be hardcoded to
 * `http://localhost:5000/predict`, a host that serves nothing: port 5000 is
 * AirPlay on macOS and neither Flask app under `predictive-analytics/` exposes a
 * `/predict` route. The endpoint is now configurable, and the call fails fast
 * when it is unset instead of hanging on a dead connection (axios has no default
 * timeout). `pricing.service` already falls back to its own calculation when this
 * throws, so the fail-fast path is the normal one until a model is deployed.
 */
const PREDICTION_API_URL = process.env.PREDICTION_API_URL;
const PREDICTION_API_TIMEOUT_MS =
  Number.parseInt(process.env.PREDICTION_API_TIMEOUT ?? '', 10) || 5000;

function requirePredictionApi(): string {
  if (!PREDICTION_API_URL) {
    throw new Error(
      'Prediction model endpoint is not configured (set PREDICTION_API_URL)'
    );
  }
  return PREDICTION_API_URL.replace(/\/$/, '');
}

export type ChurnRiskLevel = 'low' | 'medium' | 'high';

export interface ChurnPredictionFeatures {
  paymentHistory?: number[];
  maintenanceRequests?: number;
  monthsInProperty?: number;
  leaseEndDate?: string;
}

export interface MaintenancePredictionFeatures {
  propertyAge?: number;
  lastMaintenanceCost?: number;
  systemAges?: Record<string, number>;
}

export interface ChurnPrediction {
  propertyId: string;
  tenantId: string;
  churnProbability: number;
  riskLevel: ChurnRiskLevel;
  factors: string[];
  recommendations: string[];
  modelUsed: string;
  timestamp: string;
}

export interface MaintenancePrediction {
  propertyId: string;
  predictedCost: number;
  confidence: number;
  timeframe: string;
  breakdown: Record<string, number>;
  insights: string[];
  modelUsed: string;
  timestamp: string;
}

type ChurnPredictionPayload = Omit<ChurnPrediction, 'propertyId' | 'tenantId'>;
type MaintenancePredictionPayload = Omit<MaintenancePrediction, 'propertyId'>;

function getMlApiBaseUrl(): string {
  // Read the environment per call so the URL can be overridden at runtime.
  return process.env.ML_API_URL || DEFAULT_ML_API_URL;
}

function getMlApiTimeoutMs(): number {
  const configured = Number.parseInt(process.env.ML_API_TIMEOUT ?? '', 10);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_ML_API_TIMEOUT_MS;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function postToMlApi(pathname: string, body: unknown): Promise<unknown> {
  const response = await axios.post(`${getMlApiBaseUrl()}${pathname}`, body, {
    timeout: getMlApiTimeoutMs(),
    headers: {
      'Content-Type': 'application/json',
    },
  });
  return response.data;
}

/**
 * Validate the churn response against the contract served by api-simple.py.
 * Returns null when the payload is not usable, so callers can fall back instead
 * of propagating a half-populated prediction to API consumers.
 */
function parseChurnPrediction(payload: unknown): ChurnPredictionPayload | null {
  if (!isRecord(payload)) {
    return null;
  }

  const { churnProbability, riskLevel, factors, recommendations, modelUsed, timestamp } = payload;

  if (
    typeof churnProbability !== 'number' ||
    !Number.isFinite(churnProbability) ||
    churnProbability < 0 ||
    churnProbability > 1
  ) {
    return null;
  }

  if (riskLevel !== 'low' && riskLevel !== 'medium' && riskLevel !== 'high') {
    return null;
  }

  if (!isStringArray(factors) || !isStringArray(recommendations)) {
    return null;
  }

  return {
    churnProbability,
    riskLevel,
    factors,
    recommendations,
    modelUsed: typeof modelUsed === 'string' ? modelUsed : 'unknown',
    timestamp: typeof timestamp === 'string' ? timestamp : new Date().toISOString(),
  };
}

/**
 * Validate the maintenance response against the contract served by api-simple.py.
 * Returns null when the payload is not usable, so callers can fall back.
 */
function parseMaintenancePrediction(payload: unknown): MaintenancePredictionPayload | null {
  if (!isRecord(payload)) {
    return null;
  }

  const { predictedCost, confidence, timeframe, breakdown, insights, modelUsed, timestamp } = payload;

  if (typeof predictedCost !== 'number' || !Number.isFinite(predictedCost) || predictedCost <= 0) {
    return null;
  }

  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence <= 0 || confidence > 1) {
    return null;
  }

  if (typeof timeframe !== 'string' || !isRecord(breakdown) || !isStringArray(insights)) {
    return null;
  }

  const numericBreakdown: Record<string, number> = {};
  for (const [system, cost] of Object.entries(breakdown)) {
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) {
      return null;
    }
    numericBreakdown[system] = cost;
  }

  return {
    predictedCost,
    confidence,
    timeframe,
    breakdown: numericBreakdown,
    insights,
    modelUsed: typeof modelUsed === 'string' ? modelUsed : 'unknown',
    timestamp: typeof timestamp === 'string' ? timestamp : new Date().toISOString(),
  };
}

/**
 * Local rule-based churn prediction mirroring the Flask fallback logic, used when
 * the ML API is unreachable, errors, times out, or returns an unusable payload.
 */
function buildChurnFallback(
  propertyId: string,
  tenantId: string,
  features: ChurnPredictionFeatures
): ChurnPrediction {
  const paymentHistory = features.paymentHistory ?? [];
  const maintenanceRequests = features.maintenanceRequests ?? 0;
  const monthsInProperty = features.monthsInProperty ?? 12;

  let riskScore = 0;
  const factors: string[] = [];
  const recommendations: string[] = [];

  if (paymentHistory.length >= 3) {
    const recentPayments = paymentHistory.slice(-3);
    const averagePayment =
      recentPayments.reduce((total, payment) => total + payment, 0) / recentPayments.length;
    if (Math.min(...recentPayments) < averagePayment * 0.9) {
      riskScore += 0.25;
      factors.push('Late or reduced payments in last 3 months');
      recommendations.push('Schedule payment discussion meeting');
    }
  }

  if (maintenanceRequests > 5) {
    riskScore += 0.2;
    factors.push('Multiple maintenance requests');
    recommendations.push('Address outstanding maintenance concerns');
  } else if (maintenanceRequests > 3) {
    riskScore += 0.1;
    factors.push('Several maintenance requests');
  }

  if (monthsInProperty < 6) {
    riskScore += 0.15;
    factors.push('New tenant (less than 6 months)');
    recommendations.push('Conduct new tenant satisfaction survey');
  } else if (monthsInProperty > 24) {
    riskScore -= 0.1;
    factors.push('Long-term tenant');
  }

  riskScore = Math.round(Math.max(0, Math.min(1, riskScore)) * 100) / 100;

  let riskLevel: ChurnRiskLevel = 'low';
  if (riskScore >= 0.7) {
    riskLevel = 'high';
    recommendations.push('Immediate retention action required');
  } else if (riskScore >= 0.4) {
    riskLevel = 'medium';
    recommendations.push('Monitor situation closely');
  }

  if (factors.length === 0) {
    factors.push('No significant risk factors detected');
  }
  if (recommendations.length === 0) {
    recommendations.push('Continue standard tenant relations');
  }

  return {
    propertyId,
    tenantId,
    churnProbability: riskScore,
    riskLevel,
    factors,
    recommendations,
    modelUsed: 'rule_based_fallback',
    timestamp: new Date().toISOString(),
  };
}

/**
 * Local rule-based maintenance prediction mirroring the Flask fallback logic, used
 * when the ML API is unreachable, errors, times out, or returns an unusable payload.
 */
function buildMaintenanceFallback(
  propertyId: string,
  features: MaintenancePredictionFeatures
): MaintenancePrediction {
  const propertyAge = features.propertyAge ?? 10;
  const systemAges = features.systemAges ?? {};
  const hvacAge = systemAges.HVAC ?? 10;
  const plumbingAge = systemAges.Plumbing ?? 10;
  const electricalAge = systemAges.Electrical ?? 10;

  const breakdown: Record<string, number> = {};
  const insights: string[] = [];

  if (propertyAge > 20) {
    insights.push('Property age over 20 years - expect higher costs');
  } else if (propertyAge > 10) {
    insights.push('Aging property - moderate cost increase expected');
  }

  if (hvacAge > 15) {
    breakdown.HVAC = 3500;
    insights.push('HVAC system nearing end of life - replacement may be needed');
  } else if (hvacAge > 10) {
    breakdown.HVAC = 2000;
    insights.push('HVAC system aging - increase preventive maintenance');
  } else {
    breakdown.HVAC = 800;
  }

  if (plumbingAge > 20) {
    breakdown.Plumbing = 2500;
    insights.push('Plumbing system very old - inspect for leaks');
  } else if (plumbingAge > 10) {
    breakdown.Plumbing = 1500;
  } else {
    breakdown.Plumbing = 600;
  }

  if (electricalAge > 15) {
    breakdown.Electrical = 2000;
    insights.push('Electrical system aging - safety inspection recommended');
  } else if (electricalAge > 10) {
    breakdown.Electrical = 1000;
  } else {
    breakdown.Electrical = 500;
  }

  const predictedCost = Object.values(breakdown).reduce((total, cost) => total + cost, 0);

  if (insights.length === 0) {
    insights.push('Property in good condition - routine maintenance expected');
  }

  return {
    propertyId,
    predictedCost,
    confidence: propertyAge > 15 ? 0.8 : 0.85,
    timeframe: 'next_quarter',
    breakdown,
    insights,
    modelUsed: 'rule_based_fallback',
    timestamp: new Date().toISOString(),
  };
}

class PredictiveAnalyticsService {
  /**
   * Predict tenant churn risk through the Python ML API, falling back to the
   * equivalent local rule-based prediction when the API fails. The returned
   * identity fields always echo the requested property/tenant.
   */
  async predictChurnRisk(
    propertyId: string,
    tenantId: string,
    features: ChurnPredictionFeatures = {}
  ): Promise<ChurnPrediction> {
    try {
      const payload = await postToMlApi('/predict/churn', { propertyId, tenantId, features });
      const prediction = parseChurnPrediction(payload);

      if (!prediction) {
        throw new Error('ML API returned a malformed churn prediction');
      }

      return { propertyId, tenantId, ...prediction };
    } catch (error) {
      console.warn(
        `ML API churn prediction failed, using rule-based fallback: ${errorMessage(error)}`
      );
      return buildChurnFallback(propertyId, tenantId, features);
    }
  }

  /**
   * Predict maintenance cost through the Python ML API, falling back to the
   * equivalent local rule-based prediction when the API fails. The returned
   * propertyId always echoes the requested property.
   */
  async predictMaintenanceCost(
    propertyId: string,
    features: MaintenancePredictionFeatures = {}
  ): Promise<MaintenancePrediction> {
    try {
      const payload = await postToMlApi('/predict/maintenance', { propertyId, features });
      const prediction = parseMaintenancePrediction(payload);

      if (!prediction) {
        throw new Error('ML API returned a malformed maintenance prediction');
      }

      return { propertyId, ...prediction };
    } catch (error) {
      console.warn(
        `ML API maintenance prediction failed, using rule-based fallback: ${errorMessage(error)}`
      );
      return buildMaintenanceFallback(propertyId, features);
    }
  }

  async getPriceRecommendation(propertyData: any): Promise<any> {
    try {
      const response = await axios.post(`${requirePredictionApi()}/predict`, [propertyData], {
        timeout: PREDICTION_API_TIMEOUT_MS,
      });
      const recommendedPrice = response.data[0];
      return { recommendedPrice };
    } catch (error) {
      throw new Error(`Prediction API error: ${error}`);
    }
  }

  /**
   * Calls the deployed predictive analytics REST API to predict tenant screening issues.
   * @param applicationData - The applicant or application data to send for prediction.
   * @returns The prediction result from the Python model API.
   */
  async predictTenantScreeningIssues(applicationData: any): Promise<any> {
    try {
      const response = await axios.post(`${requirePredictionApi()}/predict`, applicationData, {
        timeout: PREDICTION_API_TIMEOUT_MS,
      });
      return response.data;
    } catch (error) {
      throw new Error(`Prediction API error: ${error}`);
    }
  }

  async getTenantScreeningAlerts(): Promise<any> {
    try {
      const prompt = `Generate a list of tenant screening alerts based on the following data: ${JSON.stringify(
        {} // In a real scenario, you'd pass actual tenant data here
      )}.

      Each alert should have a type, severity (low, medium, high), message, and a tenantId.`;

      const result = await aiOrchestrationService.generateText(prompt);
      // Assuming the AI returns a JSON string that can be parsed into an array of alerts
      return JSON.parse(result);
    } catch (error) {
      throw new Error(`Failed to fetch tenant screening alerts: ${error}`);
    }
  }
}

export const predictiveAnalyticsService = new PredictiveAnalyticsService();
