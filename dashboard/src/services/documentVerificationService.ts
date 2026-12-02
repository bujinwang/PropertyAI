/**
 * Document Verification Service
 * Handles API calls and data management for document verification
 */

import { 
  VerificationState, 
  RequiredAction, 
  VerificationDocument, 
  VerificationStep,
  DocumentSubmissionResponse,
  DocumentAnalysisResult,
  DocumentType
} from '../types/document-verification';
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

interface VerificationHistory {
  history: Array<{
    id: string;
    action: string;
    timestamp: string;
    user: string;
    details: Record<string, any>;
  }>;
  total: number;
}

interface VerificationStats {
  totalDocuments: number;
  verifiedDocuments: number;
  pendingDocuments: number;
  rejectedDocuments: number;
  averageProcessingTime: number;
  completionPercentage: number;
}

interface DocumentTemplate {
  id: string;
  name: string;
  description: string;
  required: boolean;
  acceptedFormats: string[];
  maxSize: number;
}

interface VerificationEligibility {
  eligible: boolean;
  reasons: string[];
  nextSteps: string[];
}

/**
 * Get current verification state for a tenant
 */
export const getVerificationState = async (tenantId: string): Promise<VerificationState> => {
  try {
    const response = await apiService.get<VerificationState>(`/api/verification/${tenantId}/state`);
    return requireData(response);
  } catch (error) {
    console.error('Error fetching verification state:', error);
    throw new Error('Failed to fetch verification state');
  }
};

/**
 * Get verification steps for a tenant
 */
export const getVerificationSteps = async (tenantId: string): Promise<VerificationStep[]> => {
  try {
    const response = await apiService.get<VerificationStep[]>(`/api/verification/${tenantId}/steps`);
    return requireData(response);
  } catch (error) {
    console.error('Error fetching verification steps:', error);
    throw new Error('Failed to fetch verification steps');
  }
};

/**
 * Update required action status
 */
export const updateRequiredAction = async (
  tenantId: string,
  actionId: string,
  completed: boolean
): Promise<RequiredAction> => {
  try {
    const response = await apiService.put<RequiredAction>(`/api/verification/${tenantId}/actions/${actionId}`, {
      completed
    });
    return requireData(response);
  } catch (error) {
    console.error('Error updating required action:', error);
    throw new Error('Failed to update required action');
  }
};

/**
 * Submit additional document
 */
export const submitDocument = async (
  tenantId: string,
  file: File,
  type: string,
  metadata?: Record<string, any>
): Promise<DocumentSubmissionResponse> => {
  try {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('type', type);
    if (metadata) {
      formData.append('metadata', JSON.stringify(metadata));
    }

    const response = await apiService.post<DocumentSubmissionResponse>(`/api/verification/${tenantId}/documents`, formData);
    return requireData(response);
  } catch (error) {
    console.error('Error submitting document:', error);
    throw new Error('Failed to submit document');
  }
};

/**
 * Get document analysis results
 */
export const getDocumentAnalysis = async (
  tenantId: string,
  documentId: string
): Promise<DocumentAnalysisResult> => {
  try {
    const response = await apiService.get<DocumentAnalysisResult>(`/api/verification/${tenantId}/documents/${documentId}/analysis`);
    return requireData(response);
  } catch (error) {
    console.error('Error fetching document analysis:', error);
    throw new Error('Failed to fetch document analysis');
  }
};

/**
 * Delete a document
 */
export const deleteDocument = async (
  tenantId: string,
  documentId: string
): Promise<void> => {
  try {
    await apiService.delete(`/api/verification/${tenantId}/documents/${documentId}`);
  } catch (error) {
    console.error('Error deleting document:', error);
    throw new Error('Failed to delete document');
  }
};

/**
 * Re-analyze a document
 */
