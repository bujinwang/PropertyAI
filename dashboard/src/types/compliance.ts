/**
 * Wire types for the Phase 1 compliance guardrail API.
 *
 * Sources of truth:
 * - backend/prisma/schema.prisma (models at lines 2608-2819, enums above them)
 * - backend/src/routes/compliance.routes.ts
 * - backend/src/routes/aiDisclosure.routes.ts
 *
 * Field names and nullability mirror the Prisma models. DateTime columns are
 * serialized as ISO-8601 strings in JSON, so they are typed as `string` here
 * rather than `Date`. `Json` columns are typed as `JsonValue | null`.
 */

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** Minimal user projection used by the compliance `include` clauses. */
export interface ComplianceUserSummary {
  id: string;
  email: string;
  /** Selected by some endpoints only (e.g. decision creation). */
  firstName?: string | null;
  lastName?: string | null;
}

// ---------------------------------------------------------------------------
// Screening criteria (versioned; exactly one isActive per rental)
// ---------------------------------------------------------------------------

export interface ScreeningCriteria {
  id: string;
  rentalId: string;
  version: number;
  isActive: boolean;
  minCreditScore: number | null;
  maxRentToIncome: number | null;
  maxEvictions: number | null;
  criminalPolicy: string | null;
  incomeVerifiedBy: string | null;
  petPolicy: string | null;
  occupancyStandard: string | null;
  writtenById: string;
  approvedById: string | null;
  /** Set by the approval endpoint; activation requires it. */
  approvedAt?: string | null;
  effectiveFrom: string | null;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * ScreeningCriteria plus the relations the backend projects. `_count` is only
 * present on the list endpoint; the other endpoints omit it.
 */
export interface ScreeningCriteriaWithRelations extends ScreeningCriteria {
  WrittenBy: ComplianceUserSummary;
  ApprovedBy: ComplianceUserSummary | null;
  _count?: { ScreeningReports: number };
}

/**
 * Criteria as embedded in a decision record. The create response projects only
 * id/version/minCreditScore/maxRentToIncome; getDecision returns the full row.
 */
export interface ScreeningCriteriaRef extends Partial<ScreeningCriteria> {
  id: string;
  version: number;
}

// ---------------------------------------------------------------------------
// Screening decisions
// ---------------------------------------------------------------------------

export type ScreeningDecisionValue = 'RECOMMENDED' | 'REJECTED';

export interface ScreeningDecisionRecord {
  id: string;
  screeningReportId: string;
  decision: ScreeningDecisionValue;
  criteriaId: string | null;
  rationale: string | null;
  aiAssisted: boolean | null;
  modelVersion: string | null;
  decidedById: string | null;
  decidedAt: string;
  /** Set when a second operator reviews a denial. */
  reviewedById?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string | null;
  createdAt?: string;
}

export interface ScreeningDecisionAuditRef {
  id: string;
  action: string;
  occurredAt: string;
}

export interface ScreeningDecisionRecordWithRelations extends ScreeningDecisionRecord {
  DecidedBy: ComplianceUserSummary | null;
  ReviewedBy?: ComplianceUserSummary | null;
  Criteria: ScreeningCriteriaRef | null;
  /** Selected fields on create; full rows on getDecision. */
  AuditRecords?: ScreeningDecisionAuditRef[];
}

// ---------------------------------------------------------------------------
// Adverse action notices (FCRA §615(a))
// ---------------------------------------------------------------------------

export type AdverseActionStage = 'PRE_ADVERSE' | 'ADVERSE' | 'RESCINDED';

export interface AdverseActionNotice {
  id: string;
  applicationId: string | null;
  rentalId: string | null;
  screeningReportId: string | null;
  stage: AdverseActionStage;
  disputeDeadlineAt: string | null;
  craName: string | null;
  craAddress: string | null;
  craPhone: string | null;
  freeCopyRightsUrl: string | null;
  disputeRightsUrl: string | null;
  reportCopyUrl: string | null;
  summaryOfRightsUrl: string | null;
  occurredAt: string;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * The create endpoint projects narrow relations; advanceToAdverseNotice returns
 * full rows. Fields beyond the common ones are therefore optional.
 */
export interface AdverseActionNoticeWithRelations extends AdverseActionNotice {
  Application?: { id: string; applicantId?: string | null; rentalId?: string | null } | null;
  Rental?: { id: string; title?: string | null } | null;
  ScreeningReport?: { id: string; provider?: string | null } | null;
}

// ---------------------------------------------------------------------------
// Fair-housing audit trail (append-only)
// ---------------------------------------------------------------------------

export interface FairHousingAuditEntry {
  id: string;
  applicationId: string | null;
  rentalId: string;
  actorId: string | null;
  action: string;
  criteriaId: string | null;
  decisionId: string | null;
  metadata: JsonValue | null;
  occurredAt: string;
}

export interface FairHousingAuditEntryWithRelations extends FairHousingAuditEntry {
  Actor: { id: string; email: string } | null;
  Criteria: { id: string; version: number } | null;
  /** `rationale` is projected by the rental trail only. */
  Decision: { id: string; decision: ScreeningDecisionValue; rationale?: string | null } | null;
  /** Absent from the application-scoped trail. */
  Application?: { id: string } | null;
}

// ---------------------------------------------------------------------------
// Compliance scans and fair-housing flags
// ---------------------------------------------------------------------------

export type ComplianceScanStatus = 'PENDING' | 'RUNNING' | 'PASSED' | 'FAILED';

export interface ComplianceScan {
  id: string;
  rentalId: string;
  scanType: string;
  status: ComplianceScanStatus;
  issues: JsonValue | null;
  scannedById: string | null;
  expiresAt: string | null;
  supersededById: string | null;
  /** Added by the 20261204161000 migration; present on every API response. */
  createdAt?: string;
  updatedAt?: string;
}

/** Scans as returned by GET /api/compliance/scans/:rentalId (ScannedBy included). */
export interface ComplianceScanWithRelations extends ComplianceScan {
  ScannedBy: ComplianceUserSummary | null;
}

export type FairHousingFlagStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';

export interface FairHousingFlag {
  id: string;
  rentalId: string;
  flagType: string;
  severity: string;
  description: string | null;
  evidenceJson: JsonValue | null;
  status: FairHousingFlagStatus;
  resolvedById: string | null;
  resolvedAt: string | null;
  createdAt?: string;
  updatedAt?: string;
}

/** Flags as returned by the list and resolve endpoints (ResolvedBy included). */
export interface FairHousingFlagWithRelations extends FairHousingFlag {
  ResolvedBy: ComplianceUserSummary | null;
}

// ---------------------------------------------------------------------------
// AI disclosure and interaction log
// ---------------------------------------------------------------------------

export type AIOutputType =
  | 'TEXT_GENERATION'
  | 'IMAGE_ANALYSIS'
  | 'SENTIMENT_ANALYSIS'
  | 'FEATURED_COMPARISON'
  | 'FORECAST'
  | 'OTHER';

export type AIProvider = 'OPENAI' | 'ANTHROPIC' | 'GOOGLE' | 'HUGGINGFACE' | 'OTHER';

export interface AIDisclosure {
  id: string;
  outputType: AIOutputType;
  provider: AIProvider;
  modelName: string;
  modelVersion: string | null;
  promptHash: string | null;
  inputSummary: string | null;
  outputId: string | null;
  outputEntityType: string;
  shownToUserId: string | null;
  disclosureShown: boolean;
  disclosureShownAt: string | null;
  acknowledgmentRequired: boolean;
  acknowledgedAt: string | null;
  acknowledgedById: string | null;
  createdAt: string;
}

export interface AIDisclosureWithRelations extends AIDisclosure {
  ShownToUser?: { id: string; email: string } | null;
  AcknowledgedBy?: { id: string; email: string } | null;
  /** Only projected by getDisclosure and getDisclosureAuditTrail. */
  InteractionLogs?: AIInteractionLog[];
}

export interface AIInteractionLog {
  id: string;
  disclosureId: string | null;
  userId: string | null;
  toolName: string;
  provider: string | null;
  modelName: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  wasFallback: boolean;
  disclosureShown: boolean;
  createdAt: string;
}

export interface AIInteractionLogWithRelations extends AIInteractionLog {
  Disclosure: { id: string; outputType: AIOutputType; modelName: string } | null;
  User: { id: string; email: string } | null;
}

// ---------------------------------------------------------------------------
// Pagination envelope
// ---------------------------------------------------------------------------

export interface Pagination {
  total: number;
  limit: number;
  offset: number;
}

/** Unwrapped form of `{ success, data, pagination }` list responses. */
export interface Page<T> {
  items: T[];
  pagination: Pagination;
}

// ---------------------------------------------------------------------------
// Request payloads
// ---------------------------------------------------------------------------

export interface CreateScreeningCriteriaPayload {
  rentalId: string;
  version: number;
  writtenById: string;
  minCreditScore?: number;
  maxRentToIncome?: number;
  maxEvictions?: number;
  criminalPolicy?: string;
  incomeVerifiedBy?: string;
  petPolicy?: string;
  occupancyStandard?: string;
  /** ISO-8601 date; read from the body by the controller. */
  effectiveFrom?: string;
  // A new version is always created inactive. Approval is a separate endpoint
  // and can never be attributed by the client.
}

export interface ApproveScreeningCriteriaPayload {
  rentalId: string;
}

export interface ActivateScreeningCriteriaPayload {
  rentalId: string;
}

export interface CreateScreeningDecisionPayload {
  screeningReportId: string;
  decision: ScreeningDecisionValue;
  decidedById: string;
  /** Required by the backend when decision === 'REJECTED'. */
  rationale?: string;
  aiAssisted?: boolean;
  modelVersion?: string;
}

export interface CreatePreAdverseNoticePayload {
  applicationId: string;
  rentalId: string;
  screeningReportId: string;
  craName: string;
  craAddress: string;
  craPhone: string;
  freeCopyRightsUrl: string;
  disputeRightsUrl: string;
  reportCopyUrl: string;
  summaryOfRightsUrl: string;
  /** Defaults to 5 days in adverseAction.service. */
  disputeWindowDays?: number;
}

export interface AuditTrailRange {
  /** ISO-8601 timestamp. */
  from?: string;
  /** ISO-8601 timestamp. */
  to?: string;
}

export interface ListDisclosuresParams {
  outputType?: AIOutputType;
  provider?: AIProvider;
  shownToUserId?: string;
  acknowledged?: boolean;
  limit?: number;
  offset?: number;
}

export interface ListInteractionsParams {
  userId?: string;
  toolName?: string;
  limit?: number;
  offset?: number;
}

export interface RunComplianceScanPayload {
  rentalId: string;
  /**
   * Defaults to 'LISTING_TEXT' in complianceScan.controller. The scanner and
   * the actor id are derived server-side (req.user), never sent by the client.
   */
  scanType?: string;
}
