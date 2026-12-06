import api from './api';
import type {
  AdverseActionNoticeWithRelations,
  AIDisclosure,
  AIDisclosureWithRelations,
  AIInteractionLogWithRelations,
  ApproveScreeningCriteriaPayload,
  AuditTrailRange,
  ComplianceScan,
  ComplianceScanWithRelations,
  CreatePreAdverseNoticePayload,
  CreateScreeningCriteriaPayload,
  CreateScreeningDecisionPayload,
  FairHousingAuditEntryWithRelations,
  FairHousingFlagStatus,
  FairHousingFlagWithRelations,
  ListDisclosuresParams,
  ListInteractionsParams,
  Page,
  Pagination,
  RunComplianceScanPayload,
  ScreeningCriteriaWithRelations,
  ScreeningDecisionRecordWithRelations,
} from '../types/compliance';

/**
 * Dashboard client for the Phase 1 compliance guardrail endpoints
 * (/api/compliance and /api/ai). Every method unwraps the backend's
 * `{ success, data }` envelope and returns the typed payload, so callers never
 * see the transport shape. Paginated list endpoints additionally return
 * `{ items, pagination }` because the UI needs the offsets.
 *
 * Errors are re-thrown unchanged (axios rejects on non-2xx, including the
 * backend's 400/404 `{ success: false, message }` bodies).
 */

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

interface PaginatedEnvelope<T> extends ApiEnvelope<T[]> {
  pagination?: Pagination;
}

const unwrap = <T>(response: { data: ApiEnvelope<T> }, fallbackMessage: string): T => {
  const body = response.data;
  if (!body || body.success !== true) {
    throw new Error(body?.message || fallbackMessage);
  }
  return body.data;
};

const unwrapPage = <T>(
  response: { data: PaginatedEnvelope<T> },
  fallbackMessage: string
): Page<T> => {
  const body = response.data;
  if (!body || body.success !== true) {
    throw new Error(body?.message || fallbackMessage);
  }
  return {
    items: body.data,
    // Both paginated endpoints always set this; the default keeps a malformed
    // response from turning into a crash.
    pagination: body.pagination ?? {
      total: body.data.length,
      limit: body.data.length,
      offset: 0,
    },
  };
};

const request = async <T>(context: string, fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    console.error(`[complianceService] ${context} failed`, error);
    throw error;
  }
};

// ---------------------------------------------------------------------------
// Screening criteria
// ---------------------------------------------------------------------------

/** GET /api/compliance/screening-criteria?rentalId= (newest version first). */
async function listCriteria(rentalId: string): Promise<ScreeningCriteriaWithRelations[]> {
  return request('listCriteria', async () =>
    unwrap(
      await api.get<ApiEnvelope<ScreeningCriteriaWithRelations[]>>(
        '/compliance/screening-criteria',
        { params: { rentalId } }
      ),
      'Failed to list screening criteria'
    )
  );
}

/** GET /api/compliance/screening-criteria/active?rentalId= (null when none). */
async function getActiveCriteria(
  rentalId: string
): Promise<ScreeningCriteriaWithRelations | null> {
  return request('getActiveCriteria', async () =>
    unwrap(
      await api.get<ApiEnvelope<ScreeningCriteriaWithRelations | null>>(
        '/compliance/screening-criteria/active',
        { params: { rentalId } }
      ),
      'Failed to get active screening criteria'
    )
  );
}

/** POST /api/compliance/screening-criteria */
async function createCriteria(
  payload: CreateScreeningCriteriaPayload
): Promise<ScreeningCriteriaWithRelations> {
  return request('createCriteria', async () =>
    unwrap(
      await api.post<ApiEnvelope<ScreeningCriteriaWithRelations>>(
        '/compliance/screening-criteria',
        payload
      ),
      'Failed to create screening criteria'
    )
  );
}

/**
 * POST /api/compliance/screening-criteria/:id/approve
 *
 * The approver is the authenticated caller; the backend refuses a self-approval
 * with 403. A version cannot be activated until it has been approved.
 */
async function approveCriteria(
  id: string,
  rentalId: string
): Promise<ScreeningCriteriaWithRelations> {
  const payload: ApproveScreeningCriteriaPayload = { rentalId };
  return request('approveCriteria', async () =>
    unwrap(
      await api.post<ApiEnvelope<ScreeningCriteriaWithRelations>>(
        `/compliance/screening-criteria/${id}/approve`,
        payload
      ),
      'Failed to approve screening criteria'
    )
  );
}

/** POST /api/compliance/screening-criteria/:id/activate */
async function activateCriteria(
  id: string,
  rentalId: string
): Promise<ScreeningCriteriaWithRelations> {
  return request('activateCriteria', async () =>
    unwrap(
      await api.post<ApiEnvelope<ScreeningCriteriaWithRelations>>(
        `/compliance/screening-criteria/${id}/activate`,
        { rentalId }
      ),
      'Failed to activate screening criteria'
    )
  );
}

