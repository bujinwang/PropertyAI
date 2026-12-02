export interface BuildingHealth {
  overallScore: number;
  categories: HealthCategory[];
  hotspots: MaintenanceHotspot[];
  predictiveAlerts: PredictiveAlert[];
  recommendations: AIRecommendation[];
  lastUpdated: Date;
  trend?: 'improving' | 'declining' | 'stable';
}

export interface HealthCategory {
  name: string;
  score: number;
  trend: 'improving' | 'declining' | 'stable';
  factors: string[];
  status: 'good' | 'warning' | 'critical';
}

export interface MaintenanceHotspot {
  id: string;
  location: string;
  severity: 'low' | 'medium' | 'high';
  frequency: number;
  lastIncident: Date;
  coordinates: [number, number];
  issueType: string;
  description: string;
  category?: string;
}

export interface PredictiveAlert {
  id: string;
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  confidence: number;
  estimatedDate: Date;
  category: string;
  recommendedActions: string[];
  status?: 'active' | 'acknowledged' | 'in_progress' | 'completed' | 'dismissed';
  notes?: string;
  lastUpdated?: Date;
  userFeedback?: boolean;
}

export interface AIRecommendation {
  id: string;
  title: string;
  description: string;
  confidence: number;
  priority: 'low' | 'medium' | 'high';
  estimatedCost?: number;
  estimatedSavings?: number;
  timeline: string;
  category: string;
}

export interface BuildingSystem {
  id: string;
  name: string;
  status: 'operational' | 'warning' | 'critical' | 'offline';
  lastMaintenance: Date;
  nextMaintenance: Date;
  efficiency: number;
  alerts: SystemAlert[];
}

export interface SystemAlert {
  id: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
  timestamp: Date;
}
/**
 * Historical health metrics for a building, returned by the metrics endpoint.
 */
export interface HealthMetrics {
  metrics: {
    overallHealth: number;
    energyEfficiency: number;
    maintenanceCost: number;
    systems: Array<{
      system: string;
      score: number;
      trend: 'improving' | 'declining' | 'stable';
    }>;
  };
  trends: Array<{
    date: string;
    healthScore: number;
    energyUsage: number;
    maintenanceCost: number;
  }>;
  lastUpdated: Date;
}

/**
 * A scheduled (preventive/corrective/emergency) maintenance job for a building system.
 */
export interface MaintenanceSchedule {
  id: string;
  systemId: string;
  type: 'preventive' | 'corrective' | 'emergency';
  description: string;
  scheduledDate: string;
  estimatedDuration: number;
  priority: 'low' | 'medium' | 'high';
  assignedTo?: string;
  status?: 'scheduled' | 'in_progress' | 'completed' | 'cancelled';
}
