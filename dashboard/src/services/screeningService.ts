import api from './api';
import type {
  FairHousingReport,
  FairHousingReportRange,
  ScreeningCaseFile,
  ScreeningCaseSummary,
  ScreeningDecisionPayload,
  ScreeningDecisionResult,
  ScreeningReviewPayload,
} from '../types/screening';

/**
 * Dashboard client for the screening-workflow operator endpoints:
 *
 *   GET  /api/screening?rentalId=
 *   GET  /api/screening/:applicationId
 *   POST /api/screening/:applicationId/decision
 *   POST /api/screening/:applicationId/decision/review
 *   GET  /api/compliance/fair-housing-report?rentalId=&from=&to=
 *
 * Unlike complianceService, these methods do NOT throw on an HTTP failure.
 * A 403 (not this rental's operator), 404 (missing case), or 409 (decision
 * guardrail) is an expected operator outcome, so each call resolves to a
 * discriminated result the panel can render without a try/catch. Transport
 * details stay in this module and never reach the component.
 */

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

export type ScreeningFailureKind =
  | 'validation'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'network'
  | 'unknown';

export interface ScreeningFailure {
  ok: false;
  kind: ScreeningFailureKind;
  status: number | null;
  message: string;
}

export type ScreeningResult<T> = { ok: true; data: T } | ScreeningFailure;

interface AxiosishError {
  response?: {
    status?: number;
    data?: { message?: unknown } | null;
  };
  message?: unknown;
}

const failureKindForStatus = (status: number | null): ScreeningFailureKind => {
  switch (status) {
    case 400:
      return 'validation';
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case null:
      return 'network';
    default:
      return 'unknown';
  }
};

/**
 * Status-specific copy used only when the backend sent no message. The
 * backend always sends `{ success: false, message }` for its own 4xx
 * responses, so this is the fallback for proxies and malformed bodies.
 */
const fallbackMessageForStatus = (status: number | null): string => {
  switch (status) {
    case 400:
      return 'The screening request was rejected as invalid.';
    case 401:
      return 'Your session expired. Sign in again to continue.';
    case 403:
      return 'You do not have permission to view or change this screening case.';
    case 404:
      return 'The screening record could not be found.';
    case 409:
      return 'That decision conflicts with the current screening record.';
    default:
      return '';
  }
};

const toFailure = (error: unknown, fallback: string): ScreeningFailure => {
  const candidate = error as AxiosishError | null;
  const status =
    typeof candidate?.response?.status === 'number' ? candidate.response.status : null;
  const backendMessage = candidate?.response?.data?.message;
  const message =
    typeof backendMessage === 'string' && backendMessage.trim() !== ''
      ? backendMessage.trim()
      : status !== null
        ? fallbackMessageForStatus(status) || fallback
        : fallback;

  return { ok: false, kind: failureKindForStatus(status), status, message };
};

const request = async <T>(
  context: string,
  fallback: string,
  call: () => Promise<{ data: ApiEnvelope<T> }>
): Promise<ScreeningResult<T>> => {
  try {
    const response = await call();
    const body = response.data;
    if (!body || body.success !== true) {
      const message =
        typeof body?.message === 'string' && body.message.trim() !== ''
          ? body.message.trim()
          : fallback;
      console.error('[screeningService] ' + context + ' returned an unsuccessful envelope');
      return { ok: false, kind: 'unknown', status: 200, message };
    }
    return { ok: true, data: body.data };
  } catch (error) {
    console.error('[screeningService] ' + context + ' failed', error);
    return toFailure(error, fallback);
  }
};

/** GET /api/screening?rentalId= — the application queue for one rental. */
async function listCases(rentalId: string): Promise<ScreeningResult<ScreeningCaseSummary[]>> {
  const result = await request<{ items: ScreeningCaseSummary[] }>(
    'listCases',
    'Failed to load the screening queue',
    () =>
      api.get<ApiEnvelope<{ items: ScreeningCaseSummary[] }>>('/screening', {
        params: { rentalId },
      })
  );

  if (!result.ok) return result;
  return {
    ok: true,
    data: Array.isArray(result.data?.items) ? result.data.items : [],
  };
}

/** GET /api/screening/:applicationId — one case file plus the live worksheet. */
async function getCase(applicationId: string): Promise<ScreeningResult<ScreeningCaseFile>> {
  return request('getCase', 'Failed to load the screening case', () =>
    api.get<ApiEnvelope<ScreeningCaseFile>>(
      '/screening/' + encodeURIComponent(applicationId)
    )
  );
}

/**
 * POST /api/screening/:applicationId/decision
 *
 * The report is resolved from the application on the server. `decidedById`
 * comes from the JWT and must never be sent by the client. A 409 guardrail
 * (duplicate decision, missing report, criteria mismatch, missing adverse
 * reason, missing individualized assessment) is returned as a conflict result
 * with the backend's own explanation.
 */
async function recordDecision(
  applicationId: string,
  payload: ScreeningDecisionPayload
): Promise<ScreeningResult<ScreeningDecisionResult>> {
  return request('recordDecision', 'Failed to record the screening decision', () =>
    api.post<ApiEnvelope<ScreeningDecisionResult>>(
      '/screening/' + encodeURIComponent(applicationId) + '/decision',
      payload
    )
  );
}

/**
 * POST /api/screening/:applicationId/decision/review
 *
 * A denial must be reviewed by a different operator before any adverse-action
 * notice can be issued. The reviewer comes from the JWT; the backend refuses a
 * self-review with 403 and a second review with 409.
 */
async function reviewDecision(
  applicationId: string,
  payload: ScreeningReviewPayload
): Promise<ScreeningResult<ScreeningDecisionResult>> {
  return request('reviewDecision', 'Failed to review the screening decision', () =>
    api.post<ApiEnvelope<ScreeningDecisionResult>>(
      '/screening/' + encodeURIComponent(applicationId) + '/decision/review',
      payload
    )
  );
}

/**
 * GET /api/compliance/fair-housing-report?rentalId=&from=&to=
 *
 * Only called from the explicit "Run report" action; never on mount.
 */
async function runFairHousingReport(
  rentalId: string,
  range?: FairHousingReportRange
): Promise<ScreeningResult<FairHousingReport>> {
  const params: Record<string, string> = { rentalId };
  if (range?.from) params.from = range.from;
  if (range?.to) params.to = range.to;

  return request('runFairHousingReport', 'Failed to build the fair-housing report', () =>
    api.get<ApiEnvelope<FairHousingReport>>('/compliance/fair-housing-report', { params })
  );
}

export const screeningService = {
  listCases,
  getCase,
  recordDecision,
  reviewDecision,
  runFairHousingReport,
};

export default screeningService;
