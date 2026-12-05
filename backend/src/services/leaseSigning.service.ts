import { createHash, randomBytes } from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import logger from '../utils/logger';

/**
 * Lease e-signature workflow (Phase 1 T1.11).
 *
 * WHAT THIS REPLACES
 * ------------------
 * The old POST /api/signatures/sign-document trusted a body-supplied userId,
 * had no ownership check, collected no consent, and only HMAC'd the typed
 * string into an audit row. None of that is evidence of anything: the "signer"
 * was whoever the caller claimed, and the signed content was never bound to
 * what was signed.
 *
 * WHAT THIS IS
 * ------------
 * An envelope is an immutable snapshot of the lease terms (plain text +
 * sha256). Each party gets a signature row. The tenant signs through a
 * capability token that is stored ONLY as sha256(token), so a database leak
 * does not yield working signing links. Every signature re-hashes the stored
 * content first, so editing the envelope in the database breaks signing instead
 * of silently changing what the next person signs. Completion freezes a
 * certificate whose hash is recomputable from the rows.
 *
 * This is deliberately not a legal instrument: the content is a plain-language
 * record of the terms already stored on the Lease/Rental rows, with no invented
 * clauses and no legal conclusions.
 */

const CONTENT_VERSION = '1.0.0';
const CONSENT_VERSION = '1.0.0';
const DEFAULT_EXPIRY_DAYS = 7;
const MAX_EXPIRY_DAYS = 90;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const ROLE_ORDER: Record<string, number> = { TENANT: 0, LANDLORD: 1 };

/** Error carrying the HTTP status + stable machine code the API returns. */
export class LeaseSigningError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'LeaseSigningError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface SigningActor {
  id: string;
  role: string;
}

/** Fields the agreement text needs. Kept structural so tests can build one. */
export interface AgreementLease {
  startDate: Date;
  endDate: Date;
  rentAmount: number;
  securityDeposit: number;
  leaseTerms: string | null;
}

export interface AgreementRental {
  address: string;
  unitNumber: string | null;
  city: string;
  state: string;
  zipCode: string;
  country: string;
}

export interface AgreementTenant {
  firstName: string;
  lastName: string;
}

type EnvelopeWithParties = Prisma.LeaseSigningEnvelopeGetPayload<{
  include: {
    Signatures: true;
    Lease: { include: { Rental: true; User: true } };
  };
}>;

type SignatureWithEnvelope = Prisma.LeaseSignatureGetPayload<{
  include: {
    Envelope: {
      include: {
        Signatures: true;
        Lease: { include: { Rental: true; User: true } };
      };
    };
  };
}>;

// `satisfies` instead of a type annotation: the literal shape is what makes
// prisma infer the nested Lease/Rental/User payloads at the call sites.
const ENVELOPE_INCLUDE = {
  Signatures: true,
  Lease: { include: { Rental: true, User: true } },
} satisfies Prisma.LeaseSigningEnvelopeInclude;

const SIGNATURE_INCLUDE = {
  Envelope: { include: ENVELOPE_INCLUDE },
} satisfies Prisma.LeaseSignatureInclude;

const sha256 = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

/**
 * Comparison form of a human name: trim, collapse internal whitespace, and
 * lowercase. Both sides of the "typed name must match the invited name" check
 * go through this, so a signer is not failed for capitalisation or an extra
 * space, but cannot type someone else's name.
 */
export function normalizeName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function fullName(user: { firstName: string; lastName: string }): string {
  return `${user.firstName} ${user.lastName}`.trim();
}

function formatDateOnly(value: Date): string {
  // UTC date. Deterministic regardless of the server's local timezone, which
  // matters because the hash of this text is the tamper-evidence anchor.
  return value.toISOString().slice(0, 10);
}

function formatMoney(value: number): string {
  return `$${value.toFixed(2)}`;
}

function formatRentalAddress(rental: AgreementRental): string {
  const unit = rental.unitNumber ? `, Unit ${rental.unitNumber}` : '';
  const country = rental.country && rental.country !== 'USA' ? `, ${rental.country}` : '';
  return `${rental.address}${unit}, ${rental.city}, ${rental.state} ${rental.zipCode}${country}`;
}

