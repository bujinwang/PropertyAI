import axios from 'axios';
import api from './api';

/**
 * Dashboard client for the lease e-signature endpoints.
 *
 * Like listingService and marketAnalysisService, every call resolves with a
 * discriminated result instead of throwing. A 403, 404, 400, or 409 is part of
 * the workflow (wrong operator, missing lease, invalid typed name, already
 * signed), so the panel switches on "kind" and shows a calm inline message.
 *
 * The invitation token is deliberately never written to localStorage,
 * sessionStorage, or the dashboard URL: it is the tenant's credential and the
 * backend only returns it once.
 */

export type EnvelopeStatus =
  | 'DRAFT'
  | 'SENT'
  | 'COMPLETED'
  | 'DECLINED'
  | 'VOIDED'
  | 'EXPIRED'
  | 'EXPIRED';

export type EnvelopePartyRole = 'TENANT' | 'LANDLORD';

export type EnvelopePartyStatus = 'INVITED' | 'VIEWED' | 'SIGNED' | 'DECLINED';

export interface EnvelopeParty {
  id: string;
  role: EnvelopePartyRole;
  status: EnvelopePartyStatus;
  signerId?: string | null;
  signerName: string;
  signerEmail?: string;
  viewedAt?: string;
  signedAt?: string;
  declinedAt?: string;
}

export interface Envelope {
  id: string;
  leaseId: string;
  status: EnvelopeStatus;
  content?: string;
  contentHash: string;
  contentVersion: string;
  sentAt: string;
  expiresAt: string;
  completedAt?: string;
  declinedAt?: string;
  voidedAt?: string;
  voidReason?: string;
  certificateHash?: string;
  createdAt: string;
  parties: EnvelopeParty[];
}

/** The one-time tenant signing link returned when an envelope is created. */
export interface SigningInvitation {
  token: string;
  url: string;
  expiresAt: string;
  signerName: string;
  signerEmail?: string;
}

export interface CertificateChecks {
  contentHashMatches: boolean;
  certificateHashMatches: boolean;
}

export type ListEnvelopesResult =
  | { kind: 'success'; items: Envelope[] }
  | { kind: 'forbidden'; message: string }
  | { kind: 'notFound'; message: string }
  | { kind: 'error'; message: string };

export type GetEnvelopeResult =
  | { kind: 'success'; envelope: Envelope }
  | { kind: 'forbidden'; message: string }
  | { kind: 'notFound'; message: string }
  | { kind: 'error'; message: string };

export type CreateEnvelopeResult =
  | { kind: 'success'; envelope: Envelope; invitation: SigningInvitation }
  | { kind: 'forbidden'; message: string }
  | { kind: 'notFound'; message: string }
  | { kind: 'conflict'; code: string; message: string }
  | { kind: 'error'; message: string };

export type SignEnvelopeResult =
  | { kind: 'success'; envelope: Envelope }
  | { kind: 'invalid'; code: string; message: string }
  | { kind: 'conflict'; code: string; message: string }
  | { kind: 'forbidden'; message: string }
  | { kind: 'notFound'; message: string }
  | { kind: 'error'; message: string };

export type VoidEnvelopeResult =
  | { kind: 'success'; envelope: Envelope }
  | { kind: 'invalid'; code: string; message: string }
  | { kind: 'conflict'; code: string; message: string }
  | { kind: 'forbidden'; message: string }
  | { kind: 'notFound'; message: string }
  | { kind: 'error'; message: string };

export type GetCertificateResult =
  | {
      kind: 'success';
      certificate: string;
      certificateHash: string;
      valid: boolean;
      checks: CertificateChecks;
    }
  | { kind: 'forbidden'; message: string }
  | { kind: 'notFound'; message: string }
  | { kind: 'error'; message: string };

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

interface ApiFailureDetail {
  code?: unknown;
  message?: unknown;
}

interface ApiFailureBody {
  success?: boolean;
  message?: unknown;
  code?: unknown;
  error?: ApiFailureDetail;
}

interface Failure {
  status: number | null;
  payload?: ApiFailureBody;
}

const UNAVAILABLE_MESSAGE =
  'E-signature is unavailable right now. Try again in a moment.';
const UNEXPECTED_MESSAGE = 'E-signature returned an unexpected response.';
const FORBIDDEN_MESSAGE =
  "You do not have access to this lease's signing envelopes.";
const SESSION_EXPIRED_MESSAGE =
  'Your session has expired. Sign in again to manage signing envelopes.';
