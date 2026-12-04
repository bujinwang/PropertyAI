import http from 'http';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import request from 'supertest';

// setup.ts (setupFilesAfterEnv) mocks ../services/audit.service for every suite.
// This suite exercises the REAL append-only behaviour and asserts directly on
// prisma rows, so the mock must be removed for this file. ts-jest hoists this
// call above the imports below.
jest.unmock('../services/audit.service');

import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';

/**
 * Audit trail API — correlation trails and append-only corrections.
 *
 * WHAT THIS PINS
 * --------------
 *  1. Every audit endpoint is authenticated (401 without a bearer token).
 *  2. GET /api/audit/correlation/:correlationId returns only that chain, oldest
 *     first, regardless of insertion order.
 *  3. A correction is ADMIN-only (403 for other roles).
 *  4. A blank reason is rejected with 400 and writes nothing.
 *  5. An unknown target entry is a 404.
 *  6. A valid correction appends a new AUDIT_CORRECTION row that copies
 *     correlationId/entityType/entityId and points back at the original, while
 *     the original row is left byte-for-byte unchanged.
 */

let server: http.Server;

const CORRELATION_A = 'corr-audit-trail-test';
const CORRELATION_B = 'corr-audit-trail-other';

describe('Audit trail API (correlation + corrections)', () => {
  let adminToken: string;
  let tenantToken: string;
  let adminUser: any;
  let tenantUser: any;
  let oldest: any;
  let middle: any;
  let newest: any;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    const hashedPassword = await bcrypt.hash('password123', 10);

    adminUser = await prisma.user.create({
      data: {
        email: 'audit-admin@example.com',
        password: hashedPassword,
        role: 'ADMIN',
        firstName: 'Audit',
        lastName: 'Admin',
      },
    });

    tenantUser = await prisma.user.create({
      data: {
        email: 'audit-tenant@example.com',
        password: hashedPassword,
        role: 'TENANT',
        firstName: 'Audit',
        lastName: 'Tenant',
      },
    });

    // Signed directly: avoids the login throttle and bcrypt cost.
    adminToken = jwt.sign(
      { id: adminUser.id, role: adminUser.role },
      process.env.JWT_SECRET as string,
      { expiresIn: '1h' }
    );
    tenantToken = jwt.sign(
      { id: tenantUser.id, role: tenantUser.role },
      process.env.JWT_SECRET as string,
      { expiresIn: '1h' }
    );
  });

  beforeEach(async () => {
    await prisma.auditEntry.deleteMany();

    const base = new Date('2026-01-01T10:00:00.000Z');

    // Inserted out of chronological order (middle, newest, oldest) so the
    // ordering asserted below can only come from the query, not insertion order.
    middle = await prisma.auditEntry.create({
      data: {
        userId: adminUser.id,
        action: 'SCREENING_DECISION',
        actionType: 'SCREENING_DECISION',
        entityType: 'ScreeningReport',
        entityId: 'report-1',
        correlationId: CORRELATION_A,
        details: { step: 2 },
        timestamp: new Date(base.getTime() + 2000),
      },
    });

    newest = await prisma.auditEntry.create({
      data: {
        userId: adminUser.id,
        action: 'ADVERSE_ACTION',
        actionType: 'ADVERSE_ACTION',
        entityType: 'ScreeningReport',
        entityId: 'report-1',
        correlationId: CORRELATION_A,
        details: { step: 3 },
        timestamp: new Date(base.getTime() + 4000),
      },
    });

    oldest = await prisma.auditEntry.create({
      data: {
        userId: adminUser.id,
        action: 'SCREENING_REQUEST',
        actionType: 'SCREENING_REQUEST',
        entityType: 'ScreeningReport',
        entityId: 'report-1',
        correlationId: CORRELATION_A,
        details: { step: 1, income: 50000 },
        timestamp: base,
      },
    });

    await prisma.auditEntry.create({
      data: {
        action: 'UNRELATED_ACTION',
        entityType: 'ScreeningReport',
        entityId: 'report-2',
        correlationId: CORRELATION_B,
        details: { step: 1 },
        timestamp: new Date(base.getTime() + 1000),
      },
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('returns 401 for anonymous requests to both new endpoints', async () => {
    const getRes = await request(server).get(
      `/api/audit/correlation/${CORRELATION_A}`
    );
    expect(getRes.status).toBe(401);

    const postRes = await request(server)
      .post(`/api/audit/entries/${oldest.id}/correction`)
      .send({ reason: 'anonymous attempt' });
    expect(postRes.status).toBe(401);

    // Nothing was written by either request.
    const count = await prisma.auditEntry.count({
      where: { action: 'AUDIT_CORRECTION' },
    });
    expect(count).toBe(0);
  });

  it('returns the correlation chain oldest-first and excludes other chains', async () => {
    const res = await request(server)
      .get(`/api/audit/correlation/${CORRELATION_A}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);

    const entries = res.body.data as Array<{ id: string; correlationId: string }>;
    expect(entries.map((entry) => entry.id)).toEqual([
      oldest.id,
      middle.id,
      newest.id,
    ]);
    expect(entries.every((entry) => entry.correlationId === CORRELATION_A)).toBe(
      true
    );
    expect(entries.some((entry) => entry.correlationId === CORRELATION_B)).toBe(
      false
    );
  });

  it('rejects a non-admin correction with 403 and writes nothing', async () => {
    const res = await request(server)
      .post(`/api/audit/entries/${oldest.id}/correction`)
      .set('Authorization', `Bearer ${tenantToken}`)
      .send({ reason: 'tenant attempt' });

    expect(res.status).toBe(403);
    expect(await prisma.auditEntry.count({ where: { action: 'AUDIT_CORRECTION' } })).toBe(0);
  });

  it('rejects a blank reason with 400 and writes nothing', async () => {
    const res = await request(server)
      .post(`/api/audit/entries/${oldest.id}/correction`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: '   ' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(await prisma.auditEntry.count({ where: { action: 'AUDIT_CORRECTION' } })).toBe(0);
  });

  it('returns 404 for an unknown target entry', async () => {
    const res = await request(server)
      .post('/api/audit/entries/does-not-exist/correction')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'correcting a ghost' });

    expect(res.status).toBe(404);
    expect(await prisma.auditEntry.count({ where: { action: 'AUDIT_CORRECTION' } })).toBe(0);
  });

  it('appends a correction without mutating the original entry', async () => {
    const originalBefore = await prisma.auditEntry.findUnique({
      where: { id: oldest.id },
    });
    expect(originalBefore).not.toBeNull();

    const res = await request(server)
      .post(`/api/audit/entries/${oldest.id}/correction`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        reason: '  Corrected income figure  ',
        correctedFields: { income: 52000 },
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);

    const created = res.body.data;
    expect(created.id).not.toBe(oldest.id);
    expect(created.action).toBe('AUDIT_CORRECTION');
    expect(created.actionType).toBe('CORRECTION');
    expect(created.correlationId).toBe(CORRELATION_A);
    expect(created.entityType).toBe('ScreeningReport');
    expect(created.entityId).toBe('report-1');
    expect(created.userId).toBe(adminUser.id);
    expect(created.details).toEqual({
      correctsEntryId: oldest.id,
      reason: 'Corrected income figure',
      correctedFields: { income: 52000 },
    });

    // The original row is byte-for-byte unchanged (there is no updatedAt column
    // on AuditEntry: append-only means the whole row must be identical).
    const originalAfter = await prisma.auditEntry.findUnique({
      where: { id: oldest.id },
    });
    expect(originalAfter).toEqual(originalBefore);

    // Exactly one correction row exists, and it is now part of the chain.
    const corrections = await prisma.auditEntry.findMany({
      where: { correlationId: CORRELATION_A, action: 'AUDIT_CORRECTION' },
    });
    expect(corrections).toHaveLength(1);
    expect(corrections[0].details).toEqual({
      correctsEntryId: oldest.id,
      reason: 'Corrected income figure',
      correctedFields: { income: 52000 },
    });

    const trail = await request(server)
      .get(`/api/audit/correlation/${CORRELATION_A}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(trail.body.data).toHaveLength(4);
    expect(trail.body.data[3].action).toBe('AUDIT_CORRECTION');
  });
});
