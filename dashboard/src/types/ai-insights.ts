/**
 * AI Insights Dashboard Types
 * Types for the AI insights dashboard components and data models
 */

import { AIExplanation } from './ai';

export type InsightCategory = 'financial' | 'operational' | 'tenant_satisfaction';
export type InsightPriority = 'low' | 'medium' | 'high' | 'critical';
export type InsightImpact = 'low' | 'medium' | 'high';
export type TrendDirection = 'up' | 'down' | 'stable';
export type TimeRange = '7d' | '30d' | '90d' | '1y';

/**
 * Individual insight data structure
 */
export interface Insight {
  id: string;
  title: string;
  description: string; // Changed from summary to description
  /** Legacy field kept for existing consumers that still read `summary`. */
  summary?: string;
  category: InsightCategory;
  priority: InsightPriority;
  confidence: number;
  impact: number; // Changed from InsightImpact to number
  recommendations: AIRecommendation[];
  timestamp: string; // Changed from Date to string
  trend: TrendDirection;
  explanation?: AIExplanation | string;
  chartData?: ChartData;
  metrics?: InsightMetric[];
  tags?: string[];
  // Read state and feedback metadata used by the React Query hooks
  read?: boolean;
  readAt?: Date;
  userFeedback?: InsightFeedback;
  feedbackSubmitted?: boolean;
}

/**
 * AI-generated recommendation
 */
export interface AIRecommendation {
  id: string;
  title: string;
  description: string;
  priority: InsightPriority;
  // Removed: confidence, estimatedImpact, timeline, effort, category
  actions: RecommendationAction[];
  status?: 'pending' | 'in_progress' | 'implemented' | 'dismissed';
  implementedAt?: Date;
}

/**
 * Actionable step within a recommendation
 */
export interface RecommendationAction {
  id: string;
  description: string;
  completed: boolean;
  dueDate?: Date;
  assignee?: string;
}

/**
 * Insight category grouping
 */
export interface InsightCategoryGroup {
  id: string;
  name: string;
  category: InsightCategory;
  insights: Insight[];
  totalCount: number;
  priority?: number;
  icon?: string;
  color?: string;
}

/**
 * Chart data for visualizations
 */
export interface ChartData {
  type: 'line' | 'bar' | 'pie' | 'doughnut' | 'area';
  labels: string[];
  datasets: ChartDataset[];
  options?: any;
}

/**
 * Chart dataset
 */
export interface ChartDataset {
  label: string;
  data: number[];
  backgroundColor?: string | string[];
  borderColor?: string;
  borderWidth?: number;
  fill?: boolean;
}

/**
 * Insight metric
 */
export interface InsightMetric {
  name: string;
  value: number | string;
  unit?: string;
  change?: number;
  changeType?: TrendDirection;
  target?: number;
  format?: 'currency' | 'percentage' | 'number' | 'text';
}

/**
 * Filter options for insights
 */
export interface InsightFilters {
  categories: InsightCategory[];
  priorities: InsightPriority[];
  timeRange: TimeRange;
  searchQuery: string;
  sortBy: 'priority' | 'confidence' | 'impact' | 'timestamp';
  sortOrder: 'asc' | 'desc';
}

/**
 * Dashboard state
 */
export interface InsightsDashboardState {
  categories: InsightCategoryGroup[];
  selectedInsight: Insight | null;
  filters: InsightFilters;
  loading: boolean;
  error: string | null;
  lastUpdated: Date | null;
}

/**
 * Aggregated dashboard payload returned by the insights service
 */
export interface InsightsDashboard {
  categories: InsightCategoryGroup[];
  lastUpdated: Date;
  refreshing?: boolean;
}

/**
 * User feedback for an insight
 */
export interface InsightFeedback {
  helpful: boolean;
  comment?: string;
  actionTaken?: boolean;
}

/**
 * API response for insights
 */
export interface InsightsResponse {
  data: Insight[]; // Changed to match backend response
  status: string; // Added status
}

/**
 * Insight detail modal props
 */
export interface InsightDetailModalProps {
  insight: Insight | null;
  open: boolean;
  onClose: () => void;
  onRecommendationAction: (recommendationId: string, actionId: string) => void;
}

/**
 * Insight card props
 */
export interface InsightCardProps {
  insight: Insight;
  onClick: (insight: Insight) => void;
  showCategory?: boolean;
  compact?: boolean;
}

/**
 * Category section props
 */
export interface CategorySectionProps {
  category: InsightCategoryGroup;
  onInsightClick: (insight: Insight) => void;
  expanded?: boolean;
  onToggleExpanded?: () => void;
}

/**
 * Filters panel props
 */
export interface FiltersPanelProps {
  filters: InsightFilters;
  onFiltersChange: (filters: Partial<InsightFilters>) => void;
  categories: InsightCategoryGroup[];
}