const NOT_FOUND_MESSAGE = 'Signing envelope not found.';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readMessage = (
  payload: ApiFailureBody | undefined,
  fallback: string
): string => {
  const nested = payload?.error?.message;
  if (typeof nested === 'string' && nested.trim() !== '') return nested;
  if (typeof payload?.message === 'string' && payload.message.trim() !== '') {
    return payload.message;
  }
  return fallback;
};

const readCode = (payload: ApiFailureBody | undefined, fallback: string): string => {
  const nested = payload?.error?.code;
  if (typeof nested === 'string' && nested.trim() !== '') return nested;
  if (typeof payload?.code === 'string' && payload.code.trim() !== '') {
    return payload.code;
  }
  return fallback;
};

const readFailure = (error: unknown): Failure => {
  const candidate = error as {
    response?: { status?: unknown; data?: unknown };
  } | null;

  const status =
    typeof candidate?.response?.status === 'number'
      ? candidate.response.status
      : null;
  const data = candidate?.response?.data;

  return {
    status,
    payload: isRecord(data) ? (data as ApiFailureBody) : undefined,
  };
};

const readRetryMessage = (
  payload: ApiFailureBody | undefined,
  status: number | null,
  fallback: string
): string => {
  if (status === null || (status !== null && status >= 500)) {
    return UNAVAILABLE_MESSAGE;
  }
  return readMessage(payload, fallback);
};

const envelopesPath = (leaseId: string): string =>
  '/leases/' + encodeURIComponent(leaseId) + '/signing-envelopes';

const envelopePath = (leaseId: string, envelopeId: string): string =>
  envelopesPath(leaseId) + '/' + encodeURIComponent(envelopeId);

/** Read the { envelope } payload shared by create/get/sign/void. */
const readEnvelope = (data: unknown): Envelope | null => {
  if (!isRecord(data)) return null;
  const envelope = data.envelope;
  if (!isRecord(envelope) || typeof envelope.id !== 'string') return null;
  return envelope as unknown as Envelope;
};

const readInvitation = (data: unknown): SigningInvitation | null => {
  if (!isRecord(data)) return null;
  const invitation = data.invitation;
  if (!isRecord(invitation)) return null;
  if (typeof invitation.token !== 'string' || invitation.token.trim() === '') {
    return null;
  }
  if (typeof invitation.url !== 'string' || invitation.url.trim() === '') {
    return null;
  }
  if (typeof invitation.expiresAt !== 'string') return null;
  if (typeof invitation.signerName !== 'string') return null;

  return {
    token: invitation.token,
    url: invitation.url,
    expiresAt: invitation.expiresAt,
    signerName: invitation.signerName,
    signerEmail:
      typeof invitation.signerEmail === 'string'
        ? invitation.signerEmail
        : undefined,
  };
};

export async function listEnvelopes(
  leaseId: string
): Promise<ListEnvelopesResult> {
  try {
    const response = await api.get<ApiEnvelope<{ items: Envelope[] }>>(
      envelopesPath(leaseId)
    );
    const envelope = response?.data;
    if (
      !envelope ||
      envelope.success !== true ||
      !envelope.data ||
      !Array.isArray(envelope.data.items)
    ) {
      return { kind: 'error', message: UNEXPECTED_MESSAGE };
    }

    return { kind: 'success', items: envelope.data.items };
  } catch (error) {
    const { status, payload } = readFailure(error);
    if (status === 401) {
      return {
        kind: 'forbidden',
        message: readMessage(payload, SESSION_EXPIRED_MESSAGE),
      };
    }
    if (status === 403) {
      return { kind: 'forbidden', message: readMessage(payload, FORBIDDEN_MESSAGE) };
    }
    if (status === 404) {
      return { kind: 'notFound', message: readMessage(payload, NOT_FOUND_MESSAGE) };
    }
    return {
      kind: 'error',
      message: readRetryMessage(payload, status, UNEXPECTED_MESSAGE),
    };
  }
}

export async function getEnvelope(
  leaseId: string,
  envelopeId: string
): Promise<GetEnvelopeResult> {
  try {
    const response = await api.get<ApiEnvelope<{ envelope: Envelope }>>(
      envelopePath(leaseId, envelopeId)
    );
    const data = response?.data;
    const envelope = data?.success === true ? readEnvelope(data.data) : null;
    if (!envelope) {
      return { kind: 'error', message: UNEXPECTED_MESSAGE };
    }

    return { kind: 'success', envelope };
  } catch (error) {
    const { status, payload } = readFailure(error);
    if (status === 401) {
      return {
        kind: 'forbidden',
        message: readMessage(payload, SESSION_EXPIRED_MESSAGE),
      };
    }
    if (status === 403) {
      return { kind: 'forbidden', message: readMessage(payload, FORBIDDEN_MESSAGE) };
    }
    if (status === 404) {
      return { kind: 'notFound', message: readMessage(payload, NOT_FOUND_MESSAGE) };
    }
    return {
      kind: 'error',
      message: readRetryMessage(payload, status, UNEXPECTED_MESSAGE),
    };
  }
}