/**
 * The exact text the parties sign. Deterministic: same lease + rental + tenant
 * always produce byte-identical output, so contentHash keeps meaning
 * "the terms as they were at send time".
 *
 * No clause is invented here. The only prose is the plain-language statement
 * that this record restates the terms above and that the parties consent to
 * electronic signature.
 */
export function buildLeaseAgreement(
  lease: AgreementLease,
  rental: AgreementRental,
  tenant: AgreementTenant
): string {
  const terms =
    lease.leaseTerms && lease.leaseTerms.trim()
      ? lease.leaseTerms.trim()
      : 'No additional terms were recorded for this lease.';

  return [
    'LEASE AGREEMENT - ELECTRONIC SIGNATURE RECORD',
    '=============================================',
    '',
    `Property: ${formatRentalAddress(rental)}`,
    `Tenant: ${fullName(tenant)}`,
    `Lease start: ${formatDateOnly(lease.startDate)}`,
    `Lease end: ${formatDateOnly(lease.endDate)}`,
    `Monthly rent: ${formatMoney(lease.rentAmount)}`,
    `Security deposit: ${formatMoney(lease.securityDeposit)}`,
    '',
    'Lease terms as recorded:',
    terms,
    '',
    'Electronic signature consent',
    '----------------------------',
    'This document is a plain-language record of the terms the parties agreed to. It restates the lease terms above and does not add or change any term. Each party consents to sign this record electronically; the typed name, the time of signing, and the network details recorded with it are kept as evidence of that signature.',
    '',
    `Content version: ${CONTENT_VERSION}`,
    '',
  ].join('\n');
}

/** Public-safe view of one signature row. Tokens/hashes never leave here. */
function partyView(signature: {
  id: string;
  role: string;
  status: string;
  signerId: string | null;
  signerName: string;
  signerEmail: string | null;
  signedAt: Date | null;
  viewedAt: Date | null;
}) {
  return {
    id: signature.id,
    role: signature.role,
    status: signature.status,
    // Only the operator surface exposes this; the public payload below builds
    // its own party rows without user ids. The dashboard uses it to show the
    // countersign action only to the person the backend will actually accept.
    signerId: signature.signerId,
    signerName: signature.signerName,
    signerEmail: signature.signerEmail,
    signedAt: signature.signedAt,
    viewedAt: signature.viewedAt,
  };
}

function envelopeSummary(envelope: EnvelopeWithParties) {
  return {
    id: envelope.id,
    leaseId: envelope.leaseId,
    status: envelope.status,
    contentHash: envelope.contentHash,
    contentVersion: envelope.contentVersion,
    sentAt: envelope.sentAt,
    expiresAt: envelope.expiresAt,
    createdAt: envelope.createdAt,
    parties: [...envelope.Signatures]
      .sort((a, b) => (ROLE_ORDER[a.role] ?? 99) - (ROLE_ORDER[b.role] ?? 99))
      .map(partyView),
  };
}

function envelopeDetail(envelope: EnvelopeWithParties) {
  return {
    ...envelopeSummary(envelope),
    content: envelope.content,
    completedAt: envelope.completedAt,
    declinedAt: envelope.declinedAt,
    voidedAt: envelope.voidedAt,
    voidReason: envelope.voidReason,
    certificate: envelope.certificate ?? null,
    certificateHash: envelope.certificateHash ?? null,
  };
}

/**
 * Stable certificate payload. Key order is fixed by the object literals below
 * and signatures are sorted by role, so sha256(JSON.stringify(...)) is
 * reproducible even though Postgres JSONB does not preserve object key order.
 */
