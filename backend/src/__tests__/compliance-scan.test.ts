import http from 'http';
import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';

/**
 * Listing compliance scans — HTTP-level behaviour.
 *
 * WHAT THIS PINS
 * --------------
 *  1. The scan/flag endpoints are authenticated (401 without a bearer token).
 *  2. A listing containing "no children" is FAILED, returns the issue with its
 *     rule code, and raises exactly one OPEN FairHousingFlag.
 *  3. Legitimate "no smoking" / "no pets" copy is not a flag; a clean listing
 *     PASSES with no flags.
 *  4. Resolving a flag stamps RESOLVED + resolvedById and appends an immutable
 *     AuditEntry with ComplianceType ADA (not the mocked audit service).
 *  5. Scan and flag lists are newest-first and the flag list honours ?status=.
 */

let server: http.Server;

describe('Listing compliance scans (fair housing / ADA)', () => {
  let adminToken: string;
  let adminUser: any;
  let dirtyRental: any;
  let cleanRental: any;
  let dirtyScan: any;
  let cleanScan: any;
  let familialFlag: any;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    const hashedPassword = await bcrypt.hash('password123', 10);
    adminUser = await prisma.user.create({
      data: {
        email: 'ada-scan-admin@example.com',
        password: hashedPassword,
        role: 'ADMIN',
        firstName: 'Ada',
        lastName: 'Scanner',
      },
    });

    // JWT signed directly: independent of the login throttle and bcrypt cost.
    adminToken = jwt.sign({ id: adminUser.id, role: adminUser.role }, process.env.JWT_SECRET as string, {
      expiresIn: '1h',
    });

    const baseRental = {
      address: '1 Compliance Way',
      city: 'Springfield',
      state: 'IL',
      zipCode: '62701',
      propertyType: 'APARTMENT' as const,
      rent: 1500,
      managerId: adminUser.id,
      ownerId: adminUser.id,
      createdById: adminUser.id,
    };

    dirtyRental = await prisma.rental.create({
      data: {
        ...baseRental,
        title: 'Sunny 2BR Apartment',
        description: 'Sunny two-bedroom with a balcony. No children allowed. No smoking. No pets.',
        slug: 'ada-scan-dirty-' + Date.now(),
      },
    });

    cleanRental = await prisma.rental.create({
      data: {
        ...baseRental,
        title: 'Quiet 1BR Apartment',
        description: 'Quiet one-bedroom with laundry. No smoking. No pets.',
        leaseTerms: '12 month lease',
        slug: 'ada-scan-clean-' + Date.now(),
      },
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects anonymous access to the scan endpoints', async () => {
    const res = await request(app)
      .post('/api/compliance/scans')
      .send({ rentalId: dirtyRental.id });

    expect(res.status).toBe(401);
  });

  it('fails a listing that excludes children and returns the issue', async () => {
    const res = await request(app)
      .post('/api/compliance/scans')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ rentalId: dirtyRental.id, scanType: 'LISTING_TEXT' });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('FAILED');
    expect(res.body.data.rentalId).toBe(dirtyRental.id);
    expect(res.body.data.scannedById).toBe(adminUser.id);

    const issues = res.body.data.issues.issues;
    expect(Array.isArray(issues)).toBe(true);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe('FAMILIAL_STATUS_EXCLUSION');
    expect(issues[0].severity).toBe('HIGH');
    expect(issues[0].field).toBe('description');
    // "no pets" / "no smoking" must not add extra issues.
    expect(issues[0].excerpt.toLowerCase()).toContain('no children');

    dirtyScan = res.body.data;

    const storedFlags = await prisma.fairHousingFlag.findMany({ where: { rentalId: dirtyRental.id } });
    expect(storedFlags).toHaveLength(1);
    expect(storedFlags[0].flagType).toBe('FAMILIAL_STATUS_EXCLUSION');
    expect(storedFlags[0].status).toBe('OPEN');

    const scanAudit = await prisma.auditEntry.findFirst({
      where: { action: 'COMPLIANCE_SCAN_RUN', entityId: dirtyScan.id },
    });
    expect(scanAudit).not.toBeNull();
    expect(scanAudit?.complianceType).toBe('ADA');
  });

  it('raises the fair-housing flag through the list endpoint', async () => {
    const res = await request(app)
      .get('/api/compliance/flags/' + dirtyRental.id)
      .set('Authorization', 'Bearer ' + adminToken)
      .query({ status: 'OPEN' });

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].status).toBe('OPEN');
    expect(res.body.data[0].severity).toBe('HIGH');
    familialFlag = res.body.data[0];
  });

  it('passes a clean listing and raises no flags for "no smoking" / "no pets"', async () => {
    const res = await request(app)
      .post('/api/compliance/scans')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ rentalId: cleanRental.id });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('PASSED');
    expect(res.body.data.issues.issues).toEqual([]);
    cleanScan = res.body.data;

    const flags = await prisma.fairHousingFlag.count({ where: { rentalId: cleanRental.id } });
    expect(flags).toBe(0);
  });

  it('resolves a flag, stamps the resolver, and writes an ADA audit entry', async () => {
    const res = await request(app)
      .post('/api/compliance/flags/' + familialFlag.id + '/resolve')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ note: 'Removed the exclusionary phrase from the listing.' });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('RESOLVED');
    expect(res.body.data.resolvedById).toBe(adminUser.id);
    expect(res.body.data.resolvedAt).toBeTruthy();

    const stored = await prisma.fairHousingFlag.findUnique({ where: { id: familialFlag.id } });
    expect(stored?.status).toBe('RESOLVED');
    expect(stored?.resolvedById).toBe(adminUser.id);

    const audit = await prisma.auditEntry.findFirst({
      where: { action: 'FAIR_HOUSING_FLAG_RESOLVED', entityId: familialFlag.id },
    });
    expect(audit).not.toBeNull();
    expect(audit?.complianceType).toBe('ADA');
    expect((audit?.details as any)?.note).toContain('Removed the exclusionary phrase');
  });

  it('returns 404 when resolving an unknown flag', async () => {
    const res = await request(app)
      .post('/api/compliance/flags/does-not-exist/resolve')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({});

    expect(res.status).toBe(404);
  });

  it('lists scans newest first', async () => {
    // Ensure the cuid-based ordering key differs from the first scan.
    await new Promise((resolve) => setTimeout(resolve, 5));

    const second = await request(app)
      .post('/api/compliance/scans')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ rentalId: dirtyRental.id });
    expect(second.status).toBe(201);

    const res = await request(app)
      .get('/api/compliance/scans/' + dirtyRental.id)
      .set('Authorization', 'Bearer ' + adminToken);

    expect(res.status).toBe(200);
    expect(res.body.data.map((s: any) => s.id)).toEqual([second.body.data.id, dirtyScan.id]);

    // The rescan also raised a second (OPEN) flag for the same copy issue.
    const open = await request(app)
      .get('/api/compliance/flags/' + dirtyRental.id)
      .set('Authorization', 'Bearer ' + adminToken)
      .query({ status: 'OPEN' });
    expect(open.status).toBe(200);
    expect(open.body.data).toHaveLength(1);
    expect(open.body.data[0].id).not.toBe(familialFlag.id);

    const resolved = await request(app)
      .get('/api/compliance/flags/' + dirtyRental.id)
      .set('Authorization', 'Bearer ' + adminToken)
      .query({ status: 'RESOLVED' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data).toHaveLength(1);
    expect(resolved.body.data[0].id).toBe(familialFlag.id);
  });

  it('does not return scans for a different rental', async () => {
    const res = await request(app)
      .get('/api/compliance/scans/' + cleanRental.id)
      .set('Authorization', 'Bearer ' + adminToken);

    expect(res.status).toBe(200);
    expect(res.body.data.map((s: any) => s.id)).toEqual([cleanScan.id]);
  });

  it('rejects an invalid flag status filter', async () => {
    const res = await request(app)
      .get('/api/compliance/flags/' + dirtyRental.id)
      .set('Authorization', 'Bearer ' + adminToken)
      .query({ status: 'NOT_A_STATUS' });

    expect(res.status).toBe(400);
  });

  it('404s when scanning an unknown rental', async () => {
    const res = await request(app)
      .post('/api/compliance/scans')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ rentalId: 'does-not-exist' });

    expect(res.status).toBe(404);
  });
});
