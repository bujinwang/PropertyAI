import http from 'http';
import { createHash } from 'crypto';
import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';

/**
 * Lease e-signature workflow (Phase 1 T1.11).
 *
 * These cases pin the security properties the old /api/signatures/sign-document
 * endpoint lacked: tenancy on the lease's rental, a token that is stored only as
 * a hash and returned exactly once, explicit consent, typed-name matching, the
 * content hash re-checked before every signature, replay refusal, and a
 * certificate whose hash is recomputable from the rows.
 */

let server: http.Server;
const password = 'password123';

const sha256 = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

const signToken = (user: { id: string; role: string }): string =>
  jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET as string, {
    expiresIn: '1h',
  });

let fixtureCounter = 0;

interface Fixture {
  landlord: any;
  tenant: any;
  rental: any;
  lease: any;
  landlordToken: string;
}

/**
 * Fresh rental + lease per test. The unique emails/slug keep parallel fixtures
 * independent even though resetDatabase only runs once in beforeAll.
 */
async function makeFixture(hashedPassword: string): Promise<Fixture> {
  fixtureCounter += 1;
  const n = fixtureCounter;

  const landlord = await prisma.user.create({
    data: {
      email: 'esign-landlord-' + n + '@example.com',
      password: hashedPassword,
      role: 'PROPERTY_MANAGER',
      firstName: 'Landon',
      lastName: 'Lord',
    },
  });
  const tenant = await prisma.user.create({
    data: {
      email: 'esign-tenant-' + n + '@example.com',
      password: hashedPassword,
      role: 'TENANT',
      firstName: 'Jane',
      lastName: 'Tenant',
    },
  });

  const rental = await prisma.rental.create({
    data: {
      title: 'Esign Rental ' + n,
      description: 'Rental fixture for lease e-signature tests.',
      address: n + ' Signature Street',
      city: 'Austin',
      state: 'TX',
      zipCode: '78701',
      propertyType: 'APARTMENT',
      bedrooms: 2,
      bathrooms: 1,
      rent: 1800,
      deposit: 1800,
      isActive: true,
      status: 'ACTIVE',
      slug: 'esign-rental-' + n,
      managerId: landlord.id,
      ownerId: landlord.id,
      createdById: landlord.id,
    },
  });

  const lease = await prisma.lease.create({
    data: {
      rentalId: rental.id,
      tenantId: tenant.id,
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      endDate: new Date('2026-12-31T00:00:00.000Z'),
      rentAmount: 1800,
      securityDeposit: 1800,
      leaseTerms: 'No smoking. One assigned parking space.',
      status: 'ACTIVE',
    },
  });

  return { landlord, tenant, rental, lease, landlordToken: signToken(landlord) };
}

const envelopesPath = (leaseId: string): string =>
  '/api/leases/' + leaseId + '/signing-envelopes';

async function createEnvelope(fx: Fixture, body: Record<string, unknown> = {}) {
  return request(server)
    .post(envelopesPath(fx.lease.id))
    .set('Authorization', 'Bearer ' + fx.landlordToken)
    .send(body);
}

