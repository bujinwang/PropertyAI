/**
 * Wire types for the screening-workflow operator API.
 *
 * Sources of truth:
 * - backend/src/services/screeningCase.service.ts (queue, case file, report)
 * - backend/src/services/screeningEvaluation.service.ts (worksheet shape)
 * - backend/src/controllers/screeningCase.controller.ts
 * - backend/prisma/schema.prisma (ScreeningReport, ScreeningDecisionRecord,
 *   AdverseActionNotice, ApplicationStatus)
 *
 * These deliberately extend the Phase 1 compliance types rather than
 * redefining them: the case file embeds the same ScreeningCriteria, consent,
 * adverse-action notice, and user projections. DateTime columns arrive as
 * ISO-8601 strings.
 */

import type {
  AdverseActionNotice,
  AdverseActionStage,
  ComplianceUserSummary,
  JsonValue,
  ScreeningCriteria,
  ScreeningDecisionValue,
} from './compliance';

export type { ScreeningDecisionValue };

export type ApplicationStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';

export type ScreeningFactorStatus = 'PASS' | 'FAIL' | 'REVIEW' | 'UNKNOWN' | 'NOT_APPLICABLE';

export type ScreeningRecommendation =
  | 'MEETS_CRITERIA'
  | 'MANUAL_REVIEW'
  | 'INSUFFICIENT_DATA'
  | 'NO_WRITTEN_CRITERIA';

export interface ScreeningApplicant {
  id: string;
  name: string;
  email: string;
}

export interface ScreeningRentalHeader {
  id: string;
  title: string;
  address: string;
  city: string;
  state: string;
  rent: number;
}

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

/**
 * Adverse-action notice as projected in the case file. The Phase 1 type omits
 * reasonCodes; the screening workflow projects them, and older rows may not.
 */
export interface ScreeningCaseNotice extends AdverseActionNotice {
  reasonCodes?: string[];
}

/** Subset of an adverse-action notice shown in the queue row. */
export interface ScreeningNoticeSummary {
  id: string;
  stage: AdverseActionStage;
  occurredAt: string;
  disputeDeadlineAt: string | null;
  reasonCodes: string[];
}

/** Decision projection embedded in the queue row (never the full record). */
export interface ScreeningQueueDecision {
  id: string;
  decision: ScreeningDecisionValue;
  label: string;
  decidedAt: string;
  reasonCodes: string[];
  evaluationVersion: string | null;
  decidedById?: string | null;
  reviewedById?: string | null;
  reviewedAt?: string | null;
  reviewed?: boolean;
}

export interface ScreeningCaseSummary {
  id: string;
  status: ApplicationStatus;
  appliedDate: string;
  applicant: ScreeningApplicant;
  criteria: { id: string; version: number; isActive: boolean } | null;
  report: {
    id: string;
    provider: string;
    score: number | null;
    createdAt: string;
    criteriaVersion: number | null;
  } | null;
  decision: ScreeningQueueDecision | null;
  notices: ScreeningNoticeSummary[];
  canDecide: boolean;
  canReview: boolean;
}

// ---------------------------------------------------------------------------
// Case file
// ---------------------------------------------------------------------------

/** Consent projection attached to a screening report. */
export interface ScreeningConsent {
  id: string;
  type: string;
  agreedAt: string;
}

/**
 * Screening report as embedded in the case file. The JSON columns stay raw
 * because their shapes come from the CRA; the UI only counts records rather
 * than rendering provider payloads.
 */
export interface ScreeningReportFile {
  id: string;
  provider: string;
  permissiblePurpose: string;
  score: number | null;
  scoreFactors: JsonValue | null;
  creditSummary: JsonValue | null;
  criminalRecords: JsonValue | null;
  evictionRecords: JsonValue | null;
  rawReportUrl: string | null;
  createdAt: string;
  criteria: ScreeningCriteria | null;
  consent: ScreeningConsent | null;
}

export interface ScreeningAdverseReason {
  code: string;
  label: string;
  detail: string;
}

export interface ScreeningFactor {
  code: string;
  label: string;
  status: ScreeningFactorStatus;
  observed: string | number | boolean | null;
  threshold: string | number | null;
  detail: string;
  adverseReason?: ScreeningAdverseReason;
}

export interface ScreeningEvaluationCriteria {
  id: string;
  version: number;
  minCreditScore: number | null;
  maxRentToIncome: number | null;
  maxEvictions: number | null;
  criminalPolicy: string | null;
  incomeVerifiedBy: string | null;
}

