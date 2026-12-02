import { 
  AISummary,
  CompetitorData,
  MarketOpportunity,
  MarketTrend,
  DemandForecast
} from '../types/market-intelligence';

// Mock data for development
export const mockMarketIntelligenceService = {
  fetchMarketSummary: async (): Promise<AISummary> => {
    return {
      id: 'mock-summary-1',
      title: 'Market Intelligence Summary',
      content: 'The current market shows strong demand with moderate supply constraints.',
      confidence: 85,
      timestamp: new Date(),
      keyInsights: [
        'Rental demand increased by 12% this quarter',
        'Average rent prices are 5% above market average',
        'Vacancy rates remain low at 3.2%'
      ],
      marketCondition: 'favorable',
      recommendations: [],
      riskFactors: [],
      opportunities: []
    };
  },

  fetchCompetitorActivity: async (): Promise<CompetitorData[]> => {
    return [
      {
        id: 'comp-1',
        name: 'Premium Properties LLC',
        marketShare: 15.2,
        occupancyRate: 96.5,
        address: 'New York, NY',
        location: [40.7128, -74.0060],
        rentRange: [2200, 2600],
        amenities: ['Gym', 'Parking'],
        propertyType: 'multi_family',
        units: 120,
        recentActivity: [
          {
            id: 'activity-1',
            type: 'new_listing',
            description: 'Acquired 3 new properties',
            date: new Date(),
            impact: 'positive',
            confidence: 80
          }
        ]
      }
    ];
  },

  fetchMarketOpportunities: async (): Promise<MarketOpportunity[]> => {
    return [
      {
        id: 'opp-1',
        title: 'Rent Optimization Opportunity',
        description: 'Current rent is 8% below market rate',
        type: 'pricing',
        priority: 'high',
        potentialImpact: 'Increase monthly rental income by 8%',
        actionItems: ['Review comparable rents', 'Prepare rent adjustment notice'],
        estimatedROI: 12.5,
        timeline: '2-4 weeks',
        confidence: { value: 88, level: 'high' }
      }
    ];
  },

  fetchMarketTrends: async (): Promise<MarketTrend[]> => {
    return [
      {
        id: 'trend-1',
        metric: 'average_rent',
        currentValue: 2200,
        previousValue: 2125,
        change: 75,
        changePercent: 3.5,
        trend: 'up',
        timeframe: '2024-01',
        unit: '$',
        category: 'rent'
      }
    ];
  },

  fetchDemandForecasts: async (): Promise<DemandForecast[]> => {
    return [
      {
        id: 'forecast-1',
        period: '2024-Q2',
        predictedDemand: 85,
        confidence: { value: 82, level: 'high' },
        factors: [
          {
            name: 'Seasonal Trends',
            impact: 0.3,
            description: 'Spring moving season increases demand',
            weight: 0.3
          }
        ],
        seasonalAdjustment: 0.05,
        trendDirection: 'increasing'
      }
    ];
  },

  submitMarketFeedback: async (): Promise<boolean> => {
    return true;
  }
};
