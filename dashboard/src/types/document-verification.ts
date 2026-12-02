/**
 * Document Verification Types and Interfaces
 */

export type VerificationStatus = 'uploading' | 'submitted' | 'in_review' | 'verified' | 'rejected';
export type ActionPriority = 'low' | 'medium' | 'high' | 'critical';
export type DocumentType = 'income_proof' | 'government_id' | 'reference_letter' | 'bank_statement' | 'employment_letter' | 'other';

/**
 * Required action for document verification
 */
export interface RequiredAction {
  id: string;
  description: string;
  priority: ActionPriority;
  dueDate?: Date;
  completed: boolean;
  completedAt?: Date;
  aiGenerated: boolean;
  confidence?: number;
  explanation?: string;
}

/**
 * Document verification item
 */
export interface VerificationDocument {
  id: string;
  type: DocumentType;
  name: string;
  status: VerificationStatus;
  uploadedAt: Date;
  reviewedAt?: Date;
  confidence?: number;
  aiAnalysis?: string;
  rejectionReason?: string;
  size?: number;
  mimeType?: string;
}

/**
 * Overall verification state
 */
export interface VerificationState {
  currentStep: number;
  totalSteps: number;
  status: VerificationStatus;
  estimatedCompletion: Date;
  confidence: number;
  requiredActions: RequiredAction[];
  documents: VerificationDocument[];
  lastUpdated: Date;
}

/**
 * Verification step information
 */
export interface VerificationStep {
  id: number;
  title: string;
  description: string;
  completed: boolean;
  active: boolean;
  confidence?: number;
}
/**
 * Result of submitting a document for verification.
 */
export interface DocumentSubmissionResponse {
  document: VerificationDocument;
  message?: string;
}

/**
 * AI analysis result for a submitted document.
 */
export interface DocumentAnalysisResult {
  documentId: string;
  status: VerificationStatus;
  confidence: number;
  issues?: string[];
  findings?: string[];
  analyzedAt: Date;
}