function buildCertificate(
  envelope: EnvelopeWithParties,
  signatures: Array<{
    role: string;
    signerName: string;
    signerEmail: string | null;
    signedAt: Date | null;
    typedName: string | null;
    consentAcceptedAt: Date | null;
    contentHashAtSigning: string | null;
    ipAddress: string | null;
    userAgent: string | null;
  }>
) {
  const lease = envelope.Lease;
  const rental = lease.Rental;

  return {
    version: CONTENT_VERSION,
    envelopeId: envelope.id,
    leaseId: envelope.leaseId,
    contentHash: envelope.contentHash,
    contentVersion: envelope.contentVersion,
    lease: {
      propertyAddress: formatRentalAddress({
        address: rental.address,
        unitNumber: rental.unitNumber,
        city: rental.city,
        state: rental.state,
        zipCode: rental.zipCode,
        country: rental.country,
      }),
      startDate: formatDateOnly(lease.startDate),
      endDate: formatDateOnly(lease.endDate),
      rentAmount: lease.rentAmount,
      securityDeposit: lease.securityDeposit,
      leaseTerms: lease.leaseTerms ?? null,
    },
    signatures: [...signatures]
      .sort((a, b) => (ROLE_ORDER[a.role] ?? 99) - (ROLE_ORDER[b.role] ?? 99))
      .map((signature) => ({
        role: signature.role,
        signerName: signature.signerName,
        signerEmail: signature.signerEmail,
        signedAt: signature.signedAt ? signature.signedAt.toISOString() : null,
        typedName: signature.typedName,
        consentAcceptedAt: signature.consentAcceptedAt
          ? signature.consentAcceptedAt.toISOString()
          : null,
        contentHashAtSigning: signature.contentHashAtSigning,
        ipAddress: signature.ipAddress,
        userAgent: signature.userAgent,
      })),
  };
}

function publicPayload(
  envelope: EnvelopeWithParties,
  signature: { role: string; status: string; signerName: string }
) {
  const lease = envelope.Lease;
  return {
    envelopeId: envelope.id,
    status: envelope.status,
    content: envelope.content,
    contentHash: envelope.contentHash,
    contentVersion: envelope.contentVersion,
    expiresAt: envelope.expiresAt,
    completedAt: envelope.completedAt,
    lease: {
      rentAmount: lease.rentAmount,
      securityDeposit: lease.securityDeposit,
      startDate: lease.startDate,
      endDate: lease.endDate,
    },
    signer: {
      role: signature.role,
      name: signature.signerName,
      status: signature.status,
    },
    parties: [...envelope.Signatures]
      .sort((a, b) => (ROLE_ORDER[a.role] ?? 99) - (ROLE_ORDER[b.role] ?? 99))
      .map((row) => ({ role: row.role, status: row.status, signedAt: row.signedAt })),
  };
}

/**
 * Audit is written straight to AuditEntry because the required correlationId
 * is not part of auditService.logEvent's accepted shape, and because the Jest
 * setup mocks audit.service down to three methods. Failure is logged and
 * swallowed: a signature that committed must not be reported as failed because
 * the audit write raced.
 */
async function writeAudit(input: {
  action: string;
  envelopeId: string;
  userId?: string | null;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await prisma.auditEntry.create({
      data: {
        userId: input.userId ?? undefined,
        action: input.action,
        entityType: 'LeaseSigningEnvelope',
        entityId: input.envelopeId,
        correlationId: input.envelopeId,
        details: JSON.stringify(input.details ?? {}),
      },
    });
  } catch (error) {
    logger.error('Failed to persist lease e-signature audit entry:', error);
  }
}

function normalizeExpiryDays(value: unknown): number {
  if (value === undefined || value === null || value === '') return DEFAULT_EXPIRY_DAYS;
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > MAX_EXPIRY_DAYS) {
    throw new LeaseSigningError(
      400,
      'INVALID_EXPIRY_IN_DAYS',
      `expiresInDays must be a whole number between 1 and ${MAX_EXPIRY_DAYS}.`
    );
  }
  return numeric;
}

function requireConsent(consent: unknown): void {
  if (consent !== true) {
    throw new LeaseSigningError(
      400,
      'CONSENT_REQUIRED',
      'Explicit consent is required: send consent: true.'
    );
  }
}

function requireTypedName(typedName: unknown, invitedName: string): string {
  if (typeof typedName !== 'string' || !typedName.trim()) {
    throw new LeaseSigningError(400, 'INVALID_TYPED_NAME', 'Type your full name to sign.');
  }
  if (normalizeName(typedName) !== normalizeName(invitedName)) {
    throw new LeaseSigningError(
      400,
      'INVALID_TYPED_NAME',
      'The typed name must match the name this signature was invited for.'
    );
  }
  return typedName.trim();
}

