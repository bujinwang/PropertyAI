import { apiService } from './apiService';
import { VendorPerformanceRating } from '../types/vendor';

/**
 * `apiService` resolves with `{ data }` on success and `{ error }` on failure.
 * Unwrap that envelope so the hooks built on this client receive the payload
 * types they query for (instead of the transport envelope).
 */
const unwrap = <T>(response: { data?: T; error?: any }): T => {
  if (response.error) {
    throw new Error(response.error.message || 'Vendor performance request failed');
  }
  if (response.data === undefined) {
    throw new Error('Vendor performance request returned no data');
  }
  return response.data;
};

export const vendorPerformanceApi = {
  createRating: async (data: Omit<VendorPerformanceRating, 'id' | 'createdAt' | 'updatedAt'>) =>
    unwrap(await apiService.post<VendorPerformanceRating>('/vendor-performance', data)),

  getRating: async (id: string) =>
    unwrap(await apiService.get<VendorPerformanceRating>(`/vendor-performance/${id}`)),

  getRatingsForVendor: async (vendorId: string) =>
    unwrap(await apiService.get<VendorPerformanceRating[]>(`/vendor-performance/vendor/${vendorId}`)),

  getRatingsForWorkOrder: async (workOrderId: string) =>
    unwrap(await apiService.get<VendorPerformanceRating[]>(`/vendor-performance/work-order/${workOrderId}`)),

  getAverageScoreForVendor: async (vendorId: string) =>
    unwrap(
      await apiService.get<{ averageScore: number }>(
        `/vendor-performance/vendor/${vendorId}/average-score`
      )
    ),
};
