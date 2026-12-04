import api from './api';

/**
 * Dashboard client for POST /api/ai/listings/:rentalId/market-analysis.
 *
 * Like listingService, this resolves with a discriminated result instead of
 * throwing: a 409 INSUFFICIENT_COMPARABLES is the endpoint's designed answer
 * when the operator's own records are too thin to estimate from, and the panel
 * has to explain that calmly rather than paint it red. The backend ignores the
 * request body; only the rental id in the path selects the subject.
 */

/** Subject rental facts, mirrored from the backend's Rental row. */
export interface MarketAnalysisSubject {
  rentalId: string;
  city: string | null;
  state: string | null;
  propertyType: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  size: number | null;
  /** Current rent on the subject rental. */
  rent: number | null;
  deposit: number | null;
}

/**
 * The comparable-set filters the server actually applied. "askingWindow" has
 * no pinned unit in the agreed contract, so the client passes it through and
 * does not interpret it.
 */
export interface MarketAnalysisFilters {
  city: string | null;
  state: string | null;
  propertyType: string | null;
  bedroomsMin: number | null;
  bedroomsMax: number | null;
  askingWindow: string | number | null;
  achievedWindowMonths: number | null;
}

/** Distribution over one comparable series (asking rents or signed leases). */
export interface RentStat {
  sampleSize: number;
  median: number;
  p25: number;
  p75: number;
  min: number;
  max: number;
}

export interface RentPerSqftStat {
  sampleSize: number;
  median: number;
}

/**
 * Post-generation verification. The violation entries are not rendered by the
 * panel and the contract does not pin their shape down, so they stay opaque.
 */
export interface MarketAnalysisGrounding {
  version: string;
  passed: boolean;
  attempts: number;
  violations: unknown[];
}

export interface MarketAnalysisSummary {
  text: string;
  source: 'MODEL' | 'DETERMINISTIC';
  grounding: MarketAnalysisGrounding;
}

/** 200 body. */
export interface MarketAnalysis {
  subject: MarketAnalysisSubject;
  filters: MarketAnalysisFilters;
  asking: RentStat | null;
  achieved: RentStat | null;
  rentPerSqft: RentPerSqftStat | null;
  summary: MarketAnalysisSummary;
  notes: string[];
}

/**
 * Every outcome the panel needs to distinguish:
 * - success     : 200, this operator's own comparable statistics
 * - insufficient: 409 INSUFFICIENT_COMPARABLES, a normal "sample too small"
 *                 answer, never a failure state
 * - forbidden   : 401/403 (session expired or no access to the rental)
 * - notFound    : 404 (unknown or orphan rental)
 * - invalid     : 400 (missing rental id)
 * - unavailable : 502/503 (model or upstream temporarily unavailable)
 * - error       : anything else (including a non-HTTP failure)
 */
export type MarketAnalysisResult =
  | { outcome: 'success'; data: MarketAnalysis }
  | {
      outcome: 'insufficient';
      code: string;
      message: string;
      minimum: number;
      sampleSize: number;
      filters: MarketAnalysisFilters | null;
    }
  | { outcome: 'forbidden'; message: string }
  | { outcome: 'notFound'; message: string }
  | { outcome: 'invalid'; message: string }
  | { outcome: 'unavailable'; message: string }
  | { outcome: 'error'; status: number | null; message: string };

export type HeadlineBasis = 'ASKING' | 'ACHIEVED';

export interface MarketHeadline {
  basis: HeadlineBasis;
  stat: RentStat;
  /** Human-readable name of the series the median came from. */
  label: string;
}

export type RentDeltaDirection = 'above' | 'below' | 'at';

