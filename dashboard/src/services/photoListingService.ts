import api from './api';

/**
 * Dashboard client for the photo-to-listing fact extraction endpoints (T2.11).
 *
 * Every wrapper resolves with a discriminated result instead of throwing for an
 * HTTP response. A 422 (fair-housing violation), a 503 (no vision provider for
 * this deployment) and a 409 (an analysis that moved on) are designed answers
 * the panel has to explain calmly, not transport failures.
 *
 * Nothing here writes to the rental record. analyzePhoto() only creates a
 * PhotoListingAnalysis row; a person has to pick facts and call applyFacts().
 */

export type PhotoObservationCategory =
  | 'FEATURE'
  | 'APPLIANCE'
  | 'CONDITION'
  | 'LIGHTING'
  | 'ROOM';

export interface PhotoObservation {
  label: string;
  category: PhotoObservationCategory;
  confidence: number;
}

/** Mirrors the backend's PhotoFactStatus enum. */
export type PhotoAnalysisStatus = 'PENDING' | 'COMPLETED' | 'BLOCKED' | 'FAILED';

/** Mirrors the backend's PhotoRoomType enum. */
export type PhotoRoomType =
  | 'LIVING_ROOM'
  | 'BEDROOM'
  | 'KITCHEN'
  | 'DINING_ROOM'
  | 'BATHROOM'
  | 'HOME_OFFICE'
  | 'OUTDOOR'
  | 'OTHER';

export interface PhotoWarning {
  code: string;
  excerpt: string;
  message: string;
}

/**
 * One entry of a 422. The contract marks only severity, excerpt and ruleId as
 * expected; code and rationale are kept whenever the backend sends them.
 */
export interface PhotoViolation {
  ruleId?: string;
  code?: string;
  severity: string;
  excerpt: string;
  rationale?: string;
}

/** The photo an analysis came from, as returned by the analyze endpoint. */
export interface PhotoAnalysisImage {
  id: number;
  url: string;
}

/** The analysis row. Applied arrays are empty until a person applies facts. */
export interface PhotoAnalysis {
  id: string;
  rentalId: string;
  imageId: number;
  imageUrl: string;
  provider: string;
  model: string;
  status: PhotoAnalysisStatus;
  roomType: PhotoRoomType | null;
  condition: string | null;
  lighting: string | null;
  observations: PhotoObservation[];
  proposedAmenities: string[];
  proposedAppliances: string[];
  warnings: PhotoWarning[];
  disclosureLabel: string;
  disclosureRequired: boolean;
  createdAt: string;
  completedAt: string | null;
  appliedAt: string | null;
  appliedAmenities: string[];
  appliedAppliances: string[];
}

export type PhotoAnalysisResult =
  | { outcome: 'success'; analysis: PhotoAnalysis; image: PhotoAnalysisImage }
  | { outcome: 'forbidden'; message: string }
  | { outcome: 'notFound'; message: string }
  | { outcome: 'unconfigured'; message: string }
  | { outcome: 'blocked'; message: string; violations: PhotoViolation[] }
  | { outcome: 'unavailable'; message: string }
  | { outcome: 'invalid'; message: string }
  | { outcome: 'error'; status: number | null; message: string };

export type PhotoAnalysisListResult =
  | { outcome: 'success'; items: PhotoAnalysis[] }
  | { outcome: 'forbidden'; message: string }
  | { outcome: 'notFound'; message: string }
  | { outcome: 'invalid'; message: string }
  | { outcome: 'error'; status: number | null; message: string };

export type ApplyFactsResult =
  | {
      outcome: 'success';
      analysis: PhotoAnalysis;
      rentalFacts: { amenities: string[]; appliances: string[] };
    }
  | { outcome: 'forbidden'; message: string }
  | { outcome: 'notFound'; message: string }
  | { outcome: 'conflict'; message: string }
  | { outcome: 'invalid'; message: string }
  | { outcome: 'error'; status: number | null; message: string };