// ---------------------------------------------------------------------------
// Screening decisions
// ---------------------------------------------------------------------------

/** POST /api/compliance/screening-decisions (REJECTED requires a rationale). */
async function createDecision(
  payload: CreateScreeningDecisionPayload
): Promise<ScreeningDecisionRecordWithRelations> {
  return request('createDecision', async () =>
    unwrap(
      await api.post<ApiEnvelope<ScreeningDecisionRecordWithRelations>>(
        '/compliance/screening-decisions',
        payload
      ),
      'Failed to create screening decision'
    )
  );
}

/** GET /api/compliance/screening-decisions/:screeningReportId (404 if absent). */
async function getDecision(
  screeningReportId: string
): Promise<ScreeningDecisionRecordWithRelations> {
  return request('getDecision', async () =>
    unwrap(
      await api.get<ApiEnvelope<ScreeningDecisionRecordWithRelations>>(
        `/compliance/screening-decisions/${screeningReportId}`
      ),
      'Failed to get screening decision'
    )
  );
}

// ---------------------------------------------------------------------------
// Adverse action notices (FCRA §615(a))
// ---------------------------------------------------------------------------

/** POST /api/compliance/adverse-action/pre-adverse */
async function createPreAdverseNotice(
  payload: CreatePreAdverseNoticePayload
): Promise<AdverseActionNoticeWithRelations> {
  return request('createPreAdverseNotice', async () =>
    unwrap(
      await api.post<ApiEnvelope<AdverseActionNoticeWithRelations>>(
        '/compliance/adverse-action/pre-adverse',
        payload
      ),
      'Failed to create pre-adverse action notice'
    )
  );
}

/** POST /api/compliance/adverse-action/:id/advance (PRE_ADVERSE -> ADVERSE). */
async function advanceNotice(id: string): Promise<AdverseActionNoticeWithRelations> {
  return request('advanceNotice', async () =>
    unwrap(
      await api.post<ApiEnvelope<AdverseActionNoticeWithRelations>>(
        `/compliance/adverse-action/${id}/advance`
      ),
      'Failed to advance adverse action notice'
    )
  );
}

/** POST /api/compliance/adverse-action/:id/rescind (row is kept for audit). */
async function rescindNotice(id: string): Promise<AdverseActionNoticeWithRelations> {
  return request('rescindNotice', async () =>
    unwrap(
      await api.post<ApiEnvelope<AdverseActionNoticeWithRelations>>(
        `/compliance/adverse-action/${id}/rescind`
      ),
      'Failed to rescind adverse action notice'
    )
  );
}

/** GET /api/compliance/adverse-action/application/:applicationId */
async function listNoticesForApplication(
  applicationId: string
): Promise<AdverseActionNoticeWithRelations[]> {
  return request('listNoticesForApplication', async () =>
    unwrap(
      await api.get<ApiEnvelope<AdverseActionNoticeWithRelations[]>>(
        `/compliance/adverse-action/application/${applicationId}`
      ),
      'Failed to list adverse action notices'
    )
  );
}

// ---------------------------------------------------------------------------
// Fair-housing audit trail
// ---------------------------------------------------------------------------

/**
 * GET /api/compliance/fair-housing-audit/:rentalId?rentalId=&from=&to=
 *
 * The router keeps rentalId in the path, but fairHousingAudit.controller reads
 * it from req.query. Sending both keeps the request working either way.
 */
async function getRentalAuditTrail(
  rentalId: string,
  range?: AuditTrailRange
): Promise<FairHousingAuditEntryWithRelations[]> {
  return request('getRentalAuditTrail', async () =>
    unwrap(
      await api.get<ApiEnvelope<FairHousingAuditEntryWithRelations[]>>(
        `/compliance/fair-housing-audit/${rentalId}`,
        { params: { rentalId, ...(range ?? {}) } }
      ),
      'Failed to get rental fair-housing audit trail'
    )
  );
}

/** GET /api/compliance/fair-housing-audit/application/:applicationId */
async function getApplicationAuditTrail(
  applicationId: string
): Promise<FairHousingAuditEntryWithRelations[]> {
  return request('getApplicationAuditTrail', async () =>
    unwrap(
      await api.get<ApiEnvelope<FairHousingAuditEntryWithRelations[]>>(
        `/compliance/fair-housing-audit/application/${applicationId}`
      ),
      'Failed to get application fair-housing audit trail'
    )
  );
}

// ---------------------------------------------------------------------------
// AI disclosure
// ---------------------------------------------------------------------------

/** GET /api/ai/disclosures (paginated). */
async function listDisclosures(
  params: ListDisclosuresParams = {}
): Promise<Page<AIDisclosureWithRelations>> {
  return request('listDisclosures', async () =>
    unwrapPage(
      await api.get<PaginatedEnvelope<AIDisclosureWithRelations>>('/ai/disclosures', { params }),
      'Failed to list AI disclosures'
    )
  );
}