export const reanalyzeDocument = async (
  tenantId: string,
  documentId: string
): Promise<DocumentAnalysisResult> => {
  try {
    const response = await apiService.post<DocumentAnalysisResult>(`/api/verification/${tenantId}/documents/${documentId}/reanalyze`, {});
    return requireData(response);
  } catch (error) {
    console.error('Error re-analyzing document:', error);
    throw new Error('Failed to re-analyze document');
  }
};

/**
 * Get verification history
 */
export const getVerificationHistory = async (
  tenantId: string,
  limit?: number,
  offset?: number
): Promise<VerificationHistory> => {
  try {
    const params = new URLSearchParams();
    if (limit) params.append('limit', limit.toString());
    if (offset) params.append('offset', offset.toString());

    const response = await apiService.get<VerificationHistory>(`/api/verification/${tenantId}/history?${params.toString()}`);
    return requireData(response);
  } catch (error) {
    console.error('Error fetching verification history:', error);
    throw new Error('Failed to fetch verification history');
  }
};

/**
 * Request manual review
 */
export const requestManualReview = async (
  tenantId: string,
  reason: string,
  priority?: 'low' | 'medium' | 'high'
): Promise<void> => {
  try {
    await apiService.post(`/api/verification/${tenantId}/review-request`, {
      reason,
      priority: priority || 'medium'
    });
  } catch (error) {
    console.error('Error requesting manual review:', error);
    throw new Error('Failed to request manual review');
  }
};

/**
 * Get verification statistics
 */
export const getVerificationStats = async (
  tenantId: string
): Promise<VerificationStats> => {
  try {
    const response = await apiService.get<VerificationStats>(`/api/verification/${tenantId}/stats`);
    return requireData(response);
  } catch (error) {
    console.error('Error fetching verification stats:', error);
    throw new Error('Failed to fetch verification stats');
  }
};

/**
 * Download document
 */
export const downloadDocument = async (
  tenantId: string,
  documentId: string
): Promise<Blob> => {
  try {
    const response = await apiService.get<Blob>(`/api/verification/${tenantId}/documents/${documentId}/download`, {
      responseType: 'blob'
    });
    return requireData(response);
  } catch (error) {
    console.error('Error downloading document:', error);
    throw new Error('Failed to download document');
  }
};

/**
 * Get document templates
 */
export const getDocumentTemplates = async (): Promise<DocumentTemplate[]> => {
  try {
    const response = await apiService.get<DocumentTemplate[]>('/api/verification/templates');
    return requireData(response);
  } catch (error) {
    console.error('Error fetching document templates:', error);
    throw new Error('Failed to fetch document templates');
  }
};

/**
 * Check verification eligibility
 */
export const checkVerificationEligibility = async (
  tenantId: string
): Promise<VerificationEligibility> => {
  try {
    const response = await apiService.get<VerificationEligibility>(`/api/verification/${tenantId}/eligibility`);
    return requireData(response);
  } catch (error) {
    console.error('Error checking verification eligibility:', error);
    throw new Error('Failed to check verification eligibility');
  }
};

/**
 * Convenience facade consumed by the React Query hooks in `hooks/useDocumentVerification.ts`.
 * Thin adapters over the exported API functions so the hook layer only deals with caching.
 */
export const documentVerificationService = {
  getVerificationStatus: (userId: string): Promise<VerificationState> =>
    getVerificationState(userId),

  getDocuments: async (userId: string): Promise<VerificationDocument[]> =>
    (await getVerificationState(userId)).documents,

  uploadDocument: async (
    userId: string,
    file: File,
    documentType: DocumentType
  ): Promise<VerificationDocument> =>
    (await submitDocument(userId, file, documentType)).document,

  deleteDocument: (userId: string, documentId: string): Promise<void> =>
    deleteDocument(userId, documentId),

  submitForVerification: (userId: string): Promise<void> =>
    requestManualReview(userId, 'Submit documents for verification'),

  completeRequiredAction: (userId: string, actionId: string): Promise<RequiredAction> =>
    updateRequiredAction(userId, actionId, true),

  requestReview: (userId: string, message?: string): Promise<void> =>
    requestManualReview(userId, message || 'Manual review requested'),
};
