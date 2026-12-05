import api from './api';
import {
  createEnvelope,
  getCertificate,
  getEnvelope,
  listEnvelopes,
  signAsLandlord,
  voidEnvelope,
} from './esignService';
import type { Envelope, SigningInvitation } from './esignService';

jest.mock('./api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

const mockedGet = api.get as unknown as jest.Mock;
const mockedPost = api.post as unknown as jest.Mock;

const LEASE_ID = 'lease-1';
const ENVELOPE_ID = 'envelope-1';

const envelope: Envelope = {
  id: ENVELOPE_ID,
  leaseId: LEASE_ID,
  status: 'SENT',
  content: 'Residential lease content',
  contentHash: 'content-hash-1',
  contentVersion: '1.0.0',
  sentAt: '2026-12-01T00:00:00.000Z',
  expiresAt: '2026-12-15T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
  parties: [
    {
      id: 'party-tenant',
      role: 'TENANT',
      status: 'SIGNED',
      signerName: 'John Doe',
      signerEmail: 'john@example.com',
      viewedAt: '2026-12-02T00:00:00.000Z',
      signedAt: '2026-12-02T00:01:00.000Z',
    },
    {
      id: 'party-landlord',
      role: 'LANDLORD',
      status: 'INVITED',
      signerName: 'Jane Manager',
      signerEmail: 'jane@example.com',
    },
  ],
};

const invitation: SigningInvitation = {
  token: 'invite-token-abc',
  url: 'https://app.example.com/sign/invite-token-abc',
  expiresAt: '2026-12-15T00:00:00.000Z',
  signerName: 'John Doe',
  signerEmail: 'john@example.com',
};

const success = (data: unknown) => ({ data: { success: true, data } });

const httpError = (status: number, data?: unknown) => ({
  response: { status, data },
});

const networkError = () => new Error('Network Error');

function assertSuccess<T extends { kind: string }>(
  result: T
): Extract<T, { kind: 'success' }> {
  if (result.kind !== 'success') {
    throw new Error('expected success, received ' + result.kind);
  }
  return result as Extract<T, { kind: 'success' }>;
}

let consoleError: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
});

describe('listEnvelopes', () => {
  it('unwraps the items array from the success envelope', async () => {
    mockedGet.mockResolvedValue(success({ items: [envelope] }));

    const result = await listEnvelopes(LEASE_ID);

    expect(mockedGet).toHaveBeenCalledWith(
      '/leases/lease-1/signing-envelopes'
    );
    expect(result.kind).toBe('success');
    const body = assertSuccess(result);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].id).toBe(ENVELOPE_ID);
  });

  it('maps a 403 to forbidden and keeps the backend message', async () => {
    mockedGet.mockRejectedValue(
      httpError(403, {
        success: false,
        error: { code: 'FORBIDDEN', message: 'Not your lease.' },
      })
    );

    const result = await listEnvelopes(LEASE_ID);

    expect(result).toEqual({ kind: 'forbidden', message: 'Not your lease.' });
  });

  it('maps a 401 to forbidden with a session message', async () => {
    mockedGet.mockRejectedValue(httpError(401, { success: false }));

    const result = await listEnvelopes(LEASE_ID);

    expect(result.kind).toBe('forbidden');
    if (result.kind !== 'forbidden') return;
    expect(result.message).toContain('session has expired');
  });

  it('maps a 404 to notFound', async () => {
    mockedGet.mockRejectedValue(httpError(404, { success: false }));

    const result = await listEnvelopes(LEASE_ID);

    expect(result.kind).toBe('notFound');
  });

  it('maps a 500 to a calm error without throwing', async () => {
    mockedGet.mockRejectedValue(
      httpError(500, {
        success: false,
        error: { code: 'INTERNAL', message: 'SQLSTATE 42P01 stack trace' },
      })
    );

    const result = await listEnvelopes(LEASE_ID);

    expect(result).toEqual({
      kind: 'error',
      message: 'E-signature is unavailable right now. Try again in a moment.',
    });
  });

  it('maps a transport failure to the same calm error', async () => {
    mockedGet.mockRejectedValue(networkError());

    const result = await listEnvelopes(LEASE_ID);

    expect(result).toEqual({
      kind: 'error',
      message: 'E-signature is unavailable right now. Try again in a moment.',
    });
  });

  it('reports an error for an unexpected response body', async () => {
    mockedGet.mockResolvedValue(success({ notItems: [] }));

    const result = await listEnvelopes(LEASE_ID);

    expect(result).toEqual({
      kind: 'error',
      message: 'E-signature returned an unexpected response.',
    });
  });
});