/** Only the facts the operator checked; the panel never sends ids or URLs. */
export interface ApplyFactsInput {
  amenities?: string[];
  appliances?: string[];
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

interface FailureDetail {
  code?: unknown;
  message?: unknown;
  violations?: unknown;
}

interface FailureBody {
  success?: boolean;
  code?: unknown;
  message?: unknown;
  violations?: unknown;
  error?: unknown;
}

const DEFAULT_LIST_FAILURE = 'Could not load photo analyses for this rental.';
const DEFAULT_ANALYZE_FAILURE = 'Photo fact extraction failed.';
const DEFAULT_APPLY_FAILURE = 'The selected facts could not be applied.';
const DEFAULT_UNCONFIGURED = 'Photo fact extraction is not configured for this deployment.';
const DEFAULT_UNAVAILABLE = 'Photo fact extraction is unavailable right now.';
const DEFAULT_BLOCKED =
  'The photo could not be used for listing facts because the extracted text violated the fair-housing rules.';
const DEFAULT_CONFLICT = 'This analysis can no longer be applied. Refresh the list and try again.';

const ROOM_TYPES: readonly PhotoRoomType[] = [
  'LIVING_ROOM',
  'BEDROOM',
  'KITCHEN',
  'DINING_ROOM',
  'BATHROOM',
  'HOME_OFFICE',
  'OUTDOOR',
  'OTHER',
];

const OBSERVATION_CATEGORIES: readonly PhotoObservationCategory[] = [
  'FEATURE',
  'APPLIANCE',
  'CONDITION',
  'LIGHTING',
  'ROOM',
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readString = (raw: unknown): string => (typeof raw === 'string' ? raw : '');

const readNullableString = (raw: unknown): string | null =>
  typeof raw === 'string' ? raw : null;

const readStringArray = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => (typeof entry === 'string' ? [entry] : []));
};

const readStatus = (raw: unknown): PhotoAnalysisStatus => {
  switch (raw) {
    case 'COMPLETED':
      return 'COMPLETED';
    case 'BLOCKED':
      return 'BLOCKED';
    case 'FAILED':
      return 'FAILED';
    default:
      return 'PENDING';
  }
};

const readRoomType = (raw: unknown): PhotoRoomType | null =>
  typeof raw === 'string' && (ROOM_TYPES as readonly string[]).includes(raw)
    ? (raw as PhotoRoomType)
    : null;

const parseObservations = (raw: unknown): PhotoObservation[] => {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const label = readString(entry.label).trim();
    if (label === '') return [];
    const category = OBSERVATION_CATEGORIES.includes(
      entry.category as PhotoObservationCategory
    )
      ? (entry.category as PhotoObservationCategory)
      : 'FEATURE';
    const confidence =
      typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
        ? entry.confidence
        : 0;
    return [{ label, category, confidence }];
  });
};

const parseWarnings = (raw: unknown): PhotoWarning[] => {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const message = readString(entry.message).trim();
    if (message === '') return [];
    return [
      {
        code: readString(entry.code),
        excerpt: readString(entry.excerpt),
        message,
      },
    ];
  });
};

/**
 * Normalize one analysis row. Unknown/malformed rows are dropped (list) or
 * treated as an unexpected response (single-object calls) rather than handed
 * to the panel with missing arrays.
 */
export function parsePhotoAnalysis(raw: unknown): PhotoAnalysis | null {
  if (!isRecord(raw)) return null;
  const id = readString(raw.id);
  if (id === '') return null;

  return {
    id,
    rentalId: readString(raw.rentalId),
    imageId:
      typeof raw.imageId === 'number' && Number.isInteger(raw.imageId) ? raw.imageId : 0,
    imageUrl: readString(raw.imageUrl),
    provider: readString(raw.provider),
    model: readString(raw.model),
    status: readStatus(raw.status),
    roomType: readRoomType(raw.roomType),
    condition: readNullableString(raw.condition),
    lighting: readNullableString(raw.lighting),
    observations: parseObservations(raw.observations),
    proposedAmenities: readStringArray(raw.proposedAmenities),
    proposedAppliances: readStringArray(raw.proposedAppliances),
    warnings: parseWarnings(raw.warnings),
    disclosureLabel: readString(raw.disclosureLabel) || 'AI-extracted from photo',
    disclosureRequired: raw.disclosureRequired !== false,
    createdAt: readString(raw.createdAt),
    completedAt: readNullableString(raw.completedAt),
    appliedAt: readNullableString(raw.appliedAt),
    appliedAmenities: readStringArray(raw.appliedAmenities),
    appliedAppliances: readStringArray(raw.appliedAppliances),
  };
}

const parseAnalysisImage = (raw: unknown): PhotoAnalysisImage | null => {
  if (!isRecord(raw)) return null;
  const id =
    typeof raw.id === 'number' && Number.isInteger(raw.id) ? raw.id : null;
  const url = readString(raw.url).trim();
  if (id === null || url === '') return null;
  return { id, url };
};

const parseViolations = (raw: unknown): PhotoViolation[] => {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const violation: PhotoViolation = {
      severity: readString(entry.severity) || 'UNKNOWN',
      excerpt: readString(entry.excerpt),
    };
    if (typeof entry.ruleId === 'string') violation.ruleId = entry.ruleId;
    if (typeof entry.code === 'string') violation.code = entry.code;
    if (typeof entry.rationale === 'string') violation.rationale = entry.rationale;
    return [violation];
  });
};

