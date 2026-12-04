import api from './api';

/**
 * Dashboard client for POST /api/ai/listings/:rentalId/generate.
 *
 * Unlike the compliance client, this one resolves with a discriminated result
 * instead of throwing: a 422 is the endpoint's designed "we generated copy but
 * refused to return it" answer, not an exceptional transport failure, and the
 * UI has to render its violations. Every shape below mirrors the agreed API
 * contract; facts always come from the backend's Rental row, never from the
 * request body.
 */

export type ListingTone = 'PROFESSIONAL' | 'WARM' | 'CONCISE';
export type ListingLength = 'SHORT' | 'STANDARD';

/** Optional generation preferences. Facts are never accepted from the client. */
export interface GenerateListingBody {
  tone?: ListingTone;
  length?: ListingLength;
}

export interface GroundedListingFacts {
  bedrooms: number | null;
  bathrooms: number | null;
  size: number | null;
  rent: number | null;
  deposit: number | null;
  propertyType: string | null;
  city: string | null;
  state: string | null;
  zipCode: string | null;
  yearBuilt: number | null;
  unitNumber: string | null;
  floorNumber: number | null;
  availableDate: string | null;
  amenities: string[];
  appliances: string[];
  leaseTerms: string | null;
}

export interface ListingViolation {
  code: string;
  severity: string;
  excerpt: string;
  rationale: string;
}

export interface ListingGrounding {
  version: string;
  passed: boolean;
  attempts: number;
  violations: ListingViolation[];
  warnings: string[];
}

export interface ListingScan {
  status: 'PASSED' | 'FAILED';
  issues: ListingViolation[];
}

/** 200 body. "text" is only ever present on this success shape. */
export interface GroundedListing {
  text: string;
  facts: GroundedListingFacts;
  grounding: ListingGrounding;
  scan: ListingScan;
  disclosureId?: string;
}

export type ListingRejectionCode = 'UNGROUNDED_OUTPUT' | 'FAIR_HOUSING_VIOLATION';

/**
 * Every outcome the panel needs to distinguish:
 * - success    : 200, unwrapped { success, data }
 * - rejected   : 422, violations, and deliberately NO generated text
 * - forbidden  : 403 from requireRentalAccess
 * - notFound   : 404 (unknown or orphan rental)
 * - invalid    : 400 (missing rental id)
 * - unavailable: 502 provider failure
 * - error      : anything else (including a non-HTTP failure)
 */
export type ListingGenerationResult =
  | { outcome: 'success'; data: GroundedListing }
  | {
      outcome: 'rejected';
      code: ListingRejectionCode;
      message: string;
      violations: ListingViolation[];
      attempts: number;
    }
  | { outcome: 'forbidden'; message: string }
  | { outcome: 'notFound'; message: string }
  | { outcome: 'invalid'; message: string }
  | { outcome: 'unavailable'; message: string }
  | { outcome: 'error'; status: number | null; message: string };

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

interface ApiFailureBody {
  success?: boolean;
  message?: string;
  code?: string;
  violations?: unknown;
  attempts?: unknown;
  error?: {
    code?: string;
    message?: string;
    violations?: unknown;
    attempts?: unknown;
  };
}

const DEFAULT_REJECTION_MESSAGE =
  "The generated copy did not match the property's facts or failed the fair-housing check.";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Normalize the contract's violation entries, ignoring malformed ones. */
const parseViolations = (raw: unknown): ListingViolation[] => {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    return [
      {
        code: typeof entry.code === 'string' ? entry.code : 'UNKNOWN',
        severity: typeof entry.severity === 'string' ? entry.severity : 'UNKNOWN',
        excerpt: typeof entry.excerpt === 'string' ? entry.excerpt : '',
        rationale: typeof entry.rationale === 'string' ? entry.rationale : '',
      },
    ];
  });
};

const readAttempts = (raw: unknown): number => {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
  return 1;
};

const readMessage = (payload: ApiFailureBody | undefined, fallback: string): string => {
  const nested = payload?.error?.message;
  if (typeof nested === 'string' && nested.trim() !== '') return nested;
  if (typeof payload?.message === 'string' && payload.message.trim() !== '') {
    return payload.message;
  }
  return fallback;
};

/** Count the fact fields the copy could have been grounded in. */
export function countGroundedFacts(facts: GroundedListingFacts): number {
  const scalars: Array<string | number | null> = [
    facts.bedrooms,
    facts.bathrooms,
    facts.size,
    facts.rent,
    facts.deposit,
    facts.propertyType,
    facts.city,
    facts.state,
    facts.zipCode,
    facts.yearBuilt,
    facts.unitNumber,
    facts.floorNumber,
    facts.availableDate,
    facts.leaseTerms,
  ];

  const populated = scalars.filter(
    (value) => value !== null && value !== undefined && value !== ''
  ).length;

  const populatedArrays =
    (Array.isArray(facts.amenities) && facts.amenities.length > 0 ? 1 : 0) +
    (Array.isArray(facts.appliances) && facts.appliances.length > 0 ? 1 : 0);

  return populated + populatedArrays;
}

/**
 * POST /api/ai/listings/:rentalId/generate
 *
 * The service never rejects for an HTTP response: callers switch on "outcome".
 * Only the body's tone/length are sent; the backend reads the facts from the
 * rental row itself.
 */
export async function generateGroundedListing(
  rentalId: string,
  body: GenerateListingBody = {}
): Promise<ListingGenerationResult> {
  try {
    const response = await api.post<ApiEnvelope<GroundedListing>>(
      '/ai/listings/' + encodeURIComponent(rentalId) + '/generate',
      body
    );

    const envelope = response?.data;
    if (!envelope || envelope.success !== true || !envelope.data) {
      return {
        outcome: 'error',
        status: null,
        message:
          envelope?.message || 'Listing generation returned an unexpected response.',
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

    switch (status) {
      case 422: {
        const detail = payload?.error;
        return {
          outcome: 'rejected',
          code:
            detail?.code === 'FAIR_HOUSING_VIOLATION'
              ? 'FAIR_HOUSING_VIOLATION'
              : 'UNGROUNDED_OUTPUT',
          message: readMessage(payload, DEFAULT_REJECTION_MESSAGE),
          violations: parseViolations(detail?.violations ?? payload?.violations),
          attempts: readAttempts(detail?.attempts ?? payload?.attempts),
        };
      }
      case 400:
        return { outcome: 'invalid', message: readMessage(payload, 'rentalId is required') };
      case 403:
        return {
          outcome: 'forbidden',
          message: readMessage(payload, 'You do not have access to this rental.'),
        };
      case 404:
        return { outcome: 'notFound', message: readMessage(payload, 'Rental not found.') };
      case 502:
        return {
          outcome: 'unavailable',
          message: readMessage(payload, 'Listing generation is unavailable right now.'),
        };
      default: {
        const message = readMessage(
          payload,
          status
            ? 'Listing generation failed (HTTP ' + status + ').'
            : 'Listing generation is unavailable right now.'
        );
        if (status === null) {
          console.error('[listingService] generateGroundedListing failed', error);
        }
        return { outcome: 'error', status, message };
      }
    }
  }
}

export default { generateGroundedListing };