describe('getEnvelope', () => {
  it('unwraps a single envelope', async () => {
    mockedGet.mockResolvedValue(success({ envelope }));

    const result = await getEnvelope(LEASE_ID, ENVELOPE_ID);

    expect(mockedGet).toHaveBeenCalledWith(
      '/leases/lease-1/signing-envelopes/envelope-1'
    );
    const body = assertSuccess(result);
    expect(body.envelope.id).toBe(ENVELOPE_ID);
  });

  it('maps a 404 to notFound', async () => {
    mockedGet.mockRejectedValue(httpError(404, { success: false }));

    const result = await getEnvelope(LEASE_ID, ENVELOPE_ID);

    expect(result.kind).toBe('notFound');
  });

  it('maps a 403 to forbidden', async () => {
    mockedGet.mockRejectedValue(httpError(403, { success: false }));

    const result = await getEnvelope(LEASE_ID, ENVELOPE_ID);

    expect(result.kind).toBe('forbidden');
  });
});

describe('createEnvelope', () => {
  it('returns the envelope and the one-time invitation', async () => {
    mockedPost.mockResolvedValue(success({ envelope, invitation }));

    const result = await createEnvelope(LEASE_ID);

    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(mockedPost.mock.calls[0][0]).toBe(
      '/leases/lease-1/signing-envelopes'
    );
    expect(mockedPost.mock.calls[0][1]).toBeUndefined();
    const body = assertSuccess(result);
    expect(body.envelope.id).toBe(ENVELOPE_ID);
    expect(body.invitation.url).toBe(invitation.url);
  });

  it('maps a 409 to a typed conflict with the backend code', async () => {
    mockedPost.mockRejectedValue(
      httpError(409, {
        success: false,
        error: {
          code: 'ENVELOPE_ALREADY_SENT',
          message: 'An envelope is already pending.',
        },
      })
    );

    const result = await createEnvelope(LEASE_ID);

    expect(result).toEqual({
      kind: 'conflict',
      code: 'ENVELOPE_ALREADY_SENT',
      message: 'An envelope is already pending.',
    });
  });

  it('falls back to a stable conflict code when the backend omits one', async () => {
    mockedPost.mockRejectedValue(httpError(409, { success: false }));

    const result = await createEnvelope(LEASE_ID);

    expect(result.kind).toBe('conflict');
    if (result.kind !== 'conflict') return;
    expect(result.code).toBe('ENVELOPE_CONFLICT');
  });

  it('maps a 403 to forbidden', async () => {
    mockedPost.mockRejectedValue(httpError(403, { success: false }));

    const result = await createEnvelope(LEASE_ID);

    expect(result.kind).toBe('forbidden');
  });

  it('maps a 404 to notFound', async () => {
    mockedPost.mockRejectedValue(httpError(404, { success: false }));

    const result = await createEnvelope(LEASE_ID);

    expect(result.kind).toBe('notFound');
  });

  it('maps a 503 to a calm error', async () => {
    mockedPost.mockRejectedValue(httpError(503, { success: false }));

    const result = await createEnvelope(LEASE_ID);

    expect(result).toEqual({
      kind: 'error',
      message: 'E-signature is unavailable right now. Try again in a moment.',
    });
  });

  it('rejects a success body without a usable invitation token', async () => {
    mockedPost.mockResolvedValue(
      success({ envelope, invitation: { ...invitation, token: '' } })
    );

    const result = await createEnvelope(LEASE_ID);

    expect(result).toEqual({
      kind: 'error',
      message: 'E-signature returned an unexpected response.',
    });
  });
});

