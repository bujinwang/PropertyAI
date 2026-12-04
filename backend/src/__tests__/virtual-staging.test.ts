import { promises as fs } from 'fs';
import path from 'path';
import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import { setStagingProviderForTests } from '../services/stagingProvider';
import type { StagingProvider } from '../services/stagingProvider';

const STAGING_OUTPUT_DIR = path.join(__dirname, '..', '..', 'uploads', 'staging');

const FAKE_PROVIDER_KEY = 'AIzaFAKE_KEY_SHOULD_NOT_LEAK';

function bearer(token: string): { Authorization: string } {
  return { Authorization: 'Bearer ' + token };
}

// Minimal PNG header: signature + IHDR with explicit 1200x800 dimensions.
// outputImageFormat() reads the real bytes, so a declared image/png with these
// bytes exercises the same path a real Gemini image would take.
const STAGED_PNG = (() => {
  const buffer = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(1200, 16);
  buffer.writeUInt32BE(800, 20);
  return buffer;
})();

describe('Virtual staging', () => {
  let managerA: any;
  let managerB: any;
  let tokenA: string;
  let tokenB: string;

  let rentalA: any;
  let rentalB: any;
  let rentalC: any;

  let imageOldest: any;
  let imageFeatured: any;
  let imageNewest: any;
  let rentalBImage: any;

  const originalGeminiKey = process.env.GEMINI_API_KEY;

  const stageUrl = (rentalId: string): string => '/api/ai/listings/' + rentalId + '/staging';

  beforeAll(async () => {
    await resetDatabase(prisma);
    const hashedPassword = await bcrypt.hash('password123', 10);

    managerA = await prisma.user.create({
      data: {
        email: 'staging-manager-a@example.com',
        password: hashedPassword,
        role: 'PROPERTY_MANAGER',
        firstName: 'Staging',
        lastName: 'ManagerA',
      },
    });
    managerB = await prisma.user.create({
      data: {
        email: 'staging-manager-b@example.com',
        password: hashedPassword,
        role: 'PROPERTY_MANAGER',
        firstName: 'Staging',
        lastName: 'ManagerB',
      },
    });

    tokenA = jwt.sign({ id: managerA.id, role: managerA.role }, process.env.JWT_SECRET as string, {
      expiresIn: '1h',
    });
    tokenB = jwt.sign({ id: managerB.id, role: managerB.role }, process.env.JWT_SECRET as string, {
      expiresIn: '1h',
    });

    rentalA = await prisma.rental.create({
      data: {
        title: 'Staging Rental A',
        address: '1 Stage Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        propertyType: 'APARTMENT',
        rent: 1800,
        slug: 'staging-rental-a',
        managerId: managerA.id,
        ownerId: managerA.id,
        createdById: managerA.id,
      },
    });
    rentalB = await prisma.rental.create({
      data: {
        title: 'Staging Rental B',
        address: '2 Stage Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        propertyType: 'APARTMENT',
        rent: 1900,
        slug: 'staging-rental-b',
        managerId: managerB.id,
        ownerId: managerB.id,
        createdById: managerB.id,
      },
    });
    // Same manager as A but deliberately photo-less: exercises 409 without
    // tripping the cross-tenant 403 path.
    rentalC = await prisma.rental.create({
      data: {
        title: 'Staging Rental C',
        address: '3 Stage Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        propertyType: 'APARTMENT',
        rent: 2000,
        slug: 'staging-rental-c',
        managerId: managerA.id,
        ownerId: managerA.id,
        createdById: managerA.id,
      },
    });

    imageOldest = await prisma.rentalImage.create({
      data: {
        rentalId: rentalA.id,
        filename: 'oldest.jpg',
        originalFilename: 'oldest.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        url: '/uploads/oldest.jpg',
        isFeatured: false,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
    });
    imageFeatured = await prisma.rentalImage.create({
      data: {
        rentalId: rentalA.id,
        filename: 'featured.jpg',
        originalFilename: 'featured.jpg',
        mimetype: 'image/jpeg',
        size: 2048,
        url: '/uploads/featured.jpg',
        isFeatured: true,
        createdAt: new Date('2026-02-01T00:00:00Z'),
      },
    });
    imageNewest = await prisma.rentalImage.create({
      data: {
        rentalId: rentalA.id,
        filename: 'newest.jpg',
        originalFilename: 'newest.jpg',
        mimetype: 'image/jpeg',
        size: 4096,
        url: '/uploads/newest.jpg',
        isFeatured: false,
        createdAt: new Date('2026-03-01T00:00:00Z'),
      },
    });
    rentalBImage = await prisma.rentalImage.create({
      data: {
        rentalId: rentalB.id,
        filename: 'other.jpg',
        originalFilename: 'other.jpg',
        mimetype: 'image/jpeg',
        size: 512,
        url: '/uploads/other.jpg',
      },
    });
  });

  beforeEach(() => {
    setStagingProviderForTests(null);
  });

  afterAll(async () => {
    setStagingProviderForTests(null);
    if (originalGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    }

    // The suite writes real files under backend/uploads/staging; remove them.
    try {
      const entries = await fs.readdir(STAGING_OUTPUT_DIR);
      await Promise.all(entries.map((entry) => fs.rm(path.join(STAGING_OUTPUT_DIR, entry), { force: true })));
      await fs.rmdir(STAGING_OUTPUT_DIR).catch(() => undefined);
    } catch {
      // Directory never existed: nothing to clean.
    }

    await resetDatabase(prisma);
    await prisma.$disconnect();
  });

  it('returns 401 when unauthenticated', async () => {
    const response = await request(app).get(stageUrl(rentalA.id) + '/sources');
    expect(response.status).toBe(401);
  });

  it('lists rental images featured first then oldest', async () => {
    const response = await request(app)
      .get(stageUrl(rentalA.id) + '/sources')
      .set(bearer(tokenA));

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.items.map((item: any) => item.id)).toEqual([
      imageFeatured.id,
      imageOldest.id,
      imageNewest.id,
    ]);
    expect(response.body.data.items[0]).toEqual({
      id: imageFeatured.id,
      url: '/uploads/featured.jpg',
      isFeatured: true,
      createdAt: expect.any(String),
    });
  });

  it('rejects a manager from another rental', async () => {
    const response = await request(app)
      .post(stageUrl(rentalA.id))
      .set(bearer(tokenB))
      .send({ roomType: 'LIVING_ROOM', style: 'MODERN' });

    expect(response.status).toBe(403);
    expect(response.body.success).toBe(false);
  });

  it('returns 404 for an unknown rental', async () => {
    const response = await request(app)
      .get('/api/ai/listings/rental-does-not-exist/staging/sources')
      .set(bearer(tokenA));

    expect(response.status).toBe(404);
  });

  it('rejects a source image from another rental and a rental with no photos', async () => {
    const crossTenant = await request(app)
      .post(stageUrl(rentalA.id))
      .set(bearer(tokenA))
      .send({ sourceImageId: rentalBImage.id, roomType: 'LIVING_ROOM', style: 'MODERN' });

    expect(crossTenant.status).toBe(404);
    expect(crossTenant.body.error.code).toBe('SOURCE_IMAGE_NOT_FOUND');

    const noPhotos = await request(app)
      .post(stageUrl(rentalC.id))
      .set(bearer(tokenA))
      .send({ roomType: 'LIVING_ROOM', style: 'MODERN' });

    expect(noPhotos.status).toBe(409);
    expect(noPhotos.body.error.code).toBe('NO_SOURCE_IMAGE');
  });

  it('validates room, style and note length before doing any work', async () => {
    const invalidRoom = await request(app)
      .post(stageUrl(rentalA.id))
      .set(bearer(tokenA))
      .send({ roomType: 'GARAGE_PARTY', style: 'MODERN' });
    expect(invalidRoom.status).toBe(400);
    expect(invalidRoom.body.error.code).toBe('INVALID_ROOM');

    const invalidStyle = await request(app)
      .post(stageUrl(rentalA.id))
      .set(bearer(tokenA))
      .send({ roomType: 'LIVING_ROOM', style: 'ART_DECO' });
    expect(invalidStyle.status).toBe(400);
    expect(invalidStyle.body.error.code).toBe('INVALID_STYLE');

    const notesTooLong = await request(app)
      .post(stageUrl(rentalA.id))
      .set(bearer(tokenA))
      .send({ roomType: 'LIVING_ROOM', style: 'MODERN', notes: 'x'.repeat(401) });
    expect(notesTooLong.status).toBe(400);
    expect(notesTooLong.body.error.code).toBe('NOTES_TOO_LONG');
  });

  it('blocks fair-housing steering and persists an auditable BLOCKED row', async () => {
    const response = await request(app)
      .post(stageUrl(rentalA.id))
      .set(bearer(tokenA))
      .send({
        roomType: 'LIVING_ROOM',
        style: 'MODERN',
        notes: 'A bright space perfect for young families with kids.',
      });

    expect(response.status).toBe(422);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('FAIR_HOUSING_VIOLATION');
    expect(response.body.error.violations.length).toBeGreaterThan(0);
    expect(response.body.error.violations[0]).toEqual({
      ruleId: expect.any(String),
      severity: expect.stringMatching(/^(HIGH|MEDIUM)$/),
      excerpt: expect.any(String),
    });

    const blocked = await prisma.virtualStagedImage.findFirst({
      where: { rentalId: rentalA.id, status: 'BLOCKED', blockReason: 'FAIR_HOUSING_VIOLATION' },
      orderBy: { createdAt: 'desc' },
    });
    expect(blocked).not.toBeNull();
    expect(blocked!.requestNotes).toContain('young families');

    const audit = await prisma.auditEntry.findFirst({
      where: { entityId: blocked!.id, action: 'VIRTUAL_STAGING_BLOCKED' },
    });
    expect(audit).not.toBeNull();
    expect(audit!.complianceType).toBe('FAIR_HOUSING');
  });

  it('blocks structural claims that staging must not invent', async () => {
    const response = await request(app)
      .post(stageUrl(rentalA.id))
      .set(bearer(tokenA))
      .send({
        roomType: 'LIVING_ROOM',
        style: 'SCANDINAVIAN',
        notes: 'Show off the hardwood floors and a fireplace.',
      });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('STRUCTURAL_CLAIM');
    const ruleIds = response.body.error.violations.map((violation: any) => violation.ruleId);
    expect(ruleIds).toContain('HARDWOOD_FLOORS');
    expect(ruleIds).toContain('FIREPLACE');

    const blocked = await prisma.virtualStagedImage.findFirst({
      where: { rentalId: rentalA.id, status: 'BLOCKED', blockReason: 'STRUCTURAL_CLAIM' },
    });
    expect(blocked).not.toBeNull();
  });

  it('returns 503 and leaves no PENDING row when the provider is unconfigured', async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;

    try {
      const response = await request(app)
        .post(stageUrl(rentalA.id))
        .set(bearer(tokenA))
        .send({ roomType: 'BEDROOM', style: 'MINIMAL' });

      expect(response.status).toBe(503);
      expect(response.body.error).toEqual({
        code: 'STAGING_PROVIDER_NOT_CONFIGURED',
        message: 'Virtual staging is not configured for this deployment.',
      });
      expect(JSON.stringify(response.body)).not.toContain('GEMINI_API_KEY');
    } finally {
      if (savedKey !== undefined) process.env.GEMINI_API_KEY = savedKey;
    }

    const pending = await prisma.virtualStagedImage.count({
      where: { rentalId: rentalA.id, status: 'PENDING' },
    });
    expect(pending).toBe(0);

    const blocked = await prisma.virtualStagedImage.findFirst({
      where: {
        rentalId: rentalA.id,
        status: 'BLOCKED',
        blockReason: 'PROVIDER_NOT_CONFIGURED',
      },
    });
    expect(blocked).not.toBeNull();
  });

  it('stores a COMPLETED staging with a disclosure label and no prompt internals', async () => {
    const generate = jest.fn().mockResolvedValue({
      buffer: STAGED_PNG,
      mimeType: 'image/png',
      width: 1200,
      height: 800,
    });
    const fakeProvider: StagingProvider = {
      name: 'fake-staging',
      model: 'fake-staging-1',
      generate,
    };
    setStagingProviderForTests(fakeProvider);

    const response = await request(app)
      .post(stageUrl(rentalA.id))
      .set(bearer(tokenA))
      .send({
        sourceImageId: imageOldest.id,
        roomType: 'LIVING_ROOM',
        style: 'MODERN',
        notes: 'Add a light grey sofa and a plant.',
      });

    expect(response.status).toBe(201);
    expect(response.body.success).toBe(true);
    const staging = response.body.data.staging;
    expect(Object.keys(staging).sort()).toEqual([
      'completedAt',
      'createdAt',
      'disclosureLabel',
      'disclosureRequired',
      'id',
      'model',
      'outputMimeType',
      'outputUrl',
      'provider',
      'roomType',
      'status',
      'style',
    ]);
    expect(staging.status).toBe('COMPLETED');
    expect(staging.disclosureLabel).toBe('Virtually staged');
    expect(staging.disclosureRequired).toBe(true);
    expect(staging.roomType).toBe('LIVING_ROOM');
    expect(staging.style).toBe('MODERN');
    expect(staging.provider).toBe('fake-staging');
    expect(staging.model).toBe('fake-staging-1');
    expect(staging.outputUrl).toBe('/uploads/staging/' + staging.id + '.png');
    expect(staging.outputMimeType).toBe('image/png');
    expect(staging.completedAt).not.toBeNull();

    const promptInternals = JSON.stringify(response.body);
    expect(promptInternals).not.toContain('Add furniture');
    expect(promptInternals).not.toContain('light grey sofa');
    expect(promptInternals).not.toContain(FAKE_PROVIDER_KEY);

    expect(generate).toHaveBeenCalledTimes(1);
    const providerInput = generate.mock.calls[0][0];
    expect(providerInput.sourceImageUrl).toBe('/uploads/oldest.jpg');
    expect(providerInput.prompt).toContain('Photorealistic interior photograph.');
    expect(providerInput.prompt).toContain('Designer notes: Add a light grey sofa and a plant.');

    const file = path.join(STAGING_OUTPUT_DIR, staging.id + '.png');
    const stat = await fs.stat(file);
    expect(stat.size).toBe(STAGED_PNG.length);

    const row = await prisma.virtualStagedImage.findUnique({ where: { id: staging.id } });
    expect(row!.status).toBe('COMPLETED');
    expect(row!.outputWidth).toBe(1200);
    expect(row!.outputHeight).toBe(800);
    expect(row!.promptHash).toHaveLength(64);
    expect(row!.outputUrl).toBe(staging.outputUrl);

    const audit = await prisma.auditEntry.findFirst({
      where: { entityId: staging.id, action: 'VIRTUAL_STAGING_COMPLETED' },
    });
    expect(audit).not.toBeNull();
  });

  it('returns a generic 502 and never leaks the provider message or key', async () => {
    const fakeProvider: StagingProvider = {
      name: 'fake-staging',
      model: 'fake-staging-1',
      generate: jest.fn().mockRejectedValue(new Error('upstream rejected key ' + FAKE_PROVIDER_KEY)),
    };
    setStagingProviderForTests(fakeProvider);

    const response = await request(app)
      .post(stageUrl(rentalA.id))
      .set(bearer(tokenA))
      .send({ roomType: 'KITCHEN', style: 'INDUSTRIAL' });

    expect(response.status).toBe(502);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: 'STAGING_PROVIDER_FAILED',
        message: 'Virtual staging is unavailable right now.',
      },
    });
    expect(JSON.stringify(response.body)).not.toContain(FAKE_PROVIDER_KEY);
    expect(JSON.stringify(response.body)).not.toContain('upstream rejected');

    const failed = await prisma.virtualStagedImage.findFirst({
      where: { rentalId: rentalA.id, status: 'FAILED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(failed).not.toBeNull();
    expect(failed!.errorMessage).not.toContain(FAKE_PROVIDER_KEY);
    expect(failed!.errorMessage).not.toContain('upstream rejected');

    const audit = await prisma.auditEntry.findFirst({
      where: { entityId: failed!.id, action: 'VIRTUAL_STAGING_FAILED' },
    });
    expect(audit).not.toBeNull();
    expect(audit!.severity).toBe('WARNING');
  });

  it('returns an unsupported provider format as a sanitized 502, not a 500', async () => {
    const fakeProvider: StagingProvider = {
      name: 'fake-staging',
      model: 'fake-staging-1',
      // A 200 with bytes that are neither PNG nor JPEG: the provider answered,
      // so this is an upstream failure and must not read as an internal bug.
      generate: jest.fn().mockResolvedValue({
        buffer: Buffer.from('not an image at all'),
        mimeType: 'image/gif',
      }),
    };
    setStagingProviderForTests(fakeProvider);

    const response = await request(app)
      .post(stageUrl(rentalA.id))
      .set(bearer(tokenA))
      .send({ roomType: 'BEDROOM', style: 'MINIMAL' });

    expect(response.status).toBe(502);
    expect(response.body.error.code).toBe('STAGING_PROVIDER_FAILED');
    expect(JSON.stringify(response.body)).not.toContain('not an image');

    const failed = await prisma.virtualStagedImage.findFirst({
      where: { rentalId: rentalA.id, status: 'FAILED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(failed).not.toBeNull();
    expect(failed!.errorMessage).toMatch(/unsupported image format/i);
  });

  it('lists prior renders newest first and keeps the disclosure on each row', async () => {
    const older = await prisma.virtualStagedImage.create({
      data: {
        rentalId: rentalA.id,
        sourceImageId: imageOldest.id,
        sourceImageUrl: imageOldest.url,
        roomType: 'KITCHEN',
        style: 'MODERN',
        promptText: 'prompt',
        promptHash: 'a'.repeat(64),
        provider: 'fake-staging',
        model: 'fake-staging-1',
        status: 'BLOCKED',
        blockReason: 'STRUCTURAL_CLAIM',
        requestedById: managerA.id,
        createdAt: new Date('2026-01-01T10:00:00.000Z'),
      },
    });
    const newer = await prisma.virtualStagedImage.create({
      data: {
        rentalId: rentalA.id,
        sourceImageId: imageOldest.id,
        sourceImageUrl: imageOldest.url,
        roomType: 'BEDROOM',
        style: 'SCANDINAVIAN',
        promptText: 'prompt',
        promptHash: 'b'.repeat(64),
        provider: 'fake-staging',
        model: 'fake-staging-1',
        status: 'COMPLETED',
        outputUrl: '/uploads/staging/example.png',
        outputMimeType: 'image/png',
        requestedById: managerA.id,
        createdAt: new Date('2026-01-02T10:00:00.000Z'),
      },
    });

    const response = await request(app).get(stageUrl(rentalA.id)).set(bearer(tokenA));

    expect(response.status).toBe(200);
    const items = response.body.data.items as Array<{ id: string; disclosureLabel: string }>;
    const ids = items.map((item) => item.id);
    expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));
    expect(items[0].disclosureLabel).toBe('Virtually staged');
    expect(JSON.stringify(response.body)).not.toContain('promptHash');

    const forbidden = await request(app).get(stageUrl(rentalA.id)).set(bearer(tokenB));
    expect(forbidden.status).toBe(403);
  });
});