/** GET /api/ai/disclosures/:id (404 if absent). */
async function getDisclosure(id: string): Promise<AIDisclosureWithRelations> {
  return request('getDisclosure', async () =>
    unwrap(
      await api.get<ApiEnvelope<AIDisclosureWithRelations>>(`/ai/disclosures/${id}`),
      'Failed to get AI disclosure'
    )
  );
}

/** GET /api/ai/disclosures/banner (pending acknowledgments for current user). */
async function getDisclosureBanner(): Promise<AIDisclosure[]> {
  return request('getDisclosureBanner', async () =>
    unwrap(
      await api.get<ApiEnvelope<AIDisclosure[]>>('/ai/disclosures/banner'),
      'Failed to get AI disclosure banner'
    )
  );
}

/** POST /api/ai/disclosures/:id/acknowledge (current user from the JWT). */
async function acknowledgeDisclosure(id: string): Promise<AIDisclosure> {
  return request('acknowledgeDisclosure', async () =>
    unwrap(
      await api.post<ApiEnvelope<AIDisclosure>>(`/ai/disclosures/${id}/acknowledge`),
      'Failed to acknowledge AI disclosure'
    )
  );
}

/** GET /api/ai/disclosures/audit-trail (all disclosures with interaction logs). */
async function getDisclosureAuditTrail(): Promise<AIDisclosureWithRelations[]> {
  return request('getDisclosureAuditTrail', async () =>
    unwrap(
      await api.get<ApiEnvelope<AIDisclosureWithRelations[]>>('/ai/disclosures/audit-trail'),
      'Failed to get AI disclosure audit trail'
    )
  );
}

/** GET /api/ai/interactions (paginated). */
async function listInteractions(
  params: ListInteractionsParams = {}
): Promise<Page<AIInteractionLogWithRelations>> {
  return request('listInteractions', async () =>
    unwrapPage(
      await api.get<PaginatedEnvelope<AIInteractionLogWithRelations>>('/ai/interactions', {
        params,
      }),
      'Failed to list AI interactions'
    )
  );
}

// ---------------------------------------------------------------------------
// Compliance scans and fair-housing flags (routes being added concurrently)
// ---------------------------------------------------------------------------

/**
 * POST /api/compliance/scans (201). Only rentalId + optional scanType are read;
 * the backend derives the actor and creates flags for any HIGH/MEDIUM issue.
 */
async function runComplianceScan(payload: RunComplianceScanPayload): Promise<ComplianceScan> {
  return request('runComplianceScan', async () =>
    unwrap(
      await api.post<ApiEnvelope<ComplianceScan>>('/compliance/scans', payload),
      'Failed to run compliance scan'
    )
  );
}

/** GET /api/compliance/scans/:rentalId */
async function listComplianceScans(rentalId: string): Promise<ComplianceScanWithRelations[]> {
  return request('listComplianceScans', async () =>
    unwrap(
      await api.get<ApiEnvelope<ComplianceScanWithRelations[]>>(`/compliance/scans/${rentalId}`),
      'Failed to list compliance scans'
    )
  );
}

/** GET /api/compliance/flags/:rentalId?status= */
async function listFairHousingFlags(
  rentalId: string,
  status?: FairHousingFlagStatus
): Promise<FairHousingFlagWithRelations[]> {
  return request('listFairHousingFlags', async () =>
    unwrap(
      await api.get<ApiEnvelope<FairHousingFlagWithRelations[]>>(
        `/compliance/flags/${rentalId}`,
        { params: status ? { status } : undefined }
      ),
      'Failed to list fair-housing flags'
    )
  );
}

/** POST /api/compliance/flags/:id/resolve */
async function resolveFairHousingFlag(
  id: string,
  note?: string
): Promise<FairHousingFlagWithRelations> {
  return request('resolveFairHousingFlag', async () =>
    unwrap(
      await api.post<ApiEnvelope<FairHousingFlagWithRelations>>(
        `/compliance/flags/${id}/resolve`,
        note ? { note } : {}
      ),
      'Failed to resolve fair-housing flag'
    )
  );
}

export const complianceService = {
  // criteria
  listCriteria,
  getActiveCriteria,
  createCriteria,
  approveCriteria,
  activateCriteria,
  // decisions
  createDecision,
  getDecision,
  // adverse action
  createPreAdverseNotice,
  advanceNotice,
  rescindNotice,
  listNoticesForApplication,
  // fair-housing audit
  getRentalAuditTrail,
  getApplicationAuditTrail,
  // AI disclosure
  listDisclosures,
  getDisclosure,
  getDisclosureBanner,
  acknowledgeDisclosure,
  getDisclosureAuditTrail,
  listInteractions,
  // scans / flags
  runComplianceScan,
  listComplianceScans,
  listFairHousingFlags,
  resolveFairHousingFlag,
};

export default complianceService;