describe('signAsLandlord', () => {
  it('posts consent:true with the typed name', async () => {
    const signed = { ...envelope, status: 'COMPLETED' as const };
    mockedPost.mockResolvedValue(success({ envelope: signed }));

    const result = await signAsLandlord(LEASE_ID, ENVELOPE_ID, 'Jane Manager');

    expect(mockedPost).toHaveBeenCalledWith(
      '/leases/lease-1/signing-envelopes/envelope-1/sign',
      { typedName: 'Jane Manager', consent: true }
    );
    const body = assertSuccess(result);
    expect(body.envelope.status).toBe('COMPLETED');
  });

  it('maps a 400 to invalid with the backend code', async () => {
    mockedPost.mockRejectedValue(
      httpError(400, {
        success: false,
        error: { code: 'TYPED_NAME_REQUIRED', message: 'Typed name required.' },
      })
    );

    const result = await signAsLandlord(LEASE_ID, ENVELOPE_ID, '');

    expect(result).toEqual({
      kind: 'invalid',
      code: 'TYPED_NAME_REQUIRED',
      message: 'Typed name required.',
    });
  });

  it('maps a 409 to a typed conflict', async () => {
    mockedPost.mockRejectedValue(
      httpError(409, {
        success: false,
        error: { code: 'ENVELOPE_NOT_SENT', message: 'Envelope is not open.' },
      })
    );

    const result = await signAsLandlord(LEASE_ID, ENVELOPE_ID, 'Jane Manager');

    expect(result).toEqual({
      kind: 'conflict',
      code: 'ENVELOPE_NOT_SENT',
      message: 'Envelope is not open.',
    });
  });

  it('maps a 403 to forbidden', async () => {
    mockedPost.mockRejectedValue(httpError(403, { success: false }));

    const result = await signAsLandlord(LEASE_ID, ENVELOPE_ID, 'Jane Manager');

    expect(result.kind).toBe('forbidden');
  });

  it('maps a 404 to notFound', async () => {
    mockedPost.mockRejectedValue(httpError(404, { success: false }));

    const result = await signAsLandlord(LEASE_ID, ENVELOPE_ID, 'Jane Manager');

    expect(result.kind).toBe('notFound');
  });

  it('maps a transport failure to a calm error', async () => {
    mockedPost.mockRejectedValue(networkError());

    const result = await signAsLandlord(LEASE_ID, ENVELOPE_ID, 'Jane Manager');

    expect(result.kind).toBe('error');
  });
});

describe('voidEnvelope', () => {
  it('posts the reason and returns the updated envelope', async () => {
    const voided = { ...envelope, status: 'VOIDED' as const };
    mockedPost.mockResolvedValue(success({ envelope: voided }));

    const result = await voidEnvelope(LEASE_ID, ENVELOPE_ID, 'Sent in error');

    expect(mockedPost).toHaveBeenCalledWith(
      '/leases/lease-1/signing-envelopes/envelope-1/void',
      { reason: 'Sent in error' }
    );
    const body = assertSuccess(result);
    expect(body.envelope.status).toBe('VOIDED');
  });

  it('maps a 400 to invalid', async () => {
    mockedPost.mockRejectedValue(
      httpError(400, {
        success: false,
        error: { code: 'REASON_REQUIRED', message: 'A reason is required.' },
      })
    );

    const result = await voidEnvelope(LEASE_ID, ENVELOPE_ID, '');

    expect(result.kind).toBe('invalid');
    if (result.kind !== 'invalid') return;
    expect(result.code).toBe('REASON_REQUIRED');
  });

  it('maps a 409 to conflict', async () => {
    mockedPost.mockRejectedValue(
      httpError(409, {
        success: false,
        error: { code: 'ENVELOPE_COMPLETED', message: 'Already completed.' },
      })
    );

    const result = await voidEnvelope(LEASE_ID, ENVELOPE_ID, 'Too late');

    expect(result.kind).toBe('conflict');
  });

  it('maps a 404 to notFound', async () => {
    mockedPost.mockRejectedValue(httpError(404, { success: false }));

    const result = await voidEnvelope(LEASE_ID, ENVELOPE_ID, 'Gone');

    expect(result.kind).toBe('notFound');
  });

  it('maps a 500 to a calm error', async () => {
    mockedPost.mockRejectedValue(httpError(500, { success: false }));

    const result = await voidEnvelope(LEASE_ID, ENVELOPE_ID, 'Oops');

    expect(result).toEqual({
      kind: 'error',
      message: 'E-signature is unavailable right now. Try again in a moment.',
    });
  });
});