/** Invitation base URL. The dashboard may override it; the token is the secret. */
function signingUrl(token: string): string {
  const base = (
    process.env.LEASE_SIGNING_URL_BASE ||
    process.env.DASHBOARD_URL ||
    process.env.APP_URL ||
    'http://localhost:3000'
  ).replace(/\/+$/, '');
  return `${base}/sign/${token}`;
}

class LeaseSigningService {
  // -------------------------------------------------------------------------
  // Shared loading / authorization
  // -------------------------------------------------------------------------

  /**
   * Load the lease with its rental and tenant, then enforce that the caller is
   * an operator for THAT rental. The rental row is the authority: a body id is
   * never trusted for tenancy.
   */
  private async loadLeaseForOperator(leaseId: string, actor: SigningActor) {
    const lease = await prisma.lease.findUnique({
      where: { id: leaseId },
      include: { Rental: true, User: true },
    });

    if (!lease) {
      throw new LeaseSigningError(404, 'LEASE_NOT_FOUND', 'Lease not found.');
    }

    const rental = lease.Rental;
    const isOperator =
      actor.role === 'ADMIN' ||
      rental.managerId === actor.id ||
      rental.ownerId === actor.id ||
      rental.createdById === actor.id;

    if (!isOperator) {
      throw new LeaseSigningError(403, 'FORBIDDEN', 'You do not manage or own this lease.');
    }

    return lease;
  }

  private async findEnvelope(leaseId: string, envelopeId: string): Promise<EnvelopeWithParties> {
    const envelope = await prisma.leaseSigningEnvelope.findFirst({
      where: { id: envelopeId, leaseId },
      include: ENVELOPE_INCLUDE,
    });

    if (!envelope) {
      throw new LeaseSigningError(404, 'ENVELOPE_NOT_FOUND', 'Signing envelope not found.');
    }

    return envelope;
  }

  /** Lazy expiry: a SENT envelope past its deadline becomes EXPIRED on read. */
  private async expireIfSent(envelope: {
    id: string;
    status: string;
    expiresAt: Date;
  }): Promise<void> {
    if (envelope.status !== 'SENT' || envelope.expiresAt.getTime() > Date.now()) return;
    try {
      await prisma.leaseSigningEnvelope.update({
        where: { id: envelope.id },
        data: { status: 'EXPIRED' },
      });
    } catch (error) {
      logger.error('Failed to lazily expire lease signing envelope:', error);
    }
  }

  // -------------------------------------------------------------------------
  // Operator API
  // -------------------------------------------------------------------------

  async createEnvelope(input: {
    leaseId: string;
    actor: SigningActor;
    expiresInDays?: unknown;
  }) {
    const lease = await this.loadLeaseForOperator(input.leaseId, input.actor);
    const days = normalizeExpiryDays(input.expiresInDays);

    const tenant = lease.User;
    if (!tenant) {
      throw new LeaseSigningError(
        400,
        'LEASE_NOT_READY',
        'This lease has no tenant assigned yet.'
      );
    }

    const active = await prisma.leaseSigningEnvelope.findFirst({
      where: { leaseId: lease.id, status: 'SENT' },
      select: { id: true },
    });
    if (active) {
      throw new LeaseSigningError(
        409,
        'ACTIVE_ENVELOPE_EXISTS',
        'This lease already has a signing envelope awaiting signatures.'
      );
    }

    const actorUser = await prisma.user.findUnique({
      where: { id: input.actor.id },
      select: { firstName: true, lastName: true, email: true },
    });
    if (!actorUser) {
      throw new LeaseSigningError(403, 'FORBIDDEN', 'Signing operator not found.');
    }

    const content = buildLeaseAgreement(lease, lease.Rental, tenant);
    const contentHash = sha256(content);

    const now = new Date();
    const expiresAt = new Date(now.getTime() + days * MS_PER_DAY);

    // 256 bits of randomness. Only the sha256 digest is persisted, so the raw
    // token exists exactly once: in this response.
    const token = randomBytes(32).toString('base64url');
    const tokenHash = sha256(token);

    const envelope = await prisma.leaseSigningEnvelope.create({
      data: {
        leaseId: lease.id,
        status: 'SENT',
        content,
        contentHash,
        contentVersion: CONTENT_VERSION,
        createdById: input.actor.id,
        sentAt: now,
        expiresAt,
        Signatures: {
          create: [
            {
              role: 'TENANT',
              status: 'INVITED',
              signerName: fullName(tenant),
              signerEmail: tenant.email,
              tokenHash,
              tokenExpiresAt: expiresAt,
            },
            {
              role: 'LANDLORD',
              status: 'INVITED',
              signerId: input.actor.id,
              signerName: fullName(actorUser),
              signerEmail: actorUser.email,
            },
          ],
        },
      },
      include: ENVELOPE_INCLUDE,
    });

    await writeAudit({
      action: 'ESIGN_ENVELOPE_CREATED',
      envelopeId: envelope.id,
      userId: input.actor.id,
      details: {
        leaseId: lease.id,
        contentHash,
        contentVersion: CONTENT_VERSION,
        expiresAt: expiresAt.toISOString(),
      },
    });

    return {
      envelope: envelopeSummary(envelope),
      invitation: {
        token,
        url: signingUrl(token),
        expiresAt,
        signerName: fullName(tenant),
        signerEmail: tenant.email,
      },
    };
  }

