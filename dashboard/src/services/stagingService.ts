import api from './api';

/**
 * Dashboard client for the virtual-staging endpoints (roadmap T1.6).
 *
 * Like listingService and marketAnalysisService, both wrappers resolve with a
 * discriminated result instead of throwing for an HTTP response. That matters
 * here more than usual: a 422 (fair-housing / structural violation), a 409 (the
 * rental has no source photo) and a 503 (no image provider configured for this
 * deployment) are all designed answers the panel has to explain calmly — they
 * are not transport failures.
 *
 * Output images are NOT public URLs. /uploads/* is behind the same JWT guard as
 * /api, so the panel must fetch the bytes through this shared axios client and
 * turn them into an object URL; see fetchStagingImage().
 */

export type StagingRoomType =
  | 'LIVING_ROOM'
  | 'BEDROOM'
  | 'KITCHEN'
  | 'DINING_ROOM'
  | 'BATHROOM'
  | 'HOME_OFFICE'
  | 'OUTDOOR';

export type StagingStyle =
  | 'MODERN'
  | 'SCANDINAVIAN'
  | 'TRADITIONAL'
  | 'INDUSTRIAL'
  | 'MINIMAL';

/** One existing rental photo the operator can start from. */
export interface StagingSourceImage {
  id: number;
  url: string;
  isFeatured: boolean;
  createdAt: string;
}

/** 422 entry. The contract pins these three fields only. */
export interface StagingViolation {
  ruleId: string;
  severity: string;
  excerpt: string;
}

/** Mirrors the backend's VirtualStagingStatus enum. */
export type StagingStatus = 'PENDING' | 'COMPLETED' | 'BLOCKED' | 'FAILED';

/**
 * The staging row. "outputUrl" is null until a render completed, and several
 * descriptive fields can be missing on a row that never reached the provider.
 */
export interface StagedImage {
  /** The backend keys this table with a text id, not the numeric image id. */
  id: string;
  status: StagingStatus;
  roomType: StagingRoomType;
  style: StagingStyle;
  disclosureLabel: string;
  disclosureRequired: boolean;
  outputUrl: string | null;
  outputMimeType: string | null;
  provider: string;
  model: string;
  createdAt: string;
  completedAt: string | null;
}

/** Only the fields the endpoint accepts; everything else comes from the DB. */
export interface StagingRequestInput {
  sourceImageId?: number;
  roomType: StagingRoomType;
  style: StagingStyle;
  notes?: string;
}

/**
 * Every outcome the panel needs to distinguish:
 * - success      : 201, one staged image row
 * - blocked      : 422, fair-housing or structural-claim rejection; nothing
 *                  was generated and the violations explain why
 * - noSource     : 409, the rental has no usable source photo yet
 * - unconfigured : 503, no staging provider is configured for this deployment
 * - unavailable  : 502, the provider was configured but the render failed
 * - forbidden    : 401/403
 * - notFound     : 404 (unknown or orphan rental)
 * - invalid      : 400 (missing rental id)
 * - error        : anything else (including a non-HTTP failure)
 */
export type StagingRequestResult =
  | { outcome: 'success'; staging: StagedImage }
  | {
      outcome: 'blocked';
      code: 'FAIR_HOUSING_VIOLATION' | 'STRUCTURAL_CLAIM';
      message: string;
      violations: StagingViolation[];
    }
  | {
      outcome: 'noSource';
      code: 'NO_SOURCE_IMAGE' | 'SOURCE_IMAGE_NOT_FOUND';
      message: string;
    }
  | { outcome: 'unconfigured'; message: string }
  | { outcome: 'unavailable'; message: string }
  | { outcome: 'forbidden'; message: string }
  | { outcome: 'notFound'; message: string }
  | { outcome: 'invalid'; message: string }
  | { outcome: 'error'; status: number | null; message: string };

/**
 * The sources list only has read-side failures to report: there is no designed
 * "empty" status because an empty items array already means "no photos yet".
 */