describe('getCertificate', () => {
  it('returns the certificate, hash, validity, and checks', async () => {
    mockedGet.mockResolvedValue(
      success({
        certificate: '{"envelopeId":"envelope-1"}',
        certificateHash: 'cert-hash-1',
        valid: true,
        checks: {
          contentHashMatches: true,
          certificateHashMatches: true,
        },
      })
    );

    const result = await getCertificate(LEASE_ID, ENVELOPE_ID);

    expect(mockedGet).toHaveBeenCalledWith(
      '/leases/lease-1/signing-envelopes/envelope-1/certificate'
    );
    const body = assertSuccess(result);
    expect(body.valid).toBe(true);
    expect(body.certificateHash).toBe('cert-hash-1');
    expect(body.checks.contentHashMatches).toBe(true);
    expect(body.checks.certificateHashMatches).toBe(true);
  });

  it('serializes an object certificate instead of dropping it', async () => {
    mockedGet.mockResolvedValue(
      success({
        certificate: { envelopeId: ENVELOPE_ID },
        certificateHash: 'cert-hash-1',
        valid: false,
        checks: { contentHashMatches: false, certificateHashMatches: true },
      })
    );

    const result = await getCertificate(LEASE_ID, ENVELOPE_ID);

    const body = assertSuccess(result);
    expect(body.certificate).toContain('"envelopeId": "envelope-1"');
    expect(body.valid).toBe(false);
  });

  it('maps a 404 to notFound', async () => {
    mockedGet.mockRejectedValue(httpError(404, { success: false }));

    const result = await getCertificate(LEASE_ID, ENVELOPE_ID);

    expect(result.kind).toBe('notFound');
  });

  it('maps a 403 to forbidden rather than mislabelling it notFound', async () => {
    mockedGet.mockRejectedValue(httpError(403, { success: false }));

    const result = await getCertificate(LEASE_ID, ENVELOPE_ID);

    expect(result.kind).toBe('forbidden');
  });

  it('maps a 500 to a calm error', async () => {
    mockedGet.mockRejectedValue(httpError(500, { success: false }));

    const result = await getCertificate(LEASE_ID, ENVELOPE_ID);

    expect(result.kind).toBe('error');
    if (result.kind !== 'error') return;
    expect(result.message).toBe(
      'E-signature is unavailable right now. Try again in a moment.'
    );
  });

  it('rejects a success body with missing checks', async () => {
    mockedGet.mockResolvedValue(
      success({
        certificate: 'cert',
        certificateHash: 'hash',
        valid: true,
      })
    );

    const result = await getCertificate(LEASE_ID, ENVELOPE_ID);

    expect(result.kind).toBe('error');
  });
});

describe('invitation secrecy', () => {
  it('never persists the invitation token in browser storage', async () => {
    mockedPost.mockResolvedValue(success({ envelope, invitation }));

    const result = await createEnvelope(LEASE_ID);

    expect(result.kind).toBe('success');
    const storeDump = JSON.stringify({
      local: { ...window.localStorage },
      session: { ...window.sessionStorage },
      cookies: document.cookie,
    });
    expect(storeDump).not.toContain(invitation.token);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});