  async listEnvelopes(leaseId: string, actor: SigningActor) {
    const lease = await this.loadLeaseForOperator(leaseId, actor);

    const envelopes = await prisma.leaseSigningEnvelope.findMany({
      where: { leaseId: lease.id },
      orderBy: { createdAt: 'desc' },
      include: ENVELOPE_INCLUDE,
    });

    return envelopes.map(envelopeSummary);
  }

  async getEnvelope(leaseId: string, envelopeId: string, actor: SigningActor) {
    await this.loadLeaseForOperator(leaseId, actor);
    const envelope = await this.findEnvelope(leaseId, envelopeId);
    return envelopeDetail(envelope);
  }

  async signAsLandlord(
    leaseId: string,
    envelopeId: string,
    actor: SigningActor,
    input: {
      typedName?: unknown;
      consent?: unknown;
      ipAddress?: string;
      userAgent?: string;
    }
  ) {
    await this.loadLeaseForOperator(leaseId, actor);
    const envelope = await this.findEnvelope(leaseId, envelopeId);

    await this.expireIfSent(envelope);
    if (envelope.status !== 'SENT') {
      throw new LeaseSigningError(
        409,
        'ENVELOPE_NOT_SIGNABLE',
        `This envelope is ${envelope.status.toLowerCase()} and cannot be signed.`
      );
    }

    // Only the row this operator was invited to sign. Being an operator for the
    // rental is necessary but not sufficient: a co-manager cannot sign on
    // someone else's behalf.
    const signature = envelope.Signatures.find((row) => row.signerId === actor.id);
    if (!signature) {
      throw new LeaseSigningError(403, 'FORBIDDEN', 'You are not a signatory on this envelope.');
    }

    requireConsent(input.consent);
    const typedName = requireTypedName(input.typedName, signature.signerName);

    const { completed } = await this.applySignature({
      envelopeId: envelope.id,
      signatureId: signature.id,
      signerId: actor.id,
      typedName,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });

    await writeAudit({
      action: 'ESIGN_ENVELOPE_SIGNED',
      envelopeId: envelope.id,
      userId: actor.id,
      details: { role: 'LANDLORD', completed },
    });
    if (completed) {
      await this.writeCompletedAudit(envelope.id, actor.id);
    }

    const fresh = await this.findEnvelope(leaseId, envelopeId);
    return { envelope: envelopeDetail(fresh), completed };
  }

  async voidEnvelope(leaseId: string, envelopeId: string, actor: SigningActor, reason: unknown) {
    await this.loadLeaseForOperator(leaseId, actor);
    const envelope = await this.findEnvelope(leaseId, envelopeId);

    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (!trimmedReason) {
      throw new LeaseSigningError(400, 'VOID_REASON_REQUIRED', 'A void reason is required.');
    }

    if (envelope.status !== 'SENT') {
      throw new LeaseSigningError(
        409,
        'ENVELOPE_NOT_VOIDABLE',
        `Only a sent envelope can be voided; this one is ${envelope.status.toLowerCase()}.`
      );
    }

    const voidedAt = new Date();
    const updated = await prisma.leaseSigningEnvelope.update({
      where: { id: envelope.id },
      data: {
        status: 'VOIDED',
        voidedAt,
        voidReason: trimmedReason,
      },
      include: ENVELOPE_INCLUDE,
    });

    await writeAudit({
      action: 'ESIGN_ENVELOPE_VOIDED',
      envelopeId: envelope.id,
      userId: actor.id,
      details: { reason: trimmedReason },
    });

    return envelopeDetail(updated);
  }

