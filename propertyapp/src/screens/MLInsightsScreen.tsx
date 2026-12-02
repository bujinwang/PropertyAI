import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  ActivityIndicator,
  TouchableOpacity,
} from 'react-native';
import {
  mlPredictionService,
  ChurnPredictionResponse,
  MaintenancePredictionResponse,
  OccupancyEstimateResponse,
  RentEstimateResponse,
} from '../services/mlPredictionService';
import { ChurnRiskCard } from '../components/ml/ChurnRiskCard';
import { MaintenancePredictionCard } from '../components/ml/MaintenancePredictionCard';
import { OccupancyEstimateCard } from '../components/ml/OccupancyEstimateCard';
import { RentEstimateCard } from '../components/ml/RentEstimateCard';
import { api } from '../services/api';
import { ENDPOINTS } from '../constants/api';

// Extends the canonical response instead of re-declaring it — the local copy had
// widened `prediction` to `string`, which made it incompatible with ChurnRiskCard.
interface ChurnPredictionWithName extends ChurnPredictionResponse {
  tenantName: string;
}

interface MaintenancePredictionWithName extends MaintenancePredictionResponse {
  propertyName: string;
}

// Both extend the service response instead of re-declaring it, so a change to
// the heuristic contract breaks here instead of silently drifting.
interface OccupancyEstimateWithName extends OccupancyEstimateResponse {
  propertyName: string;
}

interface RentEstimateWithName extends RentEstimateResponse {
  propertyName: string;
}

/** Minimal shape of a lease row returned by the backend leases endpoint. */
interface LeaseLike {
  id: string;
  status?: string;
  endDate: string;
  rentalId?: string;
  tenantId?: string;
  tenant?: { firstName?: string; lastName?: string };
}

/** Minimal shape of a rental row returned by the backend rentals endpoint. */
interface RentalLike {
  id: string;
  name?: string;
  title?: string;
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  yearBuilt?: number;
  type?: string;
  propertyType?: string;
  squareFeet?: number;
  size?: number;
  bedrooms?: number;
  bathrooms?: number;
  rent?: number;
}

/**
 * Property insights for property managers.
 *
 * The route/screen name is historical (`MLInsights`): only the churn and
 * maintenance tabs call the backend service. The occupancy and rent tabs are
 * rule-based estimates over leases and rentals, and are labelled as such.
 */