export async function createEnvelope(
  leaseId: string
): Promise<CreateEnvelopeResult> {
  try {
    const response = await api.post<
      ApiEnvelope<{ envelope: Envelope; invitation: SigningInvitation }>
    >(envelopesPath(leaseId));

    const data = response?.data;
    const envelope = data?.success === true ? readEnvelope(data.data) : null;
    const invitation = data?.success === true ? readInvitation(data.data) : null;
    if (!envelope || !invitation) {
      return { kind: 'error', message: UNEXPECTED_MESSAGE };
    }

    return { kind: 'success', envelope, invitation };
  } catch (error) {
    const { status, payload } = readFailure(error);
    if (status === 401) {
      return {
        kind: 'forbidden',
        message: readMessage(payload, SESSION_EXPIRED_MESSAGE),
      };
    }
    if (status === 403) {
      return { kind: 'forbidden', message: readMessage(payload, FORBIDDEN_MESSAGE) };
    }
    if (status === 404) {
      return { kind: 'notFound', message: readMessage(payload, NOT_FOUND_MESSAGE) };
    }
    if (status === 409) {
      return {
        kind: 'conflict',
        code: readCode(payload, 'ENVELOPE_CONFLICT'),
        message: readMessage(
          payload,
          'A signing envelope is already in progress for this lease.'
        ),
      };
    }
    return {
      kind: 'error',
      message: readRetryMessage(payload, status, UNEXPECTED_MESSAGE),
    };
  }
}

export async function signAsLandlord(
  leaseId: string,
  envelopeId: string,
  typedName: string
): Promise<SignEnvelopeResult> {
  try {
    const response = await api.post<ApiEnvelope<{ envelope: Envelope }>>(
      envelopePath(leaseId, envelopeId) + '/sign',
      { typedName, consent: true }
    );

    const data = response?.data;
    const envelope = data?.success === true ? readEnvelope(data.data) : null;
    if (!envelope) {
      return { kind: 'error', message: UNEXPECTED_MESSAGE };
    }

    return { kind: 'success', envelope };
  } catch (error) {
    const { status, payload } = readFailure(error);
    if (status === 401) {
      return {
        kind: 'forbidden',
        message: readMessage(payload, SESSION_EXPIRED_MESSAGE),
      };
    }
    if (status === 403) {
      return { kind: 'forbidden', message: readMessage(payload, FORBIDDEN_MESSAGE) };
    }
    if (status === 404) {
      return { kind: 'notFound', message: readMessage(payload, NOT_FOUND_MESSAGE) };
    }
    if (status === 400) {
      return {
        kind: 'invalid',
        code: readCode(payload, 'INVALID_SIGNATURE'),
        message: readMessage(
          payload,
          'That signature could not be accepted. Check the typed name and consent.'
        ),
      };
    }
    if (status === 409) {
      return {
        kind: 'conflict',
        code: readCode(payload, 'ENVELOPE_CONFLICT'),
        message: readMessage(
          payload,
          'This envelope has already changed. Refresh and try again.'
        ),
      };
    }
    return {
      kind: 'error',
      message: readRetryMessage(payload, status, UNEXPECTED_MESSAGE),
    };
  }
}

export async function voidEnvelope(
  leaseId: string,
  envelopeId: string,
  reason: string
): Promise<VoidEnvelopeResult> {
  try {
    const response = await api.post<ApiEnvelope<{ envelope: Envelope }>>(
      envelopePath(leaseId, envelopeId) + '/void',
      { reason }
    );

    const data = response?.data;
    const envelope = data?.success === true ? readEnvelope(data.data) : null;
    if (!envelope) {
      return { kind: 'error', message: UNEXPECTED_MESSAGE };
    }

    return { kind: 'success', envelope };
  } catch (error) {
    const { status, payload } = readFailure(error);
    if (status === 401) {
      return {
        kind: 'forbidden',
        message: readMessage(payload, SESSION_EXPIRED_MESSAGE),
      };
    }
    if (status === 403) {
      return { kind: 'forbidden', message: readMessage(payload, FORBIDDEN_MESSAGE) };
    }
    if (status === 404) {
      return { kind: 'notFound', message: readMessage(payload, NOT_FOUND_MESSAGE) };
    }
    if (status === 400) {
      return {
        kind: 'invalid',
        code: readCode(payload, 'INVALID_VOID'),
        message: readMessage(payload, 'That envelope could not be voided.'),
      };
    }
    if (status === 409) {
      return {
        kind: 'conflict',
        code: readCode(payload, 'ENVELOPE_CONFLICT'),
        message: readMessage(
          payload,
          'This envelope has already changed. Refresh and try again.'
        ),
      };
    }
    return {
      kind: 'error',
      message: readRetryMessage(payload, status, UNEXPECTED_MESSAGE),
    };
  }
}

