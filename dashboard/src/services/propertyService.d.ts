/**
 * Type declaration for the property service consumed by
 * `marketplaceService.ts`.
 *
 * The implementation is a server-side module that is not part of the dashboard
 * bundle; the declaration keeps the consumer type-safe without pulling the
 * server data layer into the browser build.
 */

export interface MatchingCriteria {
  overallScore: number;
  locationScore: number;
  priceScore: number;
  amenityScore: number;
}

export interface PropertyServiceRecord {
  id: string;
  address: string;
  city: string;
  rent: number;
  amenities?: string[];
  matchingCriteria: MatchingCriteria;
}

export interface PropertyService {
  getProperty(id: string): Promise<PropertyServiceRecord | null>;
  getProperties(page: number, limit: number): Promise<PropertyServiceRecord[]>;
  updateProperty(
    id: string,
    updates: Partial<PropertyServiceRecord>
  ): Promise<PropertyServiceRecord>;
}

declare const propertyService: PropertyService;

export default propertyService;
