import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { RentEstimateResponse } from '../../services/mlPredictionService';

interface RentEstimateCardProps {
  estimate: RentEstimateResponse;
  propertyName: string;
}

const formatCurrency = (value: number) => `$${value.toLocaleString()}`;

const positionLabel: Record<'below' | 'at' | 'above', string> = {
  below: 'Below supplied market rent',
  at: 'In line with supplied market rent',
  above: 'Above supplied market rent',
};

const positionColor: Record<'below' | 'at' | 'above', string> = {
  below: '#2E7D32',
  at: '#1976D2',
  above: '#C62828',
};

/**
 * Shows a rule-based rent check.
 *
 * When no market rent was supplied the card says so and shows no suggestion —
 * it never presents an invented market rate as a recommendation.
 */
export const RentEstimateCard: React.FC<RentEstimateCardProps> = ({
  estimate,
  propertyName,
}) => {
  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.propertyName}>{propertyName}</Text>
        <View style={styles.methodBadge}>
          <Text style={styles.methodText}>Rule-based check</Text>
        </View>
      </View>

      <View style={styles.statsSection}>
        <View style={styles.statItem}>
          <Text style={styles.statLabel}>Current rent</Text>
          <Text style={styles.statValue}>{formatCurrency(estimate.currentRent)}</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statItem}>
          <Text style={styles.statLabel}>Per square foot</Text>
          <Text style={styles.statValue}>
            {estimate.rentPerSquareFoot === null
              ? '—'
              : `$${estimate.rentPerSquareFoot.toFixed(2)}`}
          </Text>
        </View>
      </View>

      {estimate.marketComparisonAvailable && estimate.suggestedRent !== null && estimate.position ? (
        <View style={styles.marketSection}>
          <Text style={styles.sectionTitle}>Market comparison</Text>
          <View style={styles.marketRow}>
            <Text style={styles.marketLabel}>Suggested rent</Text>
            <Text style={styles.marketValue}>{formatCurrency(estimate.suggestedRent)}</Text>
          </View>
          <View style={styles.marketRow}>
            <Text style={styles.marketLabel}>Adjustment</Text>
            <Text style={styles.marketValue}>
              {estimate.adjustmentPercentage === null
                ? '—'
                : `${estimate.adjustmentPercentage > 0 ? '+' : ''}${estimate.adjustmentPercentage.toFixed(1)}%`}
            </Text>
          </View>
          <Text style={[styles.positionText, { color: positionColor[estimate.position] }]}>
            {positionLabel[estimate.position]}
          </Text>
        </View>
      ) : (
        <View style={styles.unavailableBox}>
          <Text style={styles.unavailableTitle}>Market comparison unavailable</Text>
          <Text style={styles.unavailableText}>
            {estimate.unavailableReason ??
              'No market rent data was supplied for this property.'}
          </Text>
        </View>
      )}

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
          <Text style={styles.sectionTitle}>Next steps</Text>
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
  divider: {
    width: 1,
    backgroundColor: '#E0E0E0',
    marginHorizontal: 8,
  },
  marketSection: {
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#212121',
    marginBottom: 8,
  },
  marketRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  marketLabel: {
    fontSize: 13,
    color: '#757575',
  },
  marketValue: {
    fontSize: 13,
    fontWeight: '600',
    color: '#212121',
  },
  positionText: {
    marginTop: 8,
    fontSize: 13,
    fontWeight: '600',
  },
  unavailableBox: {
    backgroundColor: '#F5F5F5',
    borderRadius: 8,
    padding: 12,
    marginBottom: 12,
  },
  unavailableTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: '#616161',
    marginBottom: 4,
  },
  unavailableText: {
    fontSize: 13,
    color: '#757575',
    lineHeight: 18,
  },
  basisSection: {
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