export interface RentDelta {
  /** Subject rent minus the median (signed), in whole currency units. */
  absolute: number;
  /** Absolute gap as a percentage of the median. */
  percent: number;
  direction: RentDeltaDirection;
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

interface ApiFailureDetail {
  code?: unknown;
  message?: unknown;
  minimum?: unknown;
  sampleSize?: unknown;
  filters?: unknown;
}

interface ApiFailureBody {
  success?: boolean;
  message?: string;
  error?: ApiFailureDetail;
}

const DEFAULT_INSUFFICIENT_MESSAGE =
  'Not enough comparable rentals to estimate a market rent yet.';
const DEFAULT_INSUFFICIENT_CODE = 'INSUFFICIENT_COMPARABLES';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readNumber = (raw: unknown): number | null =>
  typeof raw === 'number' && Number.isFinite(raw) ? raw : null;

const readCount = (raw: unknown): number => {
  const value = readNumber(raw);
  return value !== null && value >= 0 ? value : 0;
};

const readMessage = (payload: ApiFailureBody | undefined, fallback: string): string => {
  const nested = payload?.error?.message;
  if (typeof nested === 'string' && nested.trim() !== '') return nested;
  if (typeof payload?.message === 'string' && payload.message.trim() !== '') {
    return payload.message;
  }
  return fallback;
};

/** Normalize the 409 filters, dropping anything the contract does not define. */
export const parseFilters = (raw: unknown): MarketAnalysisFilters | null => {
  if (!isRecord(raw)) return null;
  return {
    city: typeof raw.city === 'string' ? raw.city : null,
    state: typeof raw.state === 'string' ? raw.state : null,
    propertyType: typeof raw.propertyType === 'string' ? raw.propertyType : null,
    bedroomsMin: readNumber(raw.bedroomsMin),
    bedroomsMax: readNumber(raw.bedroomsMax),
    askingWindow:
      typeof raw.askingWindow === 'string' || typeof raw.askingWindow === 'number'
        ? raw.askingWindow
        : null,
    achievedWindowMonths: readNumber(raw.achievedWindowMonths),
  };
};

const humanize = (value: string): string =>
  value
    .toLowerCase()
    .split('_')
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(' ');

/**
 * One-line description of the comparable set, for context beside the numbers.
 * Returns null when the server did not report any filter values.
 */
export function describeMarket(
  filters: MarketAnalysisFilters | null | undefined
): string | null {
  if (!filters) return null;

  const parts: string[] = [];
  const city = filters.city?.trim();
  const state = filters.state?.trim();
  if (city && state) parts.push(city + ', ' + state);
  else if (city) parts.push(city);
  else if (state) parts.push(state);
  if (filters.propertyType) parts.push(humanize(filters.propertyType));

  const min = filters.bedroomsMin;
  const max = filters.bedroomsMax;
  if (min !== null && max !== null && min === max) {
    parts.push(min + ' bed');
  } else if (min !== null && max !== null) {
    parts.push(min + '\u2013' + max + ' bed');
  } else if (min !== null) {
    parts.push(min + '+ bed');
  } else if (max !== null) {
    parts.push('up to ' + max + ' bed');
  }

  return parts.length > 0 ? parts.join(' \u00b7 ') : null;
}

/**
 * The series whose median is the headline comparison. Asking rents are the
 * like-for-like match for a current rent; signed leases are the fallback when
 * no asking comps exist, and the caller must say so.
 */
export function pickHeadline(analysis: MarketAnalysis): MarketHeadline | null {
  if (analysis.asking) {
    return { basis: 'ASKING', stat: analysis.asking, label: 'median asking rent' };
  }
  if (analysis.achieved) {
    return {
      basis: 'ACHIEVED',
      stat: analysis.achieved,
      label: 'median signed-lease rent',
    };
  }
  return null;
}

/**
 * Signed gap between the subject's rent and a series median. Returns null when
 * either side is missing or the median is not positive (no meaningful percent).
 */
export function computeRentDelta(
  subjectRent: number | null | undefined,
  median: number | null | undefined
): RentDelta | null {
  if (typeof subjectRent !== 'number' || !Number.isFinite(subjectRent)) return null;
  if (typeof median !== 'number' || !Number.isFinite(median) || median <= 0) return null;

  const absolute = subjectRent - median;
  return {
    absolute,
    percent: (absolute / median) * 100,
    // Under fifty cents displays as the same rent once formatted to dollars.
    direction: Math.abs(absolute) < 0.5 ? 'at' : absolute > 0 ? 'above' : 'below',
  };
}

/**
 * POST /api/ai/listings/:rentalId/market-analysis
 *
 * Never rejects for an HTTP response; callers switch on "outcome". A 409 is
 * mapped to "insufficient", not "error", so the panel cannot turn a
 * deliberately small sample into a failure state.
 */
export async function analyzeMarket(rentalId: string): Promise<MarketAnalysisResult> {
  try {
    const response = await api.post<ApiEnvelope<MarketAnalysis>>(
      '/ai/listings/' + encodeURIComponent(rentalId) + '/market-analysis',
      {}
    );

    const envelope = response?.data;
    if (!envelope || envelope.success !== true || !envelope.data) {
      return {
        outcome: 'error',
        status: null,
        message:
          envelope?.message || 'Market analysis returned an unexpected response.',
      };
    }

    return { outcome: 'success', data: envelope.data };
  } catch (error) {
    const candidate = error as {
      response?: { status?: unknown; data?: unknown };
      message?: unknown;
    } | null;

    const status =
      typeof candidate?.response?.status === 'number' ? candidate.response.status : null;
    const payload = isRecord(candidate?.response?.data)
      ? (candidate.response.data as ApiFailureBody)
      : undefined;
    const detail = payload?.error;

    switch (status) {
      case 409:
        return {
          outcome: 'insufficient',
          code:
            typeof detail?.code === 'string' && detail.code.trim() !== ''
              ? detail.code
              : DEFAULT_INSUFFICIENT_CODE,
          message: readMessage(payload, DEFAULT_INSUFFICIENT_MESSAGE),
          minimum: readCount(detail?.minimum),
          sampleSize: readCount(detail?.sampleSize),
          filters: parseFilters(detail?.filters),
        };
      case 400:
        return { outcome: 'invalid', message: readMessage(payload, 'rentalId is required') };
      case 401:
        return {
          outcome: 'forbidden',
          message: readMessage(
            payload,
            'Your session has expired. Sign in again to run market analysis.'
          ),
        };
      case 403:
        return {
          outcome: 'forbidden',
          message: readMessage(payload, 'You do not have access to this rental.'),
        };
      case 404:
        return { outcome: 'notFound', message: readMessage(payload, 'Rental not found.') };
      case 502:
      case 503:
        return {
          outcome: 'unavailable',
          message: readMessage(
            payload,
            'Market analysis is unavailable right now. Try again in a moment.'
          ),
        };
      default: {
        const message = readMessage(
          payload,
          status
            ? 'Market analysis failed (HTTP ' + status + ').'
            : 'Market analysis is unavailable right now.'
        );
        if (status === null) {
          console.error('[marketAnalysisService] analyzeMarket failed', error);
        }
        return { outcome: 'error', status, message };
      }
    }
  }
}

export default { analyzeMarket };