  /**
   * Recompute everything from the rows. The stored certificate is returned for
   * display, but valid is derived from re-hashing the content and rebuilding
   * the certificate: a tampered content column or a tampered certificate
   * cannot report valid.
   */
  async getCertificate(leaseId: string, envelopeId: string, actor: SigningActor) {
    await this.loadLeaseForOperator(leaseId, actor);
    const envelope = await this.findEnvelope(leaseId, envelopeId);
    return this.verifyCertificate(envelope);
  }

  private verifyCertificate(envelope: EnvelopeWithParties) {
    const contentHashMatches = sha256(envelope.content) === envelope.contentHash;

    const rebuilt = buildCertificate(envelope, envelope.Signatures);
    const rebuiltHash = sha256(JSON.stringify(rebuilt));
    const certificateHashMatches =
      envelope.certificateHash !== null && envelope.certificateHash === rebuiltHash;

    return {
      certificate: envelope.certificate ?? null,
      certificateHash: envelope.certificateHash ?? null,
      valid: envelope.certificate !== null && contentHashMatches && certificateHashMatches,
      checks: { contentHashMatches, certificateHashMatches },
    };
  }

  // -------------------------------------------------------------------------
  // Public token API
  // -------------------------------------------------------------------------

  /**
   * Resolve a capability token. Unknown and malformed tokens take the same
   * path: hash, miss, identical 404. The hash comparison is what makes the
   * lookup safe against a stolen database dump.
   */
  private async resolveToken(token: string): Promise<SignatureWithEnvelope> {
    const tokenHash = sha256(token);
    const signature = await prisma.leaseSignature.findUnique({
      where: { tokenHash },
      include: SIGNATURE_INCLUDE,
    });

    if (!signature) {
      throw new LeaseSigningError(
        404,
        'TOKEN_NOT_FOUND',
        'This signing link is invalid or has expired.'
      );
    }

    return signature;
  }

  /**
   * Resolve + gate a public request. Expiry is checked before envelope status
   * so a stale link reports "expired" rather than leaking that it was voided
   * later; the envelope is flipped to EXPIRED lazily here.
   */
  private async requireSignableSignature(token: string): Promise<SignatureWithEnvelope> {
    const signature = await this.resolveToken(token);
    const envelope = signature.Envelope;
    const now = Date.now();

    if (signature.tokenExpiresAt && signature.tokenExpiresAt.getTime() <= now) {
      await this.expireIfSent(envelope);
      throw new LeaseSigningError(410, 'TOKEN_EXPIRED', 'This signing link has expired.');
    }

    if (envelope.expiresAt.getTime() <= now) {
      await this.expireIfSent(envelope);
      throw new LeaseSigningError(410, 'ENVELOPE_EXPIRED', 'This signing envelope has expired.');
    }

    if (envelope.status !== 'SENT') {
      throw new LeaseSigningError(
        409,
        'ENVELOPE_NOT_SIGNABLE',
        `This envelope is ${envelope.status.toLowerCase()} and can no longer be signed.`
      );
    }

    return signature;
  }

