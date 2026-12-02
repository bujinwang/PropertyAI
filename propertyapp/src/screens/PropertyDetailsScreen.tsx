import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, Image, TouchableOpacity } from 'react-native';
import { RouteProp } from '@react-navigation/native';
import { StackNavigationProp } from '@react-navigation/stack';
import { RootStackParamList } from '../navigation/types';
import { rentalService } from '../services/rentalService';
import { Property } from '../types/property';

type PropertyDetailsScreenRouteProp = RouteProp<RootStackParamList, 'PropertyDetails'>;
type PropertyDetailsScreenNavigationProp = StackNavigationProp<RootStackParamList, 'PropertyDetails'>;

type Props = {
  route: PropertyDetailsScreenRouteProp;
  navigation: PropertyDetailsScreenNavigationProp;
};

const PropertyDetailsScreen: React.FC<Props> = ({ route, navigation }) => {
  const { propertyId } = route.params;
  const [property, setProperty] = useState<Property | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchPropertyDetails = async () => {
      try {
        const data = await rentalService.getRentalById(propertyId);
        setProperty(data);
      } catch (error) {
        console.error('Error fetching property details:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchPropertyDetails();
  }, [propertyId]);

  if (loading) {
    return (
      <View style={styles.centered}>
        <Text>Loading...</Text>
      </View>
    );
  }

  if (!property) {
    return (
      <View style={styles.centered}>
        <Text>Property not found.</Text>
      </View>
    );
  }

  // The application flow is keyed on a unit. A property-level listing has no
  // unit of its own, so the CTA is only offered when the listing carries the
  // legacy unit id of the unit it represents.
  const applyUnitId = property.legacyUnitId;
  const imageUrl = property.images?.[0]?.url;

  return (
    <ScrollView style={styles.container}>
      {imageUrl ? (
        <Image source={{ uri: imageUrl }} style={styles.headerImage} />
      ) : (
        <View style={[styles.headerImage, styles.headerImagePlaceholder]} />
      )}
      <View style={styles.detailsContainer}>
        <Text style={styles.address}>{property.address}</Text>
        <Text style={styles.rent}>{`$${property.rent} / month`}</Text>
        <Text style={styles.bedsBaths}>{`${property.bedrooms ?? '-'} beds / ${property.bathrooms ?? '-'} baths`}</Text>
        <Text style={styles.description}>{property.description}</Text>
        {applyUnitId ? (
          <TouchableOpacity
            style={styles.applyButton}
            onPress={() => navigation.navigate('Application', { unitId: applyUnitId })}
          >
            <Text style={styles.applyButtonText}>Apply Now</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#fff',
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerImagePlaceholder: {
    backgroundColor: '#E5E7EB',
  },
  headerImage: {
    width: '100%',
    height: 250,
  },
  detailsContainer: {
    padding: 20,
  },
  address: {
    fontSize: 24,
    fontWeight: 'bold',
    marginBottom: 10,
  },
  rent: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#007BFF',
    marginBottom: 10,
  },
  bedsBaths: {
    fontSize: 16,
    marginBottom: 20,
  },
  description: {
    fontSize: 16,
    lineHeight: 24,
    marginBottom: 20,
  },
  applyButton: {
    backgroundColor: '#007BFF',
    padding: 15,
    borderRadius: 5,
    alignItems: 'center',
  },
  applyButtonText: {
    color: '#fff',
    fontSize: 18,
    fontWeight: 'bold',
  },
});

export default PropertyDetailsScreen;
