/**
 * AI Insights Service
 * Service for fetching and managing AI insights data
 */

import { 
  Insight, 
  InsightCategoryGroup, 
  InsightsResponse, 
  InsightFilters, 
  AIRecommendation,
  TimeRange,
  InsightCategory,
  InsightsDashboard,
  ChartData
} from '../types/ai-insights';
import { AIExplanation } from '../types/ai';
import { apiService } from './apiService';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

/**
 * `apiService` wraps every response in `{ data?: T; error?: any }`. These
 * methods surface the payload directly, so unwrap it as the declared T. The
 * helper is an identity function at runtime (no behavior change).
 */
const unwrap = <T>(response: { data?: T }): T => response.data as T;

class AIInsightsService {
  /**
   * Fetch insights with filtering and pagination
   */
  async getInsights(filters?: Partial<InsightFilters>): Promise<InsightsResponse> {
    try {
      const response = await apiService.get<InsightsResponse>('/ai/insights', filters || {});
      return unwrap(response);
    } catch (error) {
      console.error('Error fetching insights:', error);
      throw new Error('Failed to fetch insights');
    }
  }

  /**
   * Get aggregated insights dashboard data
   */
  async getInsightsDashboard(propertyId?: string, timeRange?: string): Promise<InsightsDashboard> {
    try {
      const response = await apiService.get<InsightsDashboard>('/ai/insights/dashboard', {
        propertyId,
        timeRange,
      });
      return unwrap(response);
    } catch (error) {
      console.error('Error fetching insights dashboard:', error);
      throw new Error('Failed to fetch insights dashboard');
    }
  }

  /**
   * Get insight by ID
   */
  async getInsightById(id: string): Promise<Insight | null> {
    try {
      const response = await apiService.get<Insight>(`/ai/insights/${id}`);
      return unwrap(response);
    } catch (error) {
      console.error('Error fetching insight:', error);
      throw new Error('Failed to fetch insight');
    }
  }

  /**
   * Alias for getInsightById used by the React Query hooks
   */
  async getInsight(id: string): Promise<Insight | null> {
    return this.getInsightById(id);
  }

  /**
   * Get the AI explanation for an insight
   */
  async getInsightExplanation(insightId: string): Promise<AIExplanation> {
    try {
      const response = await apiService.get<AIExplanation>(`/ai/insights/${insightId}/explanation`);
      return unwrap(response);
    } catch (error) {
      console.error('Error fetching insight explanation:', error);
      throw new Error('Failed to fetch insight explanation');
    }
  }

  /**
   * Get insights by category
   */
  async getInsightsByCategory(
    category: InsightCategory,
    filters?: Partial<InsightFilters>,
    timeRange?: TimeRange
  ): Promise<Insight[]> {
    try {
      const response = await this.getInsights({
        ...filters,
        categories: [category],
        ...(timeRange ? { timeRange } : {}),
      });
      return response.data;
    } catch (error) {
      console.error('Error fetching insights by category:', error);
      throw new Error('Failed to fetch insights by category');
    }
  }

  /**
   * Update recommendation action status
   */
  async updateRecommendationAction(
    insightId: string, 
    recommendationId: string, 
    actionId: string, 
    completed: boolean
  ): Promise<void> {
    try {
      await apiService.put(`/ai/insights/${insightId}/recommendations/${recommendationId}/actions/${actionId}`, {
        completed
      });
    } catch (error) {
      console.error('Error updating recommendation action:', error);
      throw new Error('Failed to update recommendation action');
    }
  }

  /**
   * Mark a recommendation as implemented
   */
  async implementRecommendation(
    insightId: string,
    recommendationId: string,
    implementationNotes?: string
  ): Promise<void> {
    try {
      await apiService.post(
        `/ai/insights/${insightId}/recommendations/${recommendationId}/implement`,
        { implementationNotes }
      );
    } catch (error) {
      console.error('Error implementing recommendation:', error);
      throw new Error('Failed to implement recommendation');
    }
  }