export type StagingSourcesResult =
  | { outcome: 'success'; items: StagingSourceImage[] }
  | { outcome: 'forbidden'; message: string }
  | { outcome: 'notFound'; message: string }
  | { outcome: 'invalid'; message: string }
  | { outcome: 'error'; status: number | null; message: string };

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

interface ApiFailureDetail {
  code?: unknown;
  message?: unknown;
  violations?: unknown;
}

interface ApiFailureBody {
  success?: boolean;
  message?: string;
  error?: ApiFailureDetail;
}

const DEFAULT_BLOCKED_MESSAGE =
  'Nothing was generated: the request was rejected before any image was produced.';
const DEFAULT_NO_SOURCE_MESSAGE =
  'This rental has no source photo to stage. Upload a photo to the rental first.';
const DEFAULT_UNCONFIGURED_MESSAGE = 'Virtual staging is not configured for this deployment.';
const DEFAULT_UNAVAILABLE_MESSAGE =
  'The staging provider failed to produce an image. Try again in a moment.';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readNumber = (raw: unknown): number | null =>
  typeof raw === 'number' && Number.isFinite(raw) ? raw : null;

const readMessage = (payload: ApiFailureBody | undefined, fallback: string): string => {
  const nested = payload?.error?.message;
  if (typeof nested === 'string' && nested.trim() !== '') return nested;
  if (typeof payload?.message === 'string' && payload.message.trim() !== '') {
    return payload.message;
  }
  return fallback;
};

/** Normalize the contract's violation entries, ignoring malformed ones. */
const parseViolations = (raw: unknown): StagingViolation[] => {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    return [
      {
        ruleId: typeof entry.ruleId === 'string' ? entry.ruleId : 'UNKNOWN',
        severity: typeof entry.severity === 'string' ? entry.severity : 'UNKNOWN',
        excerpt: typeof entry.excerpt === 'string' ? entry.excerpt : '',
      },
    ];
  });
};

/**
 * Keep only source entries that can actually be rendered and picked: a finite
 * integer id and a non-empty url. Anything else is dropped rather than handed
 * to the picker as a broken thumbnail.
 */
export function parseSourceItems(raw: unknown): StagingSourceImage[] {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const id = readNumber(entry.id);
    const url = typeof entry.url === 'string' ? entry.url.trim() : '';
    if (id === null || !Number.isInteger(id) || url === '') return [];

    return [
      {
        id,
        url,
        isFeatured: entry.isFeatured === true,
        createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : '',
      },
    ];
  });
}

/**
 * Trim the request down to the contract: room/style always, the photo and notes
 * only when they carry a value. Notes are trimmed so a whitespace-only field is
 * not sent as a prompt fragment.
 */
function buildRequestBody(input: StagingRequestInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    roomType: input.roomType,
    style: input.style,
  };

  const sourceImageId = input.sourceImageId;
  if (typeof sourceImageId === 'number' && Number.isInteger(sourceImageId)) {
    body.sourceImageId = sourceImageId;
  }

  const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
  if (notes !== '') body.notes = notes;

  return body;
}

/**
 * GET /api/ai/listings/:rentalId/staging/sources
 *
 * Lists the rental's existing photos so the operator can pick one. Never
 * rejects for an HTTP response; callers switch on "outcome".
 */
