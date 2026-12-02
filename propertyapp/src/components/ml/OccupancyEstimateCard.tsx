import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { OccupancyEstimateResponse } from '../../services/mlPredictionService';

interface OccupancyEstimateCardProps {
  estimate: OccupancyEstimateResponse;
  propertyName: string;
}

const formatPercentage = (value: number) => `${(value * 100).toFixed(1)}%`;

const describeDelta = (current: number, estimate: number) => {
  const points = (estimate - current) * 100;
  if (Math.abs(points) < 0.05) return 'no change';
  return `${points > 0 ? '+' : ''}${points.toFixed(1)} points`;
};

/**
 * Shows a rule-based occupancy projection.
 *
 * Intentionally has no confidence badge: the projection is arithmetic on the
 * caller's inputs, so it displays the arithmetic (`basis`) instead of inventing
 * a model confidence.
 */
export const OccupancyEstimateCard: React.FC<OccupancyEstimateCardProps> = ({
  estimate,
  propertyName,
}) => {
  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.propertyName}>{propertyName}</Text>
        <View style={styles.methodBadge}>
          <Text style={styles.methodText}>Rule-based estimate</Text>
        </View>
      </View>

      <View style={styles.statsSection}>
        <View style={styles.statItem}>
          <Text style={styles.statLabel}>Current</Text>
          <Text style={styles.statValue}>{formatPercentage(estimate.currentOccupancyRate)}</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statItem}>
          <Text style={styles.statLabel}>Next month</Text>
          <Text style={styles.statValue}>{formatPercentage(estimate.nextMonthEstimate)}</Text>
          <Text style={styles.statDelta}>
            {describeDelta(estimate.currentOccupancyRate, estimate.nextMonthEstimate)}
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statItem}>
          <Text style={styles.statLabel}>Next quarter</Text>
          <Text style={styles.statValue}>{formatPercentage(estimate.nextQuarterEstimate)}</Text>
          <Text style={styles.statDelta}>
            {describeDelta(estimate.currentOccupancyRate, estimate.nextQuarterEstimate)}
          </Text>
        </View>
      </View>

      <View style={styles.basisSection}>
        <Text style={styles.sectionTitle}>How this was calculated</Text>
        {estimate.basis.map((line, index) => (
          <View key={index} style={styles.bulletRow}>
            <Text style={styles.bullet}>•</Text>
            <Text style={styles.bulletText}>{line}</Text>
          </View>
        ))}
      </View>

      {estimate.recommendations.length > 0 && (
        <View style={styles.recommendationsSection}>
          <Text style={styles.sectionTitle}>Recommendations</Text>
          {estimate.recommendations.map((rec, index) => (
            <View key={index} style={styles.bulletRow}>
              <Text style={styles.bullet}>•</Text>
              <Text style={styles.bulletText}>{rec}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 16,
    marginVertical: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  propertyName: {
    fontSize: 18,
    fontWeight: '600',
    color: '#212121',
    flex: 1,
  },
  methodBadge: {
    backgroundColor: '#FFF3E0',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
  },
  methodText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#E65100',
  },
  statsSection: {
    flexDirection: 'row',
    marginBottom: 16,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#E0E0E0',
  },
  statItem: {
    flex: 1,
    alignItems: 'center',
  },
  statLabel: {
    fontSize: 12,
    color: '#757575',
    marginBottom: 8,
  },
  statValue: {
    fontSize: 24,
    fontWeight: '700',
    color: '#1976D2',
  },
  statDelta: {
    fontSize: 12,
    color: '#616161',
    marginTop: 4,
  },
  divider: {
    width: 1,
    backgroundColor: '#E0E0E0',
    marginHorizontal: 8,
  },
  basisSection: {
    marginBottom: 8,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#212121',
    marginBottom: 8,
  },
  bulletRow: {
    flexDirection: 'row',
    marginBottom: 6,
  },
  bullet: {
    fontSize: 14,
    color: '#1976D2',
    marginRight: 8,
  },
  bulletText: {
    flex: 1,
    fontSize: 13,
    color: '#424242',
    lineHeight: 18,
  },
  recommendationsSection: {
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#E0E0E0',
  },
});