const readDetail = (payload: FailureBody | undefined): FailureDetail | undefined => {
  if (!payload) return undefined;
  if (isRecord(payload.error)) return payload.error as FailureDetail;
  return payload as FailureDetail;
};

const readMessage = (payload: FailureBody | undefined, fallback: string): string => {
  const detail = readDetail(payload);
  const detailMessage = detail?.message;
  if (typeof detailMessage === 'string' && detailMessage.trim() !== '') {
    return detailMessage;
  }
  if (typeof payload?.message === 'string' && payload.message.trim() !== '') {
    return payload.message;
  }
  return fallback;
};

const readCode = (payload: FailureBody | undefined): string | undefined => {
  const code = readDetail(payload)?.code;
  return typeof code === 'string' ? code : undefined;
};

const readViolations = (payload: FailureBody | undefined): PhotoViolation[] => {
  const detail = readDetail(payload);
  return parseViolations(detail?.violations ?? payload?.violations);
};

interface ErrorShape {
  response?: { status?: unknown; data?: unknown };
  message?: unknown;
}

const asFailure = (
  error: unknown
): { status: number | null; payload: FailureBody | undefined } => {
  const candidate = error as ErrorShape | null;
  const status =
    typeof candidate?.response?.status === 'number' ? candidate.response.status : null;
  const payload = isRecord(candidate?.response?.data)
    ? (candidate.response.data as FailureBody)
    : undefined;
  return { status, payload };
};

const unexpected = (message: string, fallback: string): PhotoAnalysisListResult => ({
  outcome: 'error',
  status: null,
  message: message || fallback,
});

/**
 * GET /ai/listings/:rentalId/photos/analyses
 *
 * Newest first, no pagination. Never rejects for an HTTP response.
 */
export async function listAnalyses(
  rentalId: string
): Promise<PhotoAnalysisListResult> {
  try {
    const response = await api.get<ApiEnvelope<{ items?: unknown }>>(
      '/ai/listings/' + encodeURIComponent(rentalId) + '/photos/analyses'
    );

    const envelope = response?.data;
    if (!envelope || envelope.success !== true || !envelope.data) {
      return unexpected(envelope?.message || '', DEFAULT_LIST_FAILURE);
    }

    const items = Array.isArray(envelope.data.items)
      ? envelope.data.items.flatMap((entry) => {
          const parsed = parsePhotoAnalysis(entry);
          return parsed ? [parsed] : [];
        })
      : [];

    return { outcome: 'success', items };
  } catch (error) {
    const { status, payload } = asFailure(error);

    switch (status) {
      case 400:
        return { outcome: 'invalid', message: readMessage(payload, 'rentalId is required') };
      case 401:
        return {
          outcome: 'forbidden',
          message: readMessage(
            payload,
            'Your session has expired. Sign in again to load photo analyses.'
          ),
        };
      case 403:
        return {
          outcome: 'forbidden',
          message: readMessage(payload, 'You do not have access to this rental.'),
        };
      case 404:
        return { outcome: 'notFound', message: readMessage(payload, 'Rental not found.') };
      default: {
        if (status === null) console.error('[photoListingService] listAnalyses failed', error);
        return {
          outcome: 'error',
          status,
          message: readMessage(
            payload,
            status
              ? 'Could not load photo analyses (HTTP ' + status + ').'
              : DEFAULT_LIST_FAILURE
          ),
        };
      }
    }
  }
}

/**
 * POST /ai/listings/:rentalId/photos/:imageId/analyze
 *
 * Creates one analysis row. It never writes to the rental record, which is why
 * the panel only calls it from an explicit button press.
 */