  /**
   * Read gate for GET/view. A completed envelope stays readable by the signer
   * until the link expires so they can keep a copy of what they signed; every
   * state-changing call still goes through requireSignableSignature. Expiry is
   * evaluated before status so a stale link reports expired, not completed.
   */
  private async requireReadableSignature(token: string): Promise<SignatureWithEnvelope> {
    const signature = await this.resolveToken(token);
    const envelope = signature.Envelope;
    const now = Date.now();

    if (signature.tokenExpiresAt && signature.tokenExpiresAt.getTime() <= now) {
      await this.expireIfSent(envelope);
      throw new LeaseSigningError(410, 'TOKEN_EXPIRED', 'This signing link has expired.');
    }

    if (envelope.status === 'SENT' && envelope.expiresAt.getTime() <= now) {
      await this.expireIfSent(envelope);
      throw new LeaseSigningError(410, 'ENVELOPE_EXPIRED', 'This signing envelope has expired.');
    }

    if (envelope.status !== 'SENT' && envelope.status !== 'COMPLETED') {
      throw new LeaseSigningError(
        409,
        'ENVELOPE_NOT_SIGNABLE',
        `This envelope is ${envelope.status.toLowerCase()} and can no longer be signed.`
      );
    }

    return signature;
  }

  async getPublicEnvelope(token: string) {
    const signature = await this.requireReadableSignature(token);
    return publicPayload(signature.Envelope, signature);
  }

  /** Records the first view only; repeated views are idempotent. */
  async viewPublicEnvelope(token: string, meta: { ipAddress?: string; userAgent?: string }) {
    const signature = await this.requireReadableSignature(token);
    const envelope = signature.Envelope;

    if (signature.status === 'INVITED') {
      const viewedAt = new Date();
      const updated = await prisma.leaseSignature.update({
        where: { id: signature.id },
        data: { status: 'VIEWED', viewedAt },
      });

      await writeAudit({
        action: 'ESIGN_ENVELOPE_VIEWED',
        envelopeId: envelope.id,
        userId: envelope.Lease.tenantId,
        details: { role: signature.role, ipAddress: meta.ipAddress ?? null },
      });

      return publicPayload(envelope, { ...signature, status: updated.status });
    }

    return publicPayload(envelope, signature);
  }

