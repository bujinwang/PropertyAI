import { 
  BuildingHealth, 
  HealthCategory, 
  MaintenanceHotspot, 
  PredictiveAlert, 
  AIRecommendation,
  BuildingSystem,
  HealthMetrics,
  SystemAlert,
  MaintenanceSchedule
} from '../types/building-health';
import { apiService } from './api';

/**
 * `apiService` resolves with `{ data }` on success and `{ error }` on failure.
 * Narrow the envelope so callers can rely on the declared response types.
 */
const requireData = <T>(response: { data?: T; error?: any }): T => {
  if (response.error) {
    throw new Error(response.error.message || 'Request failed');
  }
  if (response.data === undefined) {
    throw new Error('Request failed');
  }
  return response.data;
};

interface BuildingPerformanceSummary {
  overallHealth: number;
  systemBreakdowns: Array<{
    system: string;
    breakdowns: number;
    downtime: number;
  }>;
  costAnalysis: {
    maintenanceCosts: number;
    energyCosts: number;
    savings: number;
  };
  efficiencyTrends: Record<string, {
    current: number;
    previous: number;
    change: number;
  }>;
}

interface EnergyConsumptionData {
  consumption: Array<{
    timestamp: string;
    value: number;
    system: string;
  }>;
  average: number;
  peak: number;
  efficiency: number;
}

interface ComplianceStatus {
  overall: number;
  categories: Array<{
    name: string;
    score: number;
    status: 'compliant' | 'warning' | 'non_compliant';
    lastInspection: string;
    nextInspection: string;
  }>;
  upcomingDeadlines: Array<{
    category: string;
    deadline: string;
    description: string;
  }>;
}

interface SensorReading {
  sensorId: string;
  type: string;
  value: number;
  unit: string;
  timestamp: string;
  location: string;
}