export async function analyzePhoto(
  rentalId: string,
  imageId: number
): Promise<PhotoAnalysisResult> {
  try {
    const response = await api.post<
      ApiEnvelope<{ analysis?: unknown; image?: unknown }>
    >(
      '/ai/listings/' +
        encodeURIComponent(rentalId) +
        '/photos/' +
        encodeURIComponent(String(imageId)) +
        '/analyze'
    );

    const envelope = response?.data;
    const analysis = parsePhotoAnalysis(envelope?.data?.analysis);
    if (!envelope || envelope.success !== true || !analysis) {
      return {
        outcome: 'error',
        status: null,
        message: envelope?.message || 'Photo fact extraction returned an unexpected response.',
      };
    }

    const image =
      parseAnalysisImage(envelope.data?.image) ?? {
        id: analysis.imageId,
        url: analysis.imageUrl,
      };

    return { outcome: 'success', analysis, image };
  } catch (error) {
    const { status, payload } = asFailure(error);

    switch (status) {
      case 422:
        return {
          outcome: 'blocked',
          message: readMessage(payload, DEFAULT_BLOCKED),
          violations: readViolations(payload),
        };
      case 503: {
        const code = readCode(payload);
        if (code === undefined || code === 'PHOTO_ANALYSIS_NOT_CONFIGURED') {
          return { outcome: 'unconfigured', message: readMessage(payload, DEFAULT_UNCONFIGURED) };
        }
        return { outcome: 'unavailable', message: readMessage(payload, DEFAULT_UNAVAILABLE) };
      }
      case 502:
        return { outcome: 'unavailable', message: readMessage(payload, DEFAULT_UNAVAILABLE) };
      case 401:
        return {
          outcome: 'forbidden',
          message: readMessage(
            payload,
            'Your session has expired. Sign in again to analyze this photo.'
          ),
        };
      case 403:
        return {
          outcome: 'forbidden',
          message: readMessage(payload, 'You do not have access to this rental.'),
        };
      case 404:
        return {
          outcome: 'notFound',
          message: readMessage(payload, 'That photo was not found on this rental.'),
        };
      default: {
        if (status !== null && status >= 400 && status < 500) {
          return {
            outcome: 'invalid',
            message: readMessage(payload, 'That photo could not be analyzed.'),
          };
        }
        if (status === null) console.error('[photoListingService] analyzePhoto failed', error);
        return {
          outcome: 'error',
          status,
          message: readMessage(
            payload,
            status
              ? 'Photo fact extraction failed (HTTP ' + status + ').'
              : DEFAULT_ANALYZE_FAILURE
          ),
        };
      }
    }
  }
}

/** Keep only the checked, non-blank facts; empty arrays are omitted. */
function buildApplyBody(input: ApplyFactsInput): Record<string, unknown> {
  const body: Record<string, unknown> = {};

  const amenities = Array.isArray(input.amenities)
    ? input.amenities.flatMap((value) =>
        typeof value === 'string' && value.trim() !== '' ? [value.trim()] : []
      )
    : [];
  if (amenities.length > 0) body.amenities = amenities;

  const appliances = Array.isArray(input.appliances)
    ? input.appliances.flatMap((value) =>
        typeof value === 'string' && value.trim() !== '' ? [value.trim()] : []
      )
    : [];
  if (appliances.length > 0) body.appliances = appliances;

  return body;
}

/**
 * POST /ai/listings/:rentalId/photos/analyses/:analysisId/apply
 *
 * Writes only the checked amenities/appliances. The body is rebuilt from the
 * selected strings, so a rental id, image URL or confidence never leaks into
 * the rental record through this call.
 */
export async function applyFacts(
  rentalId: string,
  analysisId: string,
  facts: ApplyFactsInput
): Promise<ApplyFactsResult> {
  try {
    const response = await api.post<
      ApiEnvelope<{
        analysis?: unknown;
        rentalFacts?: { amenities?: unknown; appliances?: unknown };
      }>
    >(
      '/ai/listings/' +
        encodeURIComponent(rentalId) +
        '/photos/analyses/' +
        encodeURIComponent(analysisId) +
        '/apply',
      buildApplyBody(facts)
    );

    const envelope = response?.data;
    const analysis = parsePhotoAnalysis(envelope?.data?.analysis);
    if (!envelope || envelope.success !== true || !analysis) {
      return {
        outcome: 'error',
        status: null,
        message: envelope?.message || 'Applying facts returned an unexpected response.',
      };
    }

    return {
      outcome: 'success',
      analysis,
      rentalFacts: {
        amenities: readStringArray(envelope.data?.rentalFacts?.amenities),
        appliances: readStringArray(envelope.data?.rentalFacts?.appliances),
      },
    };
  } catch (error) {
    const { status, payload } = asFailure(error);

    switch (status) {
      case 409:
        return { outcome: 'conflict', message: readMessage(payload, DEFAULT_CONFLICT) };
      case 400:
        return {
          outcome: 'invalid',
          message: readMessage(payload, 'Those facts were rejected; select different facts.'),
        };
      case 401:
        return {
          outcome: 'forbidden',
          message: readMessage(
            payload,
            'Your session has expired. Sign in again to apply these facts.'
          ),
        };
      case 403:
        return {
          outcome: 'forbidden',
          message: readMessage(payload, 'You do not have access to this rental.'),
        };
      case 404:
        return {
          outcome: 'notFound',
          message: readMessage(payload, 'That analysis was not found.'),
        };
      default: {
        if (status === null) console.error('[photoListingService] applyFacts failed', error);
        return {
          outcome: 'error',
          status,
          message: readMessage(
            payload,
            status
              ? 'The selected facts could not be applied (HTTP ' + status + ').'
              : DEFAULT_APPLY_FAILURE
          ),
        };
      }
    }
  }
}

export default { listAnalyses, analyzePhoto, applyFacts };