  async signPublicEnvelope(
    token: string,
    input: { typedName?: unknown; consent?: unknown },
    meta: { ipAddress?: string; userAgent?: string }
  ) {
    const signature = await this.requireSignableSignature(token);
    const envelope = signature.Envelope;

    // Replay is refused before validating consent so a second click always gets
    // the real reason (already signed), not a misleading consent error.
    if (signature.status === 'SIGNED') {
      throw new LeaseSigningError(
        409,
        'ALREADY_SIGNED',
        'This document has already been signed.'
      );
    }
    if (signature.status === 'DECLINED') {
      throw new LeaseSigningError(
        409,
        'SIGNATURE_DECLINED',
        'You already declined this document.'
      );
    }

    requireConsent(input.consent);
    const typedName = requireTypedName(input.typedName, signature.signerName);

    const { completed } = await this.applySignature({
      envelopeId: envelope.id,
      signatureId: signature.id,
      signerId: envelope.Lease.tenantId,
      typedName,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    await writeAudit({
      action: 'ESIGN_ENVELOPE_SIGNED',
      envelopeId: envelope.id,
      userId: envelope.Lease.tenantId,
      details: { role: 'TENANT', completed, ipAddress: meta.ipAddress ?? null },
    });
    if (completed) {
      await this.writeCompletedAudit(envelope.id, envelope.Lease.tenantId);
    }

    return publicPayload((await this.resolveToken(token)).Envelope, {
      role: signature.role,
      status: 'SIGNED',
      signerName: signature.signerName,
    });
  }

  async declinePublicEnvelope(
    token: string,
    input: { reason?: unknown; ipAddress?: string; userAgent?: string }
  ) {
    const signature = await this.requireSignableSignature(token);
    const envelope = signature.Envelope;

    if (signature.status === 'SIGNED') {
      throw new LeaseSigningError(
        409,
        'ALREADY_SIGNED',
        'A signed envelope cannot be declined.'
      );
    }
    if (signature.status === 'DECLINED') {
      throw new LeaseSigningError(
        409,
        'SIGNATURE_DECLINED',
        'This document was already declined.'
      );
    }

    const reason =
      typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : null;
    const declinedAt = new Date();

    await prisma.$transaction([
      prisma.leaseSignature.update({
        where: { id: signature.id },
        data: { status: 'DECLINED', declinedAt, declineReason: reason },
      }),
      prisma.leaseSigningEnvelope.update({
        where: { id: envelope.id },
        data: { status: 'DECLINED', declinedAt },
      }),
    ]);

    await writeAudit({
      action: 'ESIGN_ENVELOPE_DECLINED',
      envelopeId: envelope.id,
      userId: envelope.Lease.tenantId,
      details: { role: signature.role, reason, ipAddress: input.ipAddress ?? null },
    });

    return { envelopeId: envelope.id, status: 'DECLINED', declinedAt };
  }

  // -------------------------------------------------------------------------
  // Signature application (shared by tenant-token and landlord routes)
  // -------------------------------------------------------------------------

  /**
   * Verify and persist one signature, then finalize the envelope if this was
   * the last one. Everything that decides "may this row be signed" happens
   * inside the transaction against freshly-read rows, because the envelope may
   * have been voided, declined, or completed by another request since the
   * caller loaded it.
   */
  private async applySignature(input: {
    envelopeId: string;
    signatureId: string;
    signerId: string;
    typedName: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<{ completed: boolean }> {
    return prisma.$transaction(async (tx) => {
      const envelope = await tx.leaseSigningEnvelope.findUnique({
        where: { id: input.envelopeId },
        include: {
          Signatures: true,
          Lease: { include: { Rental: true, User: true } },
        },
      });

      if (!envelope) {
        throw new LeaseSigningError(404, 'ENVELOPE_NOT_FOUND', 'Signing envelope not found.');
      }

      // Tamper evidence: the content that would be signed must still be the
      // content that was hashed at send time. Without this, an attacker with
      // database access could rewrite the rent and collect a "valid" signature.
      if (sha256(envelope.content) !== envelope.contentHash) {
        throw new LeaseSigningError(
          409,
          'ENVELOPE_TAMPERED',
          'The document content no longer matches its recorded hash.'
        );
      }

      if (envelope.status !== 'SENT') {
        throw new LeaseSigningError(
          409,
          'ENVELOPE_NOT_SIGNABLE',
          `This envelope is ${envelope.status.toLowerCase()} and cannot be signed.`
        );
      }

      const signature = envelope.Signatures.find((row) => row.id === input.signatureId);
      if (!signature) {
        throw new LeaseSigningError(404, 'ENVELOPE_NOT_FOUND', 'Signature not found.');
      }
      if (signature.status === 'SIGNED') {
        throw new LeaseSigningError(
          409,
          'ALREADY_SIGNED',
          'This signature has already been recorded.'
        );
      }
      if (signature.status === 'DECLINED') {
        throw new LeaseSigningError(409, 'SIGNATURE_DECLINED', 'This signature was declined.');
      }

      const signedAt = new Date();
      await tx.leaseSignature.update({
        where: { id: signature.id },
        data: {
          status: 'SIGNED',
          signerId: input.signerId,
          typedName: input.typedName,
          signedAt,
          consentAcceptedAt: signedAt,
          consentVersion: CONSENT_VERSION,
          ipAddress: input.ipAddress,
          userAgent: input.userAgent,
          contentHashAtSigning: envelope.contentHash,
        },
      });

      const signatures = await tx.leaseSignature.findMany({
        where: { envelopeId: envelope.id },
      });
      const allSigned = signatures.every((row) => row.status === 'SIGNED');
      if (!allSigned) {
        return { completed: false };
      }

      const completedAt = signedAt;
      const certificate = buildCertificate(envelope, signatures);
      const certificateHash = sha256(JSON.stringify(certificate));

      await tx.leaseSigningEnvelope.update({
        where: { id: envelope.id },
        data: {
          status: 'COMPLETED',
          completedAt,
          certificate: certificate as unknown as Prisma.InputJsonValue,
          certificateHash,
        },
      });

      // Only now is the lease actually signed. Creation must never pre-date it;
      // lease.status is deliberately untouched (signing is not activation).
      await tx.lease.update({
        where: { id: envelope.leaseId },
        data: { signedDate: completedAt },
      });

      return { completed: true };
    });
  }

  private async writeCompletedAudit(envelopeId: string, userId: string): Promise<void> {
    await writeAudit({
      action: 'ESIGN_ENVELOPE_COMPLETED',
      envelopeId,
      userId,
      details: {},
    });
  }
}

export const leaseSigningService = new LeaseSigningService();