export class BuildingHealthService {
  /**
   * Get building health overview
   */
  static async getBuildingHealth(buildingId?: string): Promise<BuildingHealth> {
    try {
      const params = buildingId ? `?buildingId=${buildingId}` : '';
      const response = await apiService.get<BuildingHealth>(`/api/building-health${params}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching building health:', error);
      throw new Error('Failed to fetch building health data');
    }
  }

  /**
   * Get building systems with real-time status
   */
  static async getBuildingSystems(buildingId?: string): Promise<BuildingSystem[]> {
    try {
      const params = buildingId ? `?buildingId=${buildingId}` : '';
      const response = await apiService.get<BuildingSystem[]>(`/api/building-health/systems${params}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching building systems:', error);
      throw new Error('Failed to fetch building systems');
    }
  }

  /**
   * Get health metrics with historical trends
   */
  static async getHealthMetrics(
    timeRange: '7d' | '30d' | '90d' = '30d',
    buildingId?: string
  ): Promise<HealthMetrics> {
    try {
      const params = new URLSearchParams();
      params.append('range', timeRange);
      if (buildingId) params.append('buildingId', buildingId);

      const response = await apiService.get<HealthMetrics>(`/api/building-health/metrics?${params.toString()}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching health metrics:', error);
      throw new Error('Failed to fetch health metrics');
    }
  }

  /**
   * Get maintenance hotspots
   */
  static async getMaintenanceHotspots(buildingId?: string): Promise<MaintenanceHotspot[]> {
    try {
      const params = buildingId ? `?buildingId=${buildingId}` : '';
      const response = await apiService.get<MaintenanceHotspot[]>(`/api/building-health/hotspots${params}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching maintenance hotspots:', error);
      throw new Error('Failed to fetch maintenance hotspots');
    }
  }

  /**
   * Get predictive alerts
   */
  static async getPredictiveAlerts(
    severity?: 'low' | 'medium' | 'high',
    buildingId?: string
  ): Promise<PredictiveAlert[]> {
    try {
      const params = new URLSearchParams();
      if (severity) params.append('severity', severity);
      if (buildingId) params.append('buildingId', buildingId);

      const response = await apiService.get<PredictiveAlert[]>(`/api/building-health/alerts?${params.toString()}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching predictive alerts:', error);
      throw new Error('Failed to fetch predictive alerts');
    }
  }

  /**
   * Get AI recommendations
   */
  static async getAIRecommendations(
    category?: string,
    priority?: string,
    buildingId?: string
  ): Promise<AIRecommendation[]> {
    try {
      const params = new URLSearchParams();
      if (category) params.append('category', category);
      if (priority) params.append('priority', priority);
      if (buildingId) params.append('buildingId', buildingId);

      const response = await apiService.get<AIRecommendation[]>(`/api/building-health/recommendations?${params.toString()}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching AI recommendations:', error);
      throw new Error('Failed to fetch AI recommendations');
    }
  }

  /**
   * Update system status
   */
  static async updateSystemStatus(
    systemId: string,
    status: BuildingSystem['status'],
    notes?: string
  ): Promise<void> {
    try {
      await apiService.put(`/api/building-health/systems/${systemId}/status`, {
        status,
        notes
      });
    } catch (error) {
      console.error('Error updating system status:', error);
      throw new Error('Failed to update system status');
    }
  }

  /**
   * Acknowledge alert
   */
  static async acknowledgeAlert(alertId: string, notes?: string): Promise<void> {
    try {
      await apiService.put(`/api/building-health/alerts/${alertId}/acknowledge`, {
        notes,
        acknowledgedAt: new Date().toISOString()
      });
    } catch (error) {
      console.error('Error acknowledging alert:', error);
      throw new Error('Failed to acknowledge alert');
    }
  }

  /**
   * Get system alerts
   */
  static async getSystemAlerts(
    systemId?: string,
    severity?: 'info' | 'warning' | 'error'
  ): Promise<SystemAlert[]> {
    try {
      const params = new URLSearchParams();
      if (systemId) params.append('systemId', systemId);
      if (severity) params.append('severity', severity);

      const response = await apiService.get<SystemAlert[]>(`/api/building-health/system-alerts?${params.toString()}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching system alerts:', error);
      throw new Error('Failed to fetch system alerts');
    }
  }

  /**
   * Get maintenance schedules
   */
  static async getMaintenanceSchedules(
    systemId?: string,
    upcomingOnly?: boolean
  ): Promise<MaintenanceSchedule[]> {
    try {
      const params = new URLSearchParams();
      if (systemId) params.append('systemId', systemId);
      if (upcomingOnly) params.append('upcomingOnly', 'true');

      const response = await apiService.get<MaintenanceSchedule[]>(`/api/building-health/maintenance-schedules?${params.toString()}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching maintenance schedules:', error);
      throw new Error('Failed to fetch maintenance schedules');
    }
  }

  /**
   * Schedule maintenance
   */
  static async scheduleMaintenance(
    systemId: string,
    schedule: {
      type: 'preventive' | 'corrective' | 'emergency';
      description: string;
      scheduledDate: string;
      estimatedDuration: number;
      priority: 'low' | 'medium' | 'high';
      assignedTo?: string;
    }
  ): Promise<MaintenanceSchedule> {
    try {
      const response = await apiService.post<MaintenanceSchedule>(`/api/building-health/maintenance-schedules`, {
        systemId,
        ...schedule
      });
      return requireData(response);
    } catch (error) {
      console.error('Error scheduling maintenance:', error);
      throw new Error('Failed to schedule maintenance');
    }
  }

  /**
   * Get building performance summary
   */
  static async getBuildingPerformanceSummary(
    buildingId?: string,
    dateRange?: { start: string; end: string }
  ): Promise<BuildingPerformanceSummary> {
    try {
      const params = new URLSearchParams();
      if (buildingId) params.append('buildingId', buildingId);
      if (dateRange) {
        params.append('startDate', dateRange.start);
        params.append('endDate', dateRange.end);
      }

      const response = await apiService.get<BuildingPerformanceSummary>(`/api/building-health/performance-summary?${params.toString()}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching building performance summary:', error);
      throw new Error('Failed to fetch building performance summary');
    }
  }

  /**
   * Get energy consumption data
   */
  static async getEnergyConsumption(
    buildingId?: string,
    timeRange: '7d' | '30d' | '90d' | '1y' = '30d'
  ): Promise<EnergyConsumptionData> {
    try {
      const params = new URLSearchParams();
      params.append('range', timeRange);
      if (buildingId) params.append('buildingId', buildingId);

      const response = await apiService.get<EnergyConsumptionData>(`/api/building-health/energy-consumption?${params.toString()}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching energy consumption:', error);
      throw new Error('Failed to fetch energy consumption data');
    }
  }

  /**
   * Get compliance status
   */
  static async getComplianceStatus(
    buildingId?: string
  ): Promise<ComplianceStatus> {
    try {
      const params = buildingId ? `?buildingId=${buildingId}` : '';
      const response = await apiService.get<ComplianceStatus>(`/api/building-health/compliance${params}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching compliance status:', error);
      throw new Error('Failed to fetch compliance status');
    }
  }

  /**
   * Get sensor data
   */
  static async getSensorData(
    sensorType?: string,
    buildingId?: string,
    limit: number = 100
  ): Promise<SensorReading[]> {
    try {
      const params = new URLSearchParams();
      params.append('limit', limit.toString());
      if (sensorType) params.append('type', sensorType);
      if (buildingId) params.append('buildingId', buildingId);

      const response = await apiService.get<SensorReading[]>(`/api/building-health/sensor-data?${params.toString()}`);
      return requireData(response);
    } catch (error) {
      console.error('Error fetching sensor data:', error);
      throw new Error('Failed to fetch sensor data');
    }
  }
}

/**
 * Statuses the maintenance workflow can move an alert through.
 */
export type MaintenanceAlertStatus = 'acknowledged' | 'in_progress' | 'completed' | 'dismissed';

const toHealthTimeRange = (timeRange?: string): '7d' | '30d' | '90d' =>
  timeRange === '7d' || timeRange === '90d' ? timeRange : '30d';

/**
 * Convenience facade consumed by the React Query hooks in `hooks/useBuildingHealth.ts`.
 * Thin adapters over `BuildingHealthService` so the hook layer only deals with caching.
 */
export const buildingHealthService = {
  getBuildingHealthOverview: (propertyId: string): Promise<BuildingHealth> =>
    BuildingHealthService.getBuildingHealth(propertyId),

  getHealthMetrics: (propertyId: string, timeRange?: string): Promise<HealthMetrics> =>
    BuildingHealthService.getHealthMetrics(toHealthTimeRange(timeRange), propertyId),

  getMaintenanceHotspots: (propertyId: string): Promise<MaintenanceHotspot[]> =>
    BuildingHealthService.getMaintenanceHotspots(propertyId),

  getPredictiveAlerts: (propertyId: string): Promise<PredictiveAlert[]> =>
    BuildingHealthService.getPredictiveAlerts(undefined, propertyId),

  getMaintenanceRecommendations: (propertyId: string): Promise<AIRecommendation[]> =>
    BuildingHealthService.getAIRecommendations(undefined, undefined, propertyId),

  updateMaintenanceStatus: async (
    propertyId: string,
    alertId: string,
    status: MaintenanceAlertStatus,
    notes?: string
  ): Promise<void> => {
    await apiService.put(`/api/building-health/alerts/${alertId}/status`, {
      propertyId,
      status,
      notes,
    });
  },

  scheduleMaintenance: async (
    propertyId: string,
    alertId: string,
    scheduledDate: Date,
    assignedTo?: string,
    priority?: 'low' | 'medium' | 'high' | 'critical'
  ): Promise<MaintenanceSchedule> => {
    const response = await apiService.post<MaintenanceSchedule>(
      '/api/building-health/maintenance-schedules',
      {
        propertyId,
        alertId,
        scheduledDate: scheduledDate.toISOString(),
        assignedTo,
        priority,
      }
    );
    return requireData(response);
  },

  submitMaintenanceFeedback: async (
    propertyId: string,
    alertId: string,
    feedback: {
      rating: 1 | 2 | 3 | 4 | 5;
      comment?: string;
      helpful: boolean;
    }
  ): Promise<void> => {
    await apiService.post(`/api/building-health/alerts/${alertId}/feedback`, {
      propertyId,
      ...feedback,
    });
  },

  createMaintenanceRequest: async (
    propertyId: string,
    request: {
      title: string;
      description: string;
      location: string;
      priority: 'low' | 'medium' | 'high' | 'critical';
      category: string;
      images?: File[];
    }
  ): Promise<void> => {
    await apiService.post('/api/building-health/maintenance-requests', {
      propertyId,
      ...request,
    });
  },
};