export async function getCertificate(
  leaseId: string,
  envelopeId: string
): Promise<GetCertificateResult> {
  try {
    const response = await api.get<
      ApiEnvelope<{
        certificate: unknown;
        certificateHash: unknown;
        valid: unknown;
        checks: unknown;
      }>
    >(envelopePath(leaseId, envelopeId) + '/certificate');

    const data = response?.data;
    if (!data || data.success !== true || !isRecord(data.data)) {
      return { kind: 'error', message: UNEXPECTED_MESSAGE };
    }

    const body = data.data;
    const certificate =
      typeof body.certificate === 'string'
        ? body.certificate
        : isRecord(body.certificate)
          ? JSON.stringify(body.certificate, null, 2)
          : null;
    const certificateHash =
      typeof body.certificateHash === 'string' ? body.certificateHash : null;
    const valid = typeof body.valid === 'boolean' ? body.valid : null;
    const checks = isRecord(body.checks)
      ? {
          contentHashMatches: body.checks.contentHashMatches === true,
          certificateHashMatches: body.checks.certificateHashMatches === true,
        }
      : null;

    if (
      certificate === null ||
      certificateHash === null ||
      valid === null ||
      checks === null
    ) {
      return { kind: 'error', message: UNEXPECTED_MESSAGE };
    }

    return {
      kind: 'success',
      certificate,
      certificateHash,
      valid,
      checks,
    };
  } catch (error) {
    const { status, payload } = readFailure(error);
    if (status === 401) {
      return {
        kind: 'forbidden',
        message: readMessage(payload, SESSION_EXPIRED_MESSAGE),
      };
    }
    if (status === 403) {
      return { kind: 'forbidden', message: readMessage(payload, FORBIDDEN_MESSAGE) };
    }
    if (status === 404) {
      return { kind: 'notFound', message: readMessage(payload, NOT_FOUND_MESSAGE) };
    }
    return {
      kind: 'error',
      message: readRetryMessage(payload, status, UNEXPECTED_MESSAGE),
    };
  }
}


// ---------------------------------------------------------------------------
// Public (capability-token) signing
// ---------------------------------------------------------------------------
//
// The signing page is unauthenticated by design: the token is the credential.
// It uses its own axios client so the dashboard interceptors cannot attach a
// stale bearer token or redirect a legitimate 401/404 to the login screen.

const publicApi = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  headers: { 'Content-Type': 'application/json' },
});

export type PublicEnvelopeStatus =
  | 'SENT'
  | 'COMPLETED'
  | 'DECLINED'
  | 'VOIDED'
  | 'EXPIRED';

export interface PublicEnvelope {
  envelopeId: string;
  status: PublicEnvelopeStatus;
  content: string;
  contentHash: string;
  contentVersion: string;
  expiresAt: string;
  completedAt?: string | null;
  lease: {
    rentAmount: number;
    securityDeposit: number;
    startDate: string;
    endDate: string;
  };
  signer: {
    role: EnvelopePartyRole;
    name: string;
    status: EnvelopePartyStatus;
  };
  parties: Array<{
    role: EnvelopePartyRole;
    status: EnvelopePartyStatus;
    signedAt?: string | null;
  }>;
}

export type PublicEnvelopeResult =
  | { kind: 'success'; envelope: PublicEnvelope }
  | { kind: 'expired'; message: string }
  | { kind: 'unsignable'; message: string }
  | { kind: 'notFound'; message: string }
  | { kind: 'error'; message: string };

export type PublicSignResult =
  | { kind: 'success'; envelope: PublicEnvelope }
  | { kind: 'invalid'; code: string; message: string }
  | { kind: 'conflict'; code: string; message: string }
  | { kind: 'unsignable'; message: string }
  | { kind: 'expired'; message: string }
  | { kind: 'notFound'; message: string }
  | { kind: 'error'; message: string };