/** Deterministic worksheet returned by the case file. */
export interface ScreeningEvaluation {
  version: string;
  evaluatedAt: string;
  criteria: ScreeningEvaluationCriteria;
  rent: number | null;
  monthlyIncome: number | null;
  criminalHistoryPresent: boolean;
  recommendation: ScreeningRecommendation;
  factors: ScreeningFactor[];
  adverseReasons: ScreeningAdverseReason[];
  missingFacts: string[];
  note: string;
}

/**
 * Full decision record. `getCase` returns every stored field plus `DecidedBy`;
 * the POST response returns the same record without a `label`.
 */
export interface ScreeningDecisionRecord {
  id: string;
  screeningReportId: string;
  decision: ScreeningDecisionValue;
  criteriaId: string | null;
  rationale: string | null;
  individualizedAssessment: string | null;
  aiAssisted: boolean | null;
  modelVersion: string | null;
  decidedById: string | null;
  decidedAt: string;
  reviewedById?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string | null;
  evaluationVersion: string | null;
  reasonCodes: string[];
  /** Snapshot of the worksheet the human saw. */
  evaluation?: JsonValue | null;
  createdAt?: string;
  DecidedBy: ComplianceUserSummary | null;
  ReviewedBy?: ComplianceUserSummary | null;
  Criteria?: { id: string; version: number } | null;
  AuditRecords?: Array<{ id: string; action: string; occurredAt: string }>;
}

export type ScreeningCaseDecision = ScreeningDecisionRecord & { label: string };

export interface ScreeningCaseFile {
  application: {
    id: string;
    status: ApplicationStatus;
    appliedDate: string;
    notes: string | null;
    applicant: ScreeningApplicant;
    rental: ScreeningRentalHeader;
  };
  /** Criteria version the application was filed under; may be inactive now. */
  pinnedCriteria: ScreeningCriteria | null;
  report: ScreeningReportFile | null;
  decision: ScreeningCaseDecision | null;
  notices: ScreeningCaseNotice[];
  evaluation: ScreeningEvaluation | null;
  evaluationIssue: string | null;
  evaluationVersion: string;
}

/** POST /api/screening/:applicationId/decision response. */
export interface ScreeningDecisionResult {
  decision: ScreeningDecisionRecord;
  case: ScreeningCaseFile;
}

// ---------------------------------------------------------------------------
// Fair-housing report
// ---------------------------------------------------------------------------

export interface FairHousingReportRange {
  /** ISO-8601 timestamp. */
  from?: string;
  /** ISO-8601 timestamp. */
  to?: string;
}

export interface FairHousingReportPeriod {
  from: string | null;
  to: string | null;
}

export interface FairHousingMethodology {
  evaluationVersion: string;
  minimumCohort: number;
  protectedClassData: 'NOT_COLLECTED';
  note: string;
}

export interface FairHousingTotals {
  applications: number;
  screeningReports: number;
  decisions: number;
  approved: number;
  denied: number;
  denialRate: number | null;
  decisionsWithoutEvaluation: number;
  preAdverseNotices: number;
  adverseNotices: number;
  rescindedNotices: number;
  deniedWithoutPreAdverseNotice: number;
  deniedWithOpenDisputeWindow: number;
  deniedWithoutFinalNotice: number;
}

export interface FairHousingCriteriaRow {
  criteriaId: string | null;
  version: number | null;
  decisions: number;
  approved: number;
  denied: number;
  denialRate: number | null;
}

export interface FairHousingFactorRow {
  code: string;
  label: string;
  evaluated: number;
  passed: number;
  failed: number;
  review: number;
  unknown: number;
  deniedAfterFail: number;
  deniedAfterReview: number;
  failureRate: number | null;
  denialRateAfterFail: number | null;
  denialRateAfterReview: number | null;
}

export interface FairHousingReasonRow {
  code: string;
  label: string;
  decisions: number;
  denials: number;
  shareOfDenials: number | null;
}

export interface FairHousingReport {
  rentalId: string;
  generatedAt: string;
  period: FairHousingReportPeriod;
  methodology: FairHousingMethodology;
  totals: FairHousingTotals;
  byCriteria: FairHousingCriteriaRow[];
  byFactor: FairHousingFactorRow[];
  byReason: FairHousingReasonRow[];
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Decision request
// ---------------------------------------------------------------------------

/**
 * Body for POST /api/screening/:applicationId/decision. The backend derives
 * `decidedById` from the JWT, so it is intentionally absent here: a client
 * must never attribute a decision to another user.
 */
export interface ScreeningDecisionPayload {
  decision: ScreeningDecisionValue;
  rationale?: string;
  individualizedAssessment?: string;
  aiAssisted?: boolean;
  modelVersion?: string;
}

/** Body for POST /api/screening/:applicationId/decision/review. */
export interface ScreeningReviewPayload {
  reviewNote?: string;
}
