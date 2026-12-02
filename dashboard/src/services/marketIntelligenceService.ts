import { apiService } from './apiService';
import type {
  AISummary,
  CompetitorData,
  CompetitorFilters,
  DemandForecast,
  MarketAlert,
  MarketFilters,
  MarketIntelligence,
  MarketOpportunity,
  MarketTrend
} from '../types/market-intelligence';

/**
 * `apiService` wraps every response in `{ data?: T; error?: any }`. The typed
 * `get*` helpers below surface the payload directly, so unwrap it as T. The
 * helper is an identity function at runtime (no behavior change).
 */
const unwrap = <T>(response: { data?: T }): T => response.data as T;

const get = async <T>(url: string, params?: object): Promise<T> => unwrap(await apiService.get<T>(url, params));

export const marketIntelligenceService = {
  // Get market intelligence overview
  fetchMarketIntelligence: () => apiService.get<MarketIntelligence>('/ai'),

  // Get AI-generated market summary
  fetchMarketSummary: () => apiService.get<AISummary>('/ai/summary'),

  // Get competitor activity data
  fetchCompetitorActivity: () => apiService.get<CompetitorData[]>('/ai/competitors'),

  // Get market opportunities
  fetchMarketOpportunities: () => apiService.get<MarketOpportunity[]>('/ai/opportunities'),

  // Get market trends
  fetchMarketTrends: () => apiService.get<MarketTrend[]>('/ai/trends'),

  // Get demand forecasts
  fetchDemandForecasts: () => apiService.get<DemandForecast[]>('/ai/forecasts'),

  // Submit feedback on market intelligence
  submitMarketFeedback: async (
    contentId: string,
    feedback: { type: 'positive' | 'negative'; comment?: string }
  ): Promise<boolean> => {
    try {
      await apiService.post('/ai/feedback', {
        contentId,
        feedback,
        timestamp: new Date(),
      });
      return true;
    } catch (error) {
      console.error('Error submitting market feedback:', error);
      return false;
    }
  },

  // Get property valuation
  getPropertyValuation: (propertyId?: string) => 
    apiService.get(`/ai/valuation${propertyId ? `?propertyId=${propertyId}` : ''}`),

  // Get investment analysis
  getInvestmentAnalysis: (propertyIds: string[]) => 
    apiService.post('/ai/investment-analysis', { propertyIds }),

  // Get rental market analysis
  getRentalMarketAnalysis: (location?: string) => 
    apiService.get(`/ai/rental-analysis${location ? `?location=${location}` : ''}`),

  // Get market alerts
  getMarketAlerts: (location?: string) => get<MarketAlert[]>('/ai/alerts', { location }),

  // ---------------------------------------------------------------------------
  // Typed `get*` accessors used by the React Query hooks
  // ---------------------------------------------------------------------------

  // Get complete market intelligence overview
  getMarketIntelligenceOverview: (location?: string) =>
    get<MarketIntelligence>('/ai', { location }),

  // Get market trends
  getMarketTrends: (location?: string, timeRange?: string) =>
    get<MarketTrend[]>('/ai/trends', { location, timeRange }),

  // Get competitor data
  getCompetitorData: (location?: string, filters?: CompetitorFilters) =>
    get<CompetitorData[]>('/ai/competitors', { location, ...filters }),

  // Get demand forecasts
  getDemandForecasts: (location?: string, timeRange?: string) =>
    get<DemandForecast[]>('/ai/forecasts', { location, timeRange }),

  // Get market opportunities
  getMarketOpportunities: (location?: string, filters?: MarketFilters) =>
    get<MarketOpportunity[]>('/ai/opportunities', { location, ...filters }),

  // Get AI-generated market summary
  getAIMarketSummary: (location?: string, timeRange?: string) =>
    get<AISummary>('/ai/summary', { location, timeRange }),

  // Get a single competitor analysis
  getCompetitorAnalysis: (competitorId: string) =>
    get<CompetitorData>(`/ai/competitors/${competitorId}`),

  // Refresh the market intelligence snapshot
  refreshMarketData: (location?: string) =>
    get<MarketIntelligence>('/ai', { location }),

  // Subscribe to a market alert
  subscribeToMarketAlert: async (
    alertType: string,
    location: string,
    threshold?: number,
    email?: string
  ): Promise<void> => {
    await apiService.post('/ai/alerts/subscribe', { alertType, location, threshold, email });
  },

  // Unsubscribe from a market alert
  unsubscribeFromMarketAlert: async (alertId: string): Promise<void> => {
    await apiService.delete(`/ai/alerts/subscribe/${alertId}`);
  }
};