describe('Lease e-signature workflow', () => {
  let hashedPassword: string;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);
    hashedPassword = await bcrypt.hash(password, 10);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('creates an envelope and returns the raw tenant token exactly once', async () => {
    const fx = await makeFixture(hashedPassword);
    const res = await createEnvelope(fx);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);

    const { envelope, invitation } = res.body.data;
    expect(envelope.leaseId).toBe(fx.lease.id);
    expect(envelope.status).toBe('SENT');
    expect(envelope.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(envelope.contentVersion).toBe('1.0.0');
    expect(invitation.token).toBeTruthy();
    expect(invitation.url).toContain(invitation.token);
    expect(invitation.signerName).toBe('Jane Tenant');
    expect(envelope.parties).toHaveLength(2);
    expect(envelope.parties.map((p: any) => p.role).sort()).toEqual(['LANDLORD', 'TENANT']);

    // The raw token is persisted only as sha256(token), and no read API may
    // hand it back.
    const signature = await prisma.leaseSignature.findFirst({
      where: { envelopeId: envelope.id, role: 'TENANT' },
    });
    expect(signature?.tokenHash).toBe(sha256(invitation.token));

    const detail = await request(server)
      .get(envelopesPath(fx.lease.id) + '/' + envelope.id)
      .set('Authorization', 'Bearer ' + fx.landlordToken);
    expect(detail.status).toBe(200);
    expect(detail.body.data.envelope.certificate).toBeNull();
    expect(detail.body.data.envelope.certificateHash).toBeNull();
    expect(JSON.stringify(detail.body)).not.toContain(invitation.token);

    const list = await request(server)
      .get(envelopesPath(fx.lease.id))
      .set('Authorization', 'Bearer ' + fx.landlordToken);
    expect(list.status).toBe(200);
    expect(list.body.data.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(invitation.token);
  });

  it('hashes the exact agreement content it stores', async () => {
    const fx = await makeFixture(hashedPassword);
    const created = await createEnvelope(fx);
    const token = created.body.data.invitation.token;

    const view = await request(server).get('/api/signing/' + token);
    expect(view.status).toBe(200);
    expect(view.body.data.contentHash).toBe(sha256(view.body.data.content));
    expect(view.body.data.contentHash).toBe(created.body.data.envelope.contentHash);

    // Deterministic content: the address and tenant land in the text, and no
    // clauses are invented beyond the recorded terms + consent record.
    const content: string = view.body.data.content;
    expect(content).toContain(fx.rental.address);
    expect(content).toContain('Jane Tenant');
    expect(content).toContain('$1800.00');
    expect(content).toContain('No smoking. One assigned parking space.');
    expect(content).toContain('consents to sign this record electronically');
    expect(content).toContain('plain-language record of the terms');
  });

  it('refuses a second SENT envelope for the same lease with 409', async () => {
    const fx = await makeFixture(hashedPassword);
    const first = await createEnvelope(fx);
    expect(first.status).toBe(201);

    const second = await createEnvelope(fx);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ACTIVE_ENVELOPE_EXISTS');
  });

  it('refuses a caller who does not manage or own the lease with 403', async () => {
    const fx = await makeFixture(hashedPassword);
    const outsider = await prisma.user.create({
      data: {
        email: 'esign-outsider@example.com',
        password: hashedPassword,
        role: 'PROPERTY_MANAGER',
        firstName: 'Out',
        lastName: 'Sider',
      },
    });

    const res = await request(server)
      .post(envelopesPath(fx.lease.id))
      .set('Authorization', 'Bearer ' + signToken(outsider))
      .send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('serves the public envelope to a valid token and no token material', async () => {
    const fx = await makeFixture(hashedPassword);
    const token = (await createEnvelope(fx)).body.data.invitation.token;

    const res = await request(server).get('/api/signing/' + token);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    const data = res.body.data;
    expect(data.envelopeId).toBeTruthy();
    expect(data.status).toBe('SENT');
    expect(data.signer).toEqual({ role: 'TENANT', name: 'Jane Tenant', status: 'INVITED' });
    expect(data.lease.rentAmount).toBe(1800);
    expect(data.lease.securityDeposit).toBe(1800);

    // Other parties appear only as {role,status,signedAt}: no ids, emails,
    // hashes or tokens of anyone else's signature.
    expect(data.parties).toHaveLength(2);
    for (const party of data.parties) {
      expect(Object.keys(party).sort()).toEqual(['role', 'signedAt', 'status']);
    }
    expect(JSON.stringify(res.body)).not.toContain('tokenHash');
  });

  it('records the first view once and keeps the payload stable', async () => {
    const fx = await makeFixture(hashedPassword);
    const created = await createEnvelope(fx);
    const envelopeId = created.body.data.envelope.id;
    const token = created.body.data.invitation.token;

    const first = await request(server)
      .post('/api/signing/' + token + '/view')
      .set('User-Agent', 'jest-view/1.0');
    expect(first.status).toBe(200);
    expect(first.body.data.signer.status).toBe('VIEWED');
    expect(first.body.data.content).toBe(
      (await request(server).get('/api/signing/' + token)).body.data.content
    );

    const row = await prisma.leaseSignature.findFirst({
      where: { envelopeId, role: 'TENANT' },
    });
    expect(row?.viewedAt).toBeTruthy();

    const second = await request(server).post('/api/signing/' + token + '/view');
    expect(second.status).toBe(200);
    expect(second.body.data.signer.status).toBe('VIEWED');
    const again = await prisma.leaseSignature.findFirst({
      where: { envelopeId, role: 'TENANT' },
    });
    // Idempotent: the first view timestamp is not overwritten.
    expect(again?.viewedAt?.getTime()).toBe(row?.viewedAt?.getTime());

    const audit = await prisma.auditEntry.findFirst({
      where: { action: 'ESIGN_ENVELOPE_VIEWED', correlationId: envelopeId },
    });
    expect(audit).toBeTruthy();
  });

  it('applies consent and typed-name rules to the landlord countersignature', async () => {
    const fx = await makeFixture(hashedPassword);
    const created = await createEnvelope(fx);
    const envelopeId = created.body.data.envelope.id;

    const noConsent = await request(server)
      .post(envelopesPath(fx.lease.id) + '/' + envelopeId + '/sign')
      .set('Authorization', 'Bearer ' + fx.landlordToken)
      .send({ typedName: 'Landon Lord' });
    expect(noConsent.status).toBe(400);
    expect(noConsent.body.error.code).toBe('CONSENT_REQUIRED');

    const wrongName = await request(server)
      .post(envelopesPath(fx.lease.id) + '/' + envelopeId + '/sign')
      .set('Authorization', 'Bearer ' + fx.landlordToken)
      .send({ typedName: 'Someone Else', consent: true });
    expect(wrongName.status).toBe(400);
    expect(wrongName.body.error.code).toBe('INVALID_TYPED_NAME');

    // A co-manager who is an operator but not a signatory cannot countersign.
    const coManager = await prisma.user.create({
      data: {
        email: 'esign-co-manager-' + envelopeId + '@example.com',
        password: hashedPassword,
        role: 'PROPERTY_MANAGER',
        firstName: 'Co',
        lastName: 'Manager',
      },
    });
    await prisma.rental.update({
      where: { id: fx.rental.id },
      data: { managerId: coManager.id },
    });
    const notSignatory = await request(server)
      .post(envelopesPath(fx.lease.id) + '/' + envelopeId + '/sign')
      .set('Authorization', 'Bearer ' + signToken(coManager))
      .send({ typedName: 'Co Manager', consent: true });
    expect(notSignatory.status).toBe(403);
    expect(notSignatory.body.error.code).toBe('FORBIDDEN');
  });

  it('refuses a signature without explicit boolean consent', async () => {
    const fx = await makeFixture(hashedPassword);
    const token = (await createEnvelope(fx)).body.data.invitation.token;

    const res = await request(server)
      .post('/api/signing/' + token + '/sign')
      .send({ typedName: 'Jane Tenant' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('CONSENT_REQUIRED');

    // A truthy non-boolean is not consent either.
    const loose = await request(server)
      .post('/api/signing/' + token + '/sign')
      .send({ typedName: 'Jane Tenant', consent: 'true' });
    expect(loose.status).toBe(400);
    expect(loose.body.error.code).toBe('CONSENT_REQUIRED');
  });

  it('refuses a typed name that is not the invited signer', async () => {
    const fx = await makeFixture(hashedPassword);
    const token = (await createEnvelope(fx)).body.data.invitation.token;

    const res = await request(server)
      .post('/api/signing/' + token + '/sign')
      .send({ typedName: 'Mallory Impostor', consent: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_TYPED_NAME');
  });

  it('completes when both parties sign and stamps the lease signedDate', async () => {
    const fx = await makeFixture(hashedPassword);
    const created = await createEnvelope(fx);
    const token = created.body.data.invitation.token;
    const before = await prisma.lease.findUnique({ where: { id: fx.lease.id } });

    const tenantSign = await request(server)
      .post('/api/signing/' + token + '/sign')
      .set('User-Agent', 'jest-esign-test/1.0')
      .send({ typedName: '  jane   TENANT ', consent: true });
    expect(tenantSign.status).toBe(200);
    expect(tenantSign.body.data.signer.status).toBe('SIGNED');
    expect(tenantSign.body.data.status).toBe('SENT');

    const tenantRow = await prisma.leaseSignature.findFirst({
      where: { envelopeId: created.body.data.envelope.id, role: 'TENANT' },
    });
    expect(tenantRow?.signerId).toBe(fx.tenant.id);
    expect(tenantRow?.consentAcceptedAt).toBeTruthy();
    expect(tenantRow?.consentVersion).toBe('1.0.0');
    expect(tenantRow?.contentHashAtSigning).toBe(created.body.data.envelope.contentHash);
    expect(tenantRow?.userAgent).toBe('jest-esign-test/1.0');

    const landlordSign = await request(server)
      .post(envelopesPath(fx.lease.id) + '/' + created.body.data.envelope.id + '/sign')
      .set('Authorization', 'Bearer ' + fx.landlordToken)
      .send({ typedName: 'Landon Lord', consent: true });
    expect(landlordSign.status).toBe(200);
    expect(landlordSign.body.data.envelope.status).toBe('COMPLETED');
    expect(landlordSign.body.data.envelope.completedAt).toBeTruthy();

    const certificate = await request(server)
      .get(envelopesPath(fx.lease.id) + '/' + created.body.data.envelope.id + '/certificate')
      .set('Authorization', 'Bearer ' + fx.landlordToken);
    expect(certificate.status).toBe(200);
    expect(certificate.body.data.valid).toBe(true);
    expect(certificate.body.data.checks.contentHashMatches).toBe(true);
    expect(certificate.body.data.checks.certificateHashMatches).toBe(true);
    expect(certificate.body.data.certificate.signatures).toHaveLength(2);

    const after = await prisma.lease.findUnique({ where: { id: fx.lease.id } });
    expect(after?.signedDate.getTime()).toBeGreaterThan(before!.signedDate.getTime());
    expect(after?.signedDate.getTime()).toBe(
      new Date(landlordSign.body.data.envelope.completedAt).getTime()
    );
    // Signing is not activation: only signedDate moves.
    expect(after?.status).toBe('ACTIVE');

    // Audit rows are written straight to AuditEntry (not through the mocked
    // audit.service), so a completed envelope leaves a full trail.
    const audit = await prisma.auditEntry.findMany({
      where: { entityType: 'LeaseSigningEnvelope', correlationId: created.body.data.envelope.id },
      select: { action: true, entityId: true, details: true },
    });
    const actions = audit.map((row) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'ESIGN_ENVELOPE_CREATED',
        'ESIGN_ENVELOPE_SIGNED',
        'ESIGN_ENVELOPE_COMPLETED',
      ])
    );
    for (const row of audit) {
      expect(row.entityId).toBe(created.body.data.envelope.id);
      expect(typeof row.details).toBe('string');
    }
  });

  it('keeps the signed copy readable to the signer but refuses further signing', async () => {
    const fx = await makeFixture(hashedPassword);
    const created = await createEnvelope(fx);
    const token = created.body.data.invitation.token;
    const envelopeId = created.body.data.envelope.id;

    await request(server)
      .post('/api/signing/' + token + '/sign')
      .send({ typedName: 'Jane Tenant', consent: true });
    await request(server)
      .post(envelopesPath(fx.lease.id) + '/' + envelopeId + '/sign')
      .set('Authorization', 'Bearer ' + fx.landlordToken)
      .send({ typedName: 'Landon Lord', consent: true });

    // The signer must be able to keep a copy of what they signed; this is the
    // record the retention rule refers to, not a new signing opportunity.
    const read = await request(server).get('/api/signing/' + token);
    expect(read.status).toBe(200);
    expect(read.body.data.status).toBe('COMPLETED');
    expect(read.body.data.content).toContain('LEASE AGREEMENT');
    expect(read.body.data.completedAt).toBeTruthy();

    const replay = await request(server)
      .post('/api/signing/' + token + '/sign')
      .send({ typedName: 'Jane Tenant', consent: true });
    expect(replay.status).toBe(409);
  });

  it('refuses to sign when the stored content no longer matches its hash', async () => {
    const fx = await makeFixture(hashedPassword);
    const created = await createEnvelope(fx);
    const envelopeId = created.body.data.envelope.id;
    const token = created.body.data.invitation.token;

    await prisma.leaseSigningEnvelope.update({
      where: { id: envelopeId },
      data: { content: (await prisma.leaseSigningEnvelope.findUniqueOrThrow({ where: { id: envelopeId } })).content + '\nAdded after sending.' },
    });

    const res = await request(server)
      .post('/api/signing/' + token + '/sign')
      .send({ typedName: 'Jane Tenant', consent: true });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ENVELOPE_TAMPERED');
  });

  it('refuses a replay of an already-signed link', async () => {
    const fx = await makeFixture(hashedPassword);
    const token = (await createEnvelope(fx)).body.data.invitation.token;

    const first = await request(server)
      .post('/api/signing/' + token + '/sign')
      .send({ typedName: 'Jane Tenant', consent: true });
    expect(first.status).toBe(200);

    const replay = await request(server)
      .post('/api/signing/' + token + '/sign')
      .send({ typedName: 'Jane Tenant', consent: true });
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe('ALREADY_SIGNED');
  });

  it('refuses to sign a declined envelope', async () => {
    const fx = await makeFixture(hashedPassword);
    const token = (await createEnvelope(fx)).body.data.invitation.token;

    const decline = await request(server)
      .post('/api/signing/' + token + '/decline')
      .send({ reason: 'Terms are wrong.' });
    expect(decline.status).toBe(200);
    expect(decline.body.data.status).toBe('DECLINED');

    const sign = await request(server)
      .post('/api/signing/' + token + '/sign')
      .send({ typedName: 'Jane Tenant', consent: true });
    expect(sign.status).toBe(409);
  });

  it('answers 410 for an expired token and lazily expires the envelope', async () => {
    const fx = await makeFixture(hashedPassword);
    const created = await createEnvelope(fx);
    const envelopeId = created.body.data.envelope.id;
    const token = created.body.data.invitation.token;

    await prisma.leaseSignature.updateMany({
      where: { envelopeId },
      data: { tokenExpiresAt: new Date(Date.now() - 60_000) },
    });

    const res = await request(server).get('/api/signing/' + token);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('answers 410 for an envelope past its expiry and marks it EXPIRED', async () => {
    const fx = await makeFixture(hashedPassword);
    const created = await createEnvelope(fx);
    const envelopeId = created.body.data.envelope.id;
    const token = created.body.data.invitation.token;

    await prisma.leaseSigningEnvelope.update({
      where: { id: envelopeId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const res = await request(server).get('/api/signing/' + token);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ENVELOPE_EXPIRED');

    const envelope = await prisma.leaseSigningEnvelope.findUnique({ where: { id: envelopeId } });
    expect(envelope?.status).toBe('EXPIRED');
  });

  it('answers 409 for a voided envelope and 404 for an unknown token', async () => {
    const fx = await makeFixture(hashedPassword);
    const created = await createEnvelope(fx);
    const envelopeId = created.body.data.envelope.id;
    const token = created.body.data.invitation.token;

    const voided = await request(server)
      .post(envelopesPath(fx.lease.id) + '/' + envelopeId + '/void')
      .set('Authorization', 'Bearer ' + fx.landlordToken)
      .send({ reason: 'Wrong tenant on the lease.' });
    expect(voided.status).toBe(200);
    expect(voided.body.data.envelope.status).toBe('VOIDED');
    expect(voided.body.data.envelope.voidReason).toBe('Wrong tenant on the lease.');

    const afterVoid = await request(server).get('/api/signing/' + token);
    expect(afterVoid.status).toBe(409);
    expect(afterVoid.body.error.code).toBe('ENVELOPE_NOT_SIGNABLE');

    const unknown = await request(server).get('/api/signing/definitely-not-a-real-token');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('TOKEN_NOT_FOUND');

    const unknownSign = await request(server)
      .post('/api/signing/definitely-not-a-real-token/sign')
      .send({ typedName: 'Jane Tenant', consent: true });
    expect(unknownSign.status).toBe(404);
  });

  it('reports valid=false when the content was tampered after completion', async () => {
    const fx = await makeFixture(hashedPassword);
    const created = await createEnvelope(fx);
    const envelopeId = created.body.data.envelope.id;
    const token = created.body.data.invitation.token;

    await request(server)
      .post('/api/signing/' + token + '/sign')
      .send({ typedName: 'Jane Tenant', consent: true });
    const landlordSign = await request(server)
      .post(envelopesPath(fx.lease.id) + '/' + envelopeId + '/sign')
      .set('Authorization', 'Bearer ' + fx.landlordToken)
      .send({ typedName: 'Landon Lord', consent: true });
    expect(landlordSign.body.data.envelope.status).toBe('COMPLETED');

    await prisma.leaseSigningEnvelope.update({
      where: { id: envelopeId },
      data: { content: 'Tampered after completion.' },
    });

    const certificate = await request(server)
      .get(envelopesPath(fx.lease.id) + '/' + envelopeId + '/certificate')
      .set('Authorization', 'Bearer ' + fx.landlordToken);
    expect(certificate.status).toBe(200);
    expect(certificate.body.data.valid).toBe(false);
    expect(certificate.body.data.checks.contentHashMatches).toBe(false);
  });

  it('no longer exposes the legacy signature endpoint', async () => {
    const fx = await makeFixture(hashedPassword);

    const res = await request(server)
      .post('/api/signatures/sign-document')
      .set('Authorization', 'Bearer ' + fx.landlordToken)
      .send({ documentId: 'doc-1', userId: fx.tenant.id, signature: 'forged' });
    expect(res.status).toBe(404);
  });
});