export async function listSources(rentalId: string): Promise<StagingSourcesResult> {
  try {
    const response = await api.get<ApiEnvelope<{ items?: unknown }>>(
      '/ai/listings/' + encodeURIComponent(rentalId) + '/staging/sources'
    );

    const envelope = response?.data;
    if (!envelope || envelope.success !== true || !envelope.data) {
      return {
        outcome: 'error',
        status: null,
        message:
          envelope?.message || 'The photo list returned an unexpected response.',
      };
    }

    return { outcome: 'success', items: parseSourceItems(envelope.data.items) };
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

    switch (status) {
      case 400:
        return { outcome: 'invalid', message: readMessage(payload, 'rentalId is required') };
      case 401:
        return {
          outcome: 'forbidden',
          message: readMessage(
            payload,
            'Your session has expired. Sign in again to load the photo list.'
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
        const message = readMessage(
          payload,
          status
            ? 'Could not load photos for this rental (HTTP ' + status + ').'
            : 'Could not load photos for this rental.'
        );
        if (status === null) {
          console.error('[stagingService] listSources failed', error);
        }
        return { outcome: 'error', status, message };
      }
    }
  }
}

/**
 * POST /api/ai/listings/:rentalId/staging
 *
 * The only request that creates anything; the panel must call it on an explicit
 * button press, never on mount. HTTP responses are mapped to outcomes, so a
 * rejected room description cannot surface as an unhandled rejection.
 */
export async function requestStaging(
  rentalId: string,
  input: StagingRequestInput
): Promise<StagingRequestResult> {
  try {
    const response = await api.post<ApiEnvelope<{ staging?: StagedImage }>>(
      '/ai/listings/' + encodeURIComponent(rentalId) + '/staging',
      buildRequestBody(input)
    );

    const envelope = response?.data;
    if (!envelope || envelope.success !== true || !envelope.data?.staging) {
      return {
        outcome: 'error',
        status: null,
        message:
          envelope?.message || 'Virtual staging returned an unexpected response.',
      };
    }

    return { outcome: 'success', staging: envelope.data.staging };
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
      case 422:
        return {
          outcome: 'blocked',
          code: detail?.code === 'STRUCTURAL_CLAIM' ? 'STRUCTURAL_CLAIM' : 'FAIR_HOUSING_VIOLATION',
          message: readMessage(payload, DEFAULT_BLOCKED_MESSAGE),
          violations: parseViolations(detail?.violations),
        };
      case 409:
        return {
          outcome: 'noSource',
          code:
            detail?.code === 'SOURCE_IMAGE_NOT_FOUND'
              ? 'SOURCE_IMAGE_NOT_FOUND'
              : 'NO_SOURCE_IMAGE',
          message: readMessage(payload, DEFAULT_NO_SOURCE_MESSAGE),
        };
      case 503:
        return {
          outcome: 'unconfigured',
          message: readMessage(payload, DEFAULT_UNCONFIGURED_MESSAGE),
        };
      case 502:
        return {
          outcome: 'unavailable',
          message: readMessage(payload, DEFAULT_UNAVAILABLE_MESSAGE),
        };
      case 400:
        return { outcome: 'invalid', message: readMessage(payload, 'rentalId is required') };
      case 401:
        return {
          outcome: 'forbidden',
          message: readMessage(
            payload,
            'Your session has expired. Sign in again to stage this room.'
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
        const message = readMessage(
          payload,
          status
            ? 'Virtual staging failed (HTTP ' + status + ').'
            : 'Virtual staging is unavailable right now.'
        );
        if (status === null) {
          console.error('[stagingService] requestStaging failed', error);
        }
        return { outcome: 'error', status, message };
      }
    }
  }
}

/**
 * Resolve a stored /uploads/... path against the API origin. The axios instance
 * points at ".../api", but the static upload mount lives at the server root, so
 * concatenating naively would request /api/uploads/... and 404.
 */
export function resolveUploadUrl(url: string): string {
  if (/^(?:https?:)?\/\//i.test(url) || url.startsWith('data:') || url.startsWith('blob:')) {
    return url;
  }

  const base = typeof api.defaults?.baseURL === 'string' ? api.defaults.baseURL : '';
  const origin = base.replace(/\/api\/?$/, '');
  return origin + (url.startsWith('/') ? url : '/' + url);
}

/**
 * Fetch image bytes through the shared client so the JWT interceptor runs.
 * /uploads/* is not a public path; an <img src> would receive a 401 body.
 */
export async function fetchStagingImage(url: string): Promise<Blob> {
  const response = await api.get<Blob>(resolveUploadUrl(url), { responseType: 'blob' });
  return response.data;
}

export default { listSources, requestStaging, fetchStagingImage };