const PUBLIC_NOT_FOUND =
  'This signing link is not valid. Ask the property manager for a new one.';
const PUBLIC_EXPIRED =
  'This signing link has expired. Ask the property manager for a new one.';
const PUBLIC_UNSIGNABLE =
  'This document can no longer be signed. You can still read the record below.';

function readPublicEnvelope(body: unknown): PublicEnvelope | null {
  if (!isRecord(body) || body.success !== true || !isRecord(body.data)) return null;
  const data = body.data;
  if (
    typeof data.envelopeId !== 'string' ||
    typeof data.status !== 'string' ||
    typeof data.content !== 'string' ||
    typeof data.contentHash !== 'string' ||
    typeof data.contentVersion !== 'string' ||
    !isRecord(data.signer) ||
    !isRecord(data.lease) ||
    !Array.isArray(data.parties)
  ) {
    return null;
  }
  return data as unknown as PublicEnvelope;
}

function publicFailure(error: unknown): PublicEnvelopeResult | null {
  const { status, payload } = readFailure(error);
  if (status === 404) return { kind: 'notFound', message: readMessage(payload, PUBLIC_NOT_FOUND) };
  if (status === 410) return { kind: 'expired', message: readMessage(payload, PUBLIC_EXPIRED) };
  if (status === 409) return { kind: 'unsignable', message: readMessage(payload, PUBLIC_UNSIGNABLE) };
  return null;
}

export async function getPublicEnvelope(token: string): Promise<PublicEnvelopeResult> {
  try {
    const response = await publicApi.get('/signing/' + encodeURIComponent(token));
    const envelope = readPublicEnvelope(response?.data);
    return envelope
      ? { kind: 'success', envelope }
      : { kind: 'error', message: UNEXPECTED_MESSAGE };
  } catch (error) {
    const failure = publicFailure(error);
    if (failure) return failure;
    return { kind: 'error', message: 'Could not load this document. Try again.' };
  }
}

/** Records the first view; idempotent, so calling it on every load is safe. */
export async function viewPublicEnvelope(token: string): Promise<PublicEnvelopeResult> {
  try {
    const response = await publicApi.post(
      '/signing/' + encodeURIComponent(token) + '/view'
    );
    const envelope = readPublicEnvelope(response?.data);
    return envelope
      ? { kind: 'success', envelope }
      : { kind: 'error', message: UNEXPECTED_MESSAGE };
  } catch (error) {
    const failure = publicFailure(error);
    if (failure) return failure;
    return { kind: 'error', message: 'Could not load this document. Try again.' };
  }
}

export async function signPublicEnvelope(
  token: string,
  input: { typedName: string; consent: boolean }
): Promise<PublicSignResult> {
  try {
    const response = await publicApi.post(
      '/signing/' + encodeURIComponent(token) + '/sign',
      input
    );
    const envelope = readPublicEnvelope(response?.data);
    return envelope
      ? { kind: 'success', envelope }
      : { kind: 'error', message: UNEXPECTED_MESSAGE };
  } catch (error) {
    const failure = publicFailure(error);
    if (failure) return failure;
    const { status, payload } = readFailure(error);
    if (status === 400) {
      return {
        kind: 'invalid',
        code: readCode(payload, 'INVALID_SIGNATURE'),
        message: readMessage(payload, 'Check the typed name and consent box.'),
      };
    }
    if (status === 409) {
      return {
        kind: 'conflict',
        code: readCode(payload, 'ENVELOPE_CONFLICT'),
        message: readMessage(payload, PUBLIC_UNSIGNABLE),
      };
    }
    return { kind: 'error', message: 'The signature was not accepted. Try again.' };
  }
}

export async function declinePublicEnvelope(
  token: string,
  reason: string
): Promise<PublicSignResult> {
  try {
    const response = await publicApi.post(
      '/signing/' + encodeURIComponent(token) + '/decline',
      { reason }
    );
    const envelope = readPublicEnvelope(response?.data);
    return envelope
      ? { kind: 'success', envelope }
      : { kind: 'error', message: UNEXPECTED_MESSAGE };
  } catch (error) {
    const failure = publicFailure(error);
    if (failure) return failure;
    return { kind: 'error', message: 'The document was not declined. Try again.' };
  }
}

export default {
  listEnvelopes,
  getEnvelope,
  createEnvelope,
  signAsLandlord,
  voidEnvelope,
  getCertificate,
};