  /**
   * Force a refresh of the generated insights
   */
  async refreshInsights(propertyId?: string): Promise<void> {
    try {
      await apiService.post('/ai/insights/refresh', { propertyId });
    } catch (error) {
      console.error('Error refreshing insights:', error);
      throw new Error('Failed to refresh insights');
    }
  }

  /**
   * Submit feedback for insight
   */
  async submitInsightFeedback(insightId: string, feedback: {
    helpful: boolean;
    comment?: string;
    actionTaken?: boolean;
  }): Promise<void> {
    try {
      await apiService.post(`/ai/insights/${insightId}/feedback`, feedback);
    } catch (error) {
      console.error('Error submitting feedback:', error);
      throw new Error('Failed to submit feedback');
    }
  }

  /**
   * Get dashboard summary metrics
   */
  async getDashboardSummary(): Promise<{
    totalInsights: number;
    highPriorityCount: number;
    avgConfidence: number;
    categoryCounts: Record<string, number>;
    lastUpdated: Date;
  }> {
    try {
      const response = await apiService.get<{
        totalInsights: number;
        highPriorityCount: number;
        avgConfidence: number;
        categoryCounts: Record<string, number>;
        lastUpdated: Date;
      }>('/ai/insights/dashboard-summary');
      return unwrap(response);
    } catch (error) {
      console.error('Error fetching dashboard summary:', error);
      throw new Error('Failed to fetch dashboard summary');
    }
  }

  /**
   * Get insight categories
   */
  async getInsightCategories(): Promise<InsightCategoryGroup[]> {
    try {
      const response = await apiService.get<InsightCategoryGroup[]>('/ai/insights/categories');
      return unwrap(response);
    } catch (error) {
      console.error('Error fetching insight categories:', error);
      throw new Error('Failed to fetch insight categories');
    }
  }

  /**
   * Get insights timeline
   */
  async getInsightsTimeline(timeRange: TimeRange): Promise<{
    insights: Insight[];
    trends: Array<{
      category: string;
      trend: 'up' | 'down' | 'stable';
      change: number;
    }>;
  }> {
    try {
      const response = await apiService.get<{
        insights: Insight[];
        trends: Array<{
          category: string;
          trend: 'up' | 'down' | 'stable';
          change: number;
        }>;
      }>(`/ai/insights/timeline?range=${timeRange}`);
      return unwrap(response);
    } catch (error) {
      console.error('Error fetching insights timeline:', error);
      throw new Error('Failed to fetch insights timeline');
    }
  }

  /**
   * Regenerate insight
   */
  async regenerateInsight(insightId: string): Promise<Insight> {
    try {
      const response = await apiService.post<Insight>(`/ai/insights/${insightId}/regenerate`);
      return unwrap(response);
    } catch (error) {
      console.error('Error regenerating insight:', error);
      throw new Error('Failed to regenerate insight');
    }
  }

  /**
   * Mark insight as read/unread
   */
  async markInsightAsRead(insightId: string, read?: boolean): Promise<void> {
    try {
      await apiService.put(`/ai/insights/${insightId}/read`, { read });
    } catch (error) {
      console.error('Error marking insight as read:', error);
      throw new Error('Failed to mark insight as read');
    }
  }

  /**
   * Get AI recommendations based on current insights
   */
  async getAIRecommendations(filters?: {
    category?: string;
    priority?: string;
    limit?: number;
  }): Promise<AIRecommendation[]> {
    try {
      const response = await apiService.post<AIRecommendation[]>('/ai/recommendations', filters || {});
      return unwrap(response);
    } catch (error) {
      console.error('Error fetching AI recommendations:', error);
      throw new Error('Failed to fetch AI recommendations');
    }
  }
}

export const aiInsightsService = new AIInsightsService();
export default aiInsightsService;