export const MLInsightsScreen: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'churn' | 'maintenance' | 'occupancy' | 'rent'>('churn');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [churnPredictions, setChurnPredictions] = useState<ChurnPredictionWithName[]>([]);
  const [maintenancePredictions, setMaintenancePredictions] = useState<MaintenancePredictionWithName[]>([]);
  const [occupancyEstimates, setOccupancyEstimates] = useState<OccupancyEstimateWithName[]>([]);
  const [rentEstimates, setRentEstimates] = useState<RentEstimateWithName[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadPredictions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const loadPredictions = async () => {
    try {
      setLoading(true);
      setError(null);

      if (activeTab === 'churn') {
        await loadChurnPredictions();
      } else if (activeTab === 'maintenance') {
        await loadMaintenancePredictions();
      } else if (activeTab === 'occupancy') {
        await loadOccupancyEstimates();
      } else {
        await loadRentEstimates();
      }
    } catch (err) {
      console.error('Error loading predictions:', err);
      setError('Failed to load insights. Please try again.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const loadChurnPredictions = async () => {
    try {
      // Fetch real lease data from backend
      const leasesResponse = await api.get<LeaseLike[] | { leases?: LeaseLike[] }>(
        ENDPOINTS.LEASES.LIST
      );
      const leases: LeaseLike[] = Array.isArray(leasesResponse)
        ? leasesResponse
        : leasesResponse.leases ?? [];
      
      // Filter active leases
      const activeLeases = leases.filter((lease) => 
        lease.status === 'ACTIVE' || lease.status === 'active'
      );
      
      if (activeLeases.length === 0) {
        // Fall back to mock data if no active leases
        setChurnPredictions([]); 
        return;
      }
      
      // Generate predictions for each active lease/tenant
      const predictions = await Promise.all(
        activeLeases.slice(0, 10).map(async (lease) => {
          try {
            // Calculate lease months remaining
            const endDate = new Date(lease.endDate);
            const now = new Date();
            const monthsRemaining = Math.max(0, Math.round((endDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24 * 30)));
            
            // Get tenant name
            const tenantName = lease.tenant?.firstName 
              ? `${lease.tenant.firstName} ${lease.tenant.lastName || ''}`.trim()
              : lease.tenantId || 'Tenant';
            
            // Predict churn risk
            const prediction = await mlPredictionService.predictChurnRisk({
              tenantId: lease.tenantId || lease.id,
              paymentHistory: {
                onTimePayments: 20, // Default values - would need actual payment data
                latePayments: 4,
                totalPayments: 24,
              },
              maintenanceRequests: 3, // Default - would need actual maintenance request count
              leaseMonthsRemaining: monthsRemaining,
              communicationFrequency: 5, // Default
            });
            
            return { ...prediction, tenantName };
          } catch (error) {
            console.error(`Error predicting churn for lease ${lease.id}:`, error);
            return null;
          }
        })
      );
      
      // Filter out null results
      setChurnPredictions(predictions.filter(p => p !== null) as ChurnPredictionWithName[]);
    } catch (error) {
      console.error('Error loading churn predictions:', error);
      // Fall back to empty state
      setChurnPredictions([]);
    }
  };

  const loadMaintenancePredictions = async () => {
    try {
      // Fetch real rental data from backend
      const rentalsResponse = await api.get<RentalLike[] | { rentals?: RentalLike[] }>(
        ENDPOINTS.RENTALS.LIST
      );
      const rentals: RentalLike[] = Array.isArray(rentalsResponse)
        ? rentalsResponse
        : rentalsResponse.rentals ?? [];
      
      if (rentals.length === 0) {
        setMaintenancePredictions([]);
        return;
      }
      
      // Generate predictions for each rental
      const predictions = await Promise.all(
        rentals.slice(0, 10).map(async (rental) => {
          try {
            // Calculate property age
            const yearBuilt = rental.yearBuilt || 2010;
            const propertyAge = new Date().getFullYear() - yearBuilt;
            
            // Get rental name
            const propertyName = rental.name || rental.address || `Rental ${rental.id.substring(0, 8)}`;
            
            // Predict maintenance costs
            const prediction = await mlPredictionService.predictMaintenanceCosts({
              rentalId: rental.id,
              propertyAge,
              propertyType: rental.type || 'apartment',
              squareFeet: rental.squareFeet || 1200,
              lastMaintenanceDate: new Date().toISOString().split('T')[0],
              maintenanceHistory: [], // Would need actual maintenance history
              systems: {
                hvac: { age: Math.min(propertyAge, 12), lastService: new Date().toISOString().split('T')[0] },
                plumbing: { age: propertyAge, lastService: new Date().toISOString().split('T')[0] },
                electrical: { age: Math.min(propertyAge, 15), lastService: new Date().toISOString().split('T')[0] },
                roof: { age: Math.min(propertyAge, 10), lastService: new Date().toISOString().split('T')[0] },
              },
            });
            
            return { ...prediction, propertyName };
          } catch (error) {
            console.error(`Error predicting maintenance for rental ${rental.id}:`, error);
            return null;
          }
        })
      );
      
      // Filter out null results
      setMaintenancePredictions(predictions.filter(p => p !== null) as MaintenancePredictionWithName[]);
    } catch (error) {
      console.error('Error loading maintenance predictions:', error);
      setMaintenancePredictions([]);
    }
  };

  /**
   * Portfolio occupancy, computed from the rentals and active leases the backend
   * already stores. The schema has no historical occupancy series, so the
   * estimate carries the current rate forward — and the card says exactly that.
   */
  const loadOccupancyEstimates = async () => {
    try {
      const [rentalsResponse, leasesResponse] = await Promise.all([
        api.get<RentalLike[] | { rentals?: RentalLike[] }>(ENDPOINTS.RENTALS.LIST),
        api.get<LeaseLike[] | { leases?: LeaseLike[] }>(ENDPOINTS.LEASES.LIST),
      ]);

      const rentals = Array.isArray(rentalsResponse)
        ? rentalsResponse
        : rentalsResponse.rentals ?? [];
      const leases = Array.isArray(leasesResponse) ? leasesResponse : leasesResponse.leases ?? [];

      if (rentals.length === 0) {
        setOccupancyEstimates([]);
        return;
      }

      const leasedRentalIds = new Set(
        leases
          .filter((lease) => (lease.status || '').toUpperCase() === 'ACTIVE' && lease.rentalId)
          .map((lease) => lease.rentalId as string)
      );
      const leasedCount = rentals.filter((rental) => leasedRentalIds.has(rental.id)).length;

      const estimate = await mlPredictionService.estimateOccupancy({
        propertyId: 'portfolio',
        currentOccupancyRate: leasedCount / rentals.length,
        historicalData: [],
      });

      setOccupancyEstimates([
        {
          ...estimate,
          propertyName: `Portfolio — ${leasedCount} of ${rentals.length} listings leased`,
        },
      ]);
    } catch (error) {
      console.error('Error loading occupancy estimate:', error);
      setOccupancyEstimates([]);
    }
  };

  /**
   * Per-listing rent check. Rentals carry no market rent data, so the heuristic
   * reports the market comparison as unavailable rather than inventing a rate.
   */
  const loadRentEstimates = async () => {
    try {
      const rentalsResponse = await api.get<RentalLike[] | { rentals?: RentalLike[] }>(
        ENDPOINTS.RENTALS.LIST
      );
      const rentals = Array.isArray(rentalsResponse)
        ? rentalsResponse
        : rentalsResponse.rentals ?? [];

      if (rentals.length === 0) {
        setRentEstimates([]);
        return;
      }

      const estimates = await Promise.all(
        rentals.slice(0, 10).map(async (rental): Promise<RentEstimateWithName> => {
          const estimate = await mlPredictionService.estimateRent({
            rentalId: rental.id,
            currentRent: rental.rent ?? 0,
            propertyFeatures: {
              bedrooms: rental.bedrooms ?? 0,
              bathrooms: rental.bathrooms ?? 0,
              squareFeet: rental.squareFeet ?? rental.size ?? 0,
              amenities: [],
            },
            location: {
              city: rental.city ?? '',
              state: rental.state ?? '',
              zipCode: rental.zipCode ?? '',
            },
          });

          return {
            ...estimate,
            propertyName:
              rental.title ||
              rental.name ||
              rental.address ||
              `Rental ${rental.id.substring(0, 8)}`,
          };
        })
      );

      setRentEstimates(estimates);
    } catch (error) {
      console.error('Error loading rent estimates:', error);
      setRentEstimates([]);
    }
  };

  const onRefresh = () => {
    setRefreshing(true);
    loadPredictions();
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Property Insights</Text>
        <Text style={styles.subtitle}>
          Churn and maintenance predictions come from the backend service. Occupancy and rent
          are rule-based estimates computed on this device — no trained model is involved.
        </Text>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabBar}>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'churn' && styles.activeTab]}
          onPress={() => setActiveTab('churn')}
        >
          <Text style={[styles.tabText, activeTab === 'churn' && styles.activeTabText]}>
            Churn Risk
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'maintenance' && styles.activeTab]}
          onPress={() => setActiveTab('maintenance')}
        >
          <Text style={[styles.tabText, activeTab === 'maintenance' && styles.activeTabText]}>
            Maintenance
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'occupancy' && styles.activeTab]}
          onPress={() => setActiveTab('occupancy')}
        >
          <Text style={[styles.tabText, activeTab === 'occupancy' && styles.activeTabText]}>
            Occupancy
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'rent' && styles.activeTab]}
          onPress={() => setActiveTab('rent')}
        >
          <Text style={[styles.tabText, activeTab === 'rent' && styles.activeTabText]}>
            Rent check
          </Text>
        </TouchableOpacity>
      </ScrollView>

      <ScrollView
        style={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {loading ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color="#1976D2" />
            <Text style={styles.loadingText}>Loading insights...</Text>
          </View>
        ) : error ? (
          <View style={styles.errorContainer}>
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity style={styles.retryButton} onPress={loadPredictions}>
              <Text style={styles.retryButtonText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            {activeTab === 'churn' && (
              <View>
                {churnPredictions.length === 0 ? (
                  <View style={styles.emptyState}>
                    <Text style={styles.emptyText}>No churn predictions available</Text>
                  </View>
                ) : (
                  churnPredictions.map((prediction, index) => (
                    <ChurnRiskCard
                      key={index}
                      prediction={prediction}
                      tenantName={prediction.tenantName}
                    />
                  ))
                )}
              </View>
            )}

            {activeTab === 'maintenance' && (
              <View>
                {maintenancePredictions.length === 0 ? (
                  <View style={styles.emptyState}>
                    <Text style={styles.emptyText}>No maintenance predictions available</Text>
                  </View>
                ) : (
                  maintenancePredictions.map((prediction, index) => (
                    <MaintenancePredictionCard
                      key={index}
                      prediction={prediction}
                      propertyName={prediction.propertyName}
                    />
                  ))
                )}
              </View>
            )}

            {activeTab === 'occupancy' && (
              <View>
                {occupancyEstimates.length === 0 ? (
                  <View style={styles.emptyState}>
                    <Text style={styles.emptyText}>No occupancy estimate available</Text>
                  </View>
                ) : (
                  occupancyEstimates.map((estimate, index) => (
                    <OccupancyEstimateCard
                      key={index}
                      estimate={estimate}
                      propertyName={estimate.propertyName}
                    />
                  ))
                )}
              </View>
            )}

            {activeTab === 'rent' && (
              <View>
                {rentEstimates.length === 0 ? (
                  <View style={styles.emptyState}>
                    <Text style={styles.emptyText}>No rent estimates available</Text>
                  </View>
                ) : (
                  rentEstimates.map((estimate, index) => (
                    <RentEstimateCard
                      key={index}
                      estimate={estimate}
                      propertyName={estimate.propertyName}
                    />
                  ))
                )}
              </View>
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F5F5F5',
  },
  header: {
    backgroundColor: '#FFFFFF',
    padding: 20,
    paddingTop: 60,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: '#212121',
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 14,
    color: '#757575',
  },
  tabBar: {
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E0E0E0',
    flexGrow: 0,
  },
  tab: {
    paddingVertical: 16,
    paddingHorizontal: 20,
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
    minWidth: 100,
  },
  activeTab: {
    borderBottomColor: '#1976D2',
  },
  tabText: {
    fontSize: 14,
    fontWeight: '500',
    color: '#757575',
  },
  activeTabText: {
    color: '#1976D2',
    fontWeight: '600',
  },
  content: {
    flex: 1,
    padding: 16,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 60,
  },
  loadingText: {
    marginTop: 16,
    fontSize: 14,
    color: '#757575',
  },
  errorContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 60,
  },
  errorText: {
    fontSize: 14,
    color: '#F44336',
    textAlign: 'center',
    marginBottom: 16,
  },
  retryButton: {
    backgroundColor: '#1976D2',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 8,
  },
  retryButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  emptyState: {
    paddingVertical: 60,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 14,
    color: '#757575',
  },
});
