import { apiService } from './apiService';
import {
  EnhancedTenantRating,
  CreateEnhancedRatingRequest,
  UpdateEnhancedRatingRequest,
  TenantSearchResponse,
  RatingAnalyticsResponse
} from '../types/enhancedTenantRating';

/**
 * `apiService` resolves with `{ data }` on success and `{ error }` on failure.
 * Narrow the envelope so callers can rely on the declared response type.
 */
const requireData = <T>(response: { data?: T; error?: any }, failureMessage: string): T => {
  if (response.error) {
    throw new Error(response.error.message || failureMessage);
  }
  if (response.data === undefined) {
    throw new Error(failureMessage);
  }
  return response.data;
};

// Tenant search endpoint
export const searchTenants = async (query: string): Promise<TenantSearchResponse> => {
  const response = await apiService.get<TenantSearchResponse>('/tenants/search', { q: query });
  return requireData(response, 'Failed to search tenants');
};

// Enhanced tenant ratings endpoints
export const getEnhancedTenantRatings = async (tenantId: string): Promise<EnhancedTenantRating[]> => {
  const response = await apiService.get<EnhancedTenantRating[]>(`/tenant-ratings/${tenantId}`);
  return requireData(response, 'Failed to fetch tenant ratings');
};

export const createEnhancedTenantRating = async (
  ratingData: CreateEnhancedRatingRequest
): Promise<EnhancedTenantRating> => {
  const response = await apiService.post<EnhancedTenantRating>('/tenant-ratings', ratingData);
  return requireData(response, 'Failed to create tenant rating');
};

export const updateEnhancedTenantRating = async (
  id: string,
  ratingData: UpdateEnhancedRatingRequest
): Promise<EnhancedTenantRating> => {
  const response = await apiService.put<EnhancedTenantRating>(`/tenant-ratings/${id}`, ratingData);
  return requireData(response, 'Failed to update tenant rating');
};

export const deleteEnhancedTenantRating = async (id: string): Promise<void> => {
  await apiService.delete(`/tenant-ratings/${id}`);
};

// Rating analytics endpoint
export const getTenantRatingAnalytics = async (tenantId: string): Promise<RatingAnalyticsResponse> => {
  const response = await apiService.get<RatingAnalyticsResponse>(`/tenant-ratings/${tenantId}/analytics`);
  return requireData(response, 'Failed to fetch tenant rating analytics');
};

// Utility function to calculate overall rating from categories
export const calculateOverallRating = (categories: {
  cleanliness: number;
  communication: number;
  paymentHistory: number;
  propertyCare: number;
}): number => {
  const values = Object.values(categories);
  const sum = values.reduce((acc, val) => acc + val, 0);
  return Math.round((sum / values.length) * 10) / 10; // Round to 1 decimal place
};