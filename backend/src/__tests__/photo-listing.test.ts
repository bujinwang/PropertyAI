import http from 'http';
import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import {
  PhotoFactExtraction,
  PhotoFactProvider,
  PhotoFactProviderError,
  PhotoFactProviderNotConfiguredError,
  isAllowedRemoteImageUrl,
  setPhotoFactProviderForTests,
} from '../services/photoFactProvider';

type FakeProvider = PhotoFactProvider & { extract: jest.Mock };

const analyzeEndpoint = (rentalId: string, imageId: number | string): string =>
  '/api/ai/listings/' + rentalId + '/photos/' + imageId + '/analyze';

const listEndpoint = (rentalId: string): string =>
  '/api/ai/listings/' + rentalId + '/photos/analyses';

const applyEndpoint = (rentalId: string, analysisId: string): string =>
  '/api/ai/listings/' + rentalId + '/photos/analyses/' + analysisId + '/apply';

const KITCHEN_EXTRACTION = (): PhotoFactExtraction => ({
  roomType: 'KITCHEN',
  condition: 'good',
  lighting: 'NATURAL',
  observations: [
    { label: 'Stainless steel refrigerator', category: 'APPLIANCE', confidence: 0.94 },
    { label: 'Granite countertops', category: 'FEATURE', confidence: 0.9 },
    { label: 'Hardwood floors', category: 'FEATURE', confidence: 0.88 },
  ],
});

describe('Photo-to-listing fact extraction', () => {
  let server: http.Server;

  let manager: any;
  let outsider: any;
  let admin: any;
  let managerToken: string;
  let outsiderToken: string;
  let adminToken: string;

  let rental: any;
  let otherRental: any;
  let image: any;
  let otherImage: any;

  const provider = {
    name: 'gemini',
    model: 'gemini-2.5-flash',
    extract: jest.fn(),
  } as FakeProvider;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    const hashedPassword = await bcrypt.hash('password123', 10);

    manager = await prisma.user.create({
      data: {
        email: 'photo-manager@example.com',
        password: hashedPassword,
        role: 'PROPERTY_MANAGER',
        firstName: 'Photo',
        lastName: 'Manager',
      },
    });

    outsider = await prisma.user.create({
      data: {
        email: 'photo-outsider@example.com',
        password: hashedPassword,
        role: 'PROPERTY_MANAGER',
        firstName: 'Photo',
        lastName: 'Outsider',
      },
    });

    admin = await prisma.user.create({
      data: {
        email: 'photo-admin@example.com',
        password: hashedPassword,
        role: 'ADMIN',
        firstName: 'Photo',
        lastName: 'Admin',
      },
    });

    // Signed directly so the tests do not depend on the login throttle.
    const sign = (user: any): string =>
      jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET as string, {
        expiresIn: '1h',
      });

    managerToken = sign(manager);
    outsiderToken = sign(outsider);
    adminToken = sign(admin);

    rental = await prisma.rental.create({
      data: {
        title: 'Photo Fact Unit',
        address: '30 Photo Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78703',
        propertyType: 'APARTMENT',
        rent: 1750,
        deposit: 1750,
        bedrooms: 2,
        bathrooms: 1,
        size: 900,
        amenities: ['Parking'],
        slug: 'photo-fact-unit',
        managerId: manager.id,
        ownerId: manager.id,
        createdById: manager.id,
      },
    });

    otherRental = await prisma.rental.create({
      data: {
        title: 'Someone Else Unit',
        address: '40 Other Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78704',
        propertyType: 'APARTMENT',
        rent: 1500,
        slug: 'someone-else-unit',
        managerId: outsider.id,
        ownerId: outsider.id,
        createdById: outsider.id,
      },
    });

    image = await prisma.rentalImage.create({
      data: {
        rentalId: rental.id,
        filename: 'test.jpg',
        originalFilename: 'test.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        url: '/uploads/test.jpg',
      },
    });

    otherImage = await prisma.rentalImage.create({
      data: {
        rentalId: otherRental.id,
        filename: 'other.jpg',
        originalFilename: 'other.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        url: '/uploads/other.jpg',
      },
    });
  });

  afterAll(async () => {
    setPhotoFactProviderForTests(null);
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(async () => {
    provider.extract.mockReset();
    setPhotoFactProviderForTests(provider);
    // Each test starts from a clean provenance ledger and fixture rental.
    await prisma.photoListingAnalysis.deleteMany({});
    await prisma.appliance.deleteMany({ where: { rentalId: rental.id } });
    await prisma.rental.update({
      where: { id: rental.id },
      data: { amenities: ['Parking'] },
    });
  });

  it('401s an anonymous analyze request', async () => {
    const res = await request(app).post(analyzeEndpoint(rental.id, image.id));

    expect(res.status).toBe(401);
    expect(provider.extract).not.toHaveBeenCalled();
  });

  it('403s a manager who does not operate the rental', async () => {
    const res = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + outsiderToken);

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/do not have access/i);
    expect(provider.extract).not.toHaveBeenCalled();
  });

  it('403s an outsider on both the history and apply routes', async () => {
    const history = await request(app)
      .get(listEndpoint(rental.id))
      .set('Authorization', 'Bearer ' + outsiderToken);
    expect(history.status).toBe(403);

    const applied = await request(app)
      .post(applyEndpoint(rental.id, 'analysis-from-another-operator'))
      .set('Authorization', 'Bearer ' + outsiderToken)
      .send({ amenities: ['Hardwood floors'] });
    expect(applied.status).toBe(403);
  });

  it('404s an image that belongs to another rental or does not exist', async () => {
    const foreign = await request(app)
      .post(analyzeEndpoint(rental.id, otherImage.id))
      .set('Authorization', 'Bearer ' + managerToken);

    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe('IMAGE_NOT_FOUND');

    const missing = await request(app)
      .post(analyzeEndpoint(rental.id, 999999))
      .set('Authorization', 'Bearer ' + managerToken);

    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('IMAGE_NOT_FOUND');
    expect(provider.extract).not.toHaveBeenCalled();
  });

  it('400s an image id that is not a positive integer', async () => {
    const notNumeric = await request(app)
      .post(analyzeEndpoint(rental.id, 'not-a-number'))
      .set('Authorization', 'Bearer ' + managerToken);

    expect(notNumeric.status).toBe(400);
    expect(notNumeric.body.error.code).toBe('INVALID_INPUT');

    const zero = await request(app)
      .post(analyzeEndpoint(rental.id, '0'))
      .set('Authorization', 'Bearer ' + managerToken);

    expect(zero.status).toBe(400);
    expect(zero.body.error.code).toBe('INVALID_INPUT');
    expect(provider.extract).not.toHaveBeenCalled();
  });

  it('503s and persists a BLOCKED row when the provider is not configured', async () => {
    provider.extract.mockRejectedValue(new PhotoFactProviderNotConfiguredError());

    const res = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + managerToken);

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('PHOTO_ANALYSIS_NOT_CONFIGURED');

    const row = await prisma.photoListingAnalysis.findFirst({
      where: { rentalId: rental.id, imageId: image.id },
    });
    expect(row).not.toBeNull();
    expect(row!.status).toBe('BLOCKED');
    expect(row!.blockReason).toBe('PROVIDER_NOT_CONFIGURED');
    expect(row!.errorMessage).toBe('PROVIDER_NOT_CONFIGURED');
  });

  it('200s a visible-feature extraction with proposals, disclosure fields and an audit row', async () => {
    provider.extract.mockResolvedValue(KITCHEN_EXTRACTION());

    const res = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + managerToken);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    const analysis = res.body.data.analysis;
    expect(analysis.roomType).toBe('KITCHEN');
    expect(analysis.condition).toBe('GOOD');
    expect(analysis.lighting).toBe('NATURAL');
    expect(analysis.status).toBe('COMPLETED');
    expect(analysis.observations).toHaveLength(3);
    expect(analysis.proposedAmenities).toEqual(
      expect.arrayContaining(['Hardwood floors', 'Granite countertops'])
    );
    expect(analysis.proposedAppliances).toEqual(expect.arrayContaining(['Refrigerator']));
    expect(analysis.disclosureLabel).toBe('AI-extracted from photo');
    expect(analysis.disclosureRequired).toBe(true);
    expect(res.body.data.image).toEqual({ id: image.id, url: '/uploads/test.jpg' });

    // Material facts never come back from a photo.
    expect(analysis).not.toHaveProperty('bedrooms');
    expect(analysis).not.toHaveProperty('bathrooms');
    expect(analysis).not.toHaveProperty('squareFootage');
    expect(analysis).not.toHaveProperty('promptHash');
    expect(analysis).not.toHaveProperty('requestedById');
    expect(JSON.stringify(analysis)).not.toMatch(/bedroom|bathroom|sq\.?\s*ft/i);

    const audit = await prisma.auditEntry.findFirst({
      where: { action: 'PHOTO_FACTS_EXTRACTED', entityId: String(image.id) },
    });
    expect(audit).not.toBeNull();
    expect(audit!.actionType).toBe('AI_PHOTO_ANALYSIS');
    expect(audit!.entityType).toBe('RentalImage');
    expect(audit!.complianceType).toBe('FAIR_HOUSING');
    expect(audit!.correlationId).toBe(rental.id);
    const details = audit!.details as any;
    expect(details.analysisId).toBe(analysis.id);
    expect(details.observationCount).toBe(3);
  });

  it('drops numeric bedroom claims and records an UNSUPPORTED_FACT warning', async () => {
    provider.extract.mockResolvedValue({
      roomType: 'BEDROOM',
      condition: 'FAIR',
      lighting: 'DIM',
      observations: [
        { label: '3 bedrooms', category: 'ROOM', confidence: 0.9 },
        { label: 'Balcony', category: 'FEATURE', confidence: 0.7 },
      ],
    });

    const res = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + managerToken);

    expect(res.status).toBe(200);
    const analysis = res.body.data.analysis;
    expect(analysis.observations).toHaveLength(1);
    expect(analysis.observations[0].label).toBe('Balcony');
    expect(analysis.observations.map((o: any) => o.label)).not.toContain('3 bedrooms');
    expect(analysis.warnings).toHaveLength(1);
    expect(analysis.warnings[0].code).toBe('UNSUPPORTED_FACT');
    expect(analysis.warnings[0].excerpt).toMatch(/3 bedrooms/i);
  });

  it('422s a fair-housing observation, blocks the row and persists no observations', async () => {
    provider.extract.mockResolvedValue({
      roomType: 'LIVING_ROOM',
      condition: 'GOOD',
      lighting: 'BRIGHT',
      observations: [
        { label: 'Perfect for adults only', category: 'FEATURE', confidence: 0.9 },
        { label: 'Fireplace', category: 'FEATURE', confidence: 0.8 },
      ],
    });

    const res = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + managerToken);

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('FAIR_HOUSING_VIOLATION');
    expect(Array.isArray(res.body.error.violations)).toBe(true);
    expect(res.body.error.violations[0].ruleId).toBe('FAMILIAL_STATUS_EXCLUSION');

    const row = await prisma.photoListingAnalysis.findFirst({
      where: { rentalId: rental.id, imageId: image.id },
    });
    expect(row!.status).toBe('BLOCKED');
    expect(row!.blockReason).toBe('FAIR_HOUSING_VIOLATION');
    expect(row!.observations).toBeNull();
    expect(row!.proposedAmenities).toEqual([]);
    expect(row!.appliedAt).toBeNull();
  });

  it('502s and records a FAILED row when the provider throws', async () => {
    provider.extract.mockRejectedValue(new PhotoFactProviderError('upstream exploded'));

    const res = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + managerToken);

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PHOTO_ANALYSIS_FAILED');
    expect(JSON.stringify(res.body)).not.toMatch(/upstream exploded/);

    const row = await prisma.photoListingAnalysis.findFirst({
      where: { rentalId: rental.id, imageId: image.id },
    });
    expect(row!.status).toBe('FAILED');
    expect(row!.errorMessage).toBe('PROVIDER_ERROR');
  });

  it('400s an apply request that names a fact the photo did not propose', async () => {
    provider.extract.mockResolvedValue(KITCHEN_EXTRACTION());
    const analyzed = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + managerToken);
    const analysisId = analyzed.body.data.analysis.id;

    const res = await request(app)
      .post(applyEndpoint(rental.id, analysisId))
      .set('Authorization', 'Bearer ' + managerToken)
      .send({ amenities: ['Sauna'] });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_FACTS');
    expect(res.body.error.message).toMatch(/Unknown amenity/i);
    expect(res.body.error.message).toMatch(/Allowed amenities/i);
  });

  it('applies selected facts to the rental and creates only missing appliances', async () => {
    provider.extract.mockResolvedValue(KITCHEN_EXTRACTION());
    const analyzed = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + managerToken);
    const analysisId = analyzed.body.data.analysis.id;

    const res = await request(app)
      .post(applyEndpoint(rental.id, analysisId))
      .set('Authorization', 'Bearer ' + managerToken)
      .send({ amenities: ['Hardwood floors'], appliances: ['Refrigerator'], rent: 1 });

    expect(res.status).toBe(200);
    expect(res.body.data.rentalFacts.amenities[0]).toBe('Parking');
    expect(res.body.data.rentalFacts.amenities).toContain('Hardwood floors');
    expect(res.body.data.rentalFacts.appliances).toContain('Refrigerator');
    expect(res.body.data.analysis.appliedAt).toBeTruthy();
    expect(res.body.data.analysis.appliedAmenities).toEqual(['Hardwood floors']);
    expect(res.body.data.analysis.appliedAppliances).toEqual(['Refrigerator']);

    const rentalRow = await prisma.rental.findUnique({ where: { id: rental.id } });
    expect(rentalRow!.amenities).toEqual(['Parking', 'Hardwood floors']);
    expect(rentalRow!.rent).toBe(1750); // body-supplied rent is ignored

    const appliance = await prisma.appliance.findFirst({
      where: { rentalId: rental.id, name: 'Refrigerator' },
    });
    expect(appliance).not.toBeNull();
    expect(appliance!.type).toBe('PHOTO_EXTRACTED');

    const audit = await prisma.auditEntry.findFirst({
      where: { action: 'PHOTO_FACTS_APPLIED', entityId: rental.id },
    });
    expect(audit).not.toBeNull();
    expect(audit!.entityType).toBe('Rental');
    expect(audit!.actionType).toBe('AI_PHOTO_ANALYSIS');
  });

  it('409s a second apply of the same analysis', async () => {
    provider.extract.mockResolvedValue(KITCHEN_EXTRACTION());
    const analyzed = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + managerToken);
    const analysisId = analyzed.body.data.analysis.id;

    const first = await request(app)
      .post(applyEndpoint(rental.id, analysisId))
      .set('Authorization', 'Bearer ' + managerToken)
      .send({ amenities: ['Hardwood floors'] });
    expect(first.status).toBe(200);

    const second = await request(app)
      .post(applyEndpoint(rental.id, analysisId))
      .set('Authorization', 'Bearer ' + managerToken)
      .send({ amenities: ['Granite countertops'] });

    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ALREADY_APPLIED');
  });

  it('409s at the amenity cap instead of silently dropping a selected fact', async () => {
    provider.extract.mockResolvedValue(KITCHEN_EXTRACTION());
    const analyzed = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + managerToken);
    const analysisId = analyzed.body.data.analysis.id;

    await prisma.rental.update({
      where: { id: rental.id },
      data: { amenities: Array.from({ length: 50 }, (_value, index) => 'Existing ' + index) },
    });

    const res = await request(app)
      .post(applyEndpoint(rental.id, analysisId))
      .set('Authorization', 'Bearer ' + managerToken)
      .send({ amenities: ['Hardwood floors'] });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('AMENITY_LIMIT_REACHED');
    const row = await prisma.photoListingAnalysis.findUnique({ where: { id: analysisId } });
    expect(row!.appliedAt).toBeNull();
  });

  it('lists analyses newest first and never leaks prompt or requester fields', async () => {
    const base = Date.now();
    const oldest = await prisma.photoListingAnalysis.create({
      data: {
        rentalId: rental.id,
        imageId: image.id,
        imageUrl: image.url,
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        promptHash: 'hash-oldest',
        requestedById: manager.id,
        createdAt: new Date(base - 3 * 60 * 60 * 1000),
      },
    });
    const middle = await prisma.photoListingAnalysis.create({
      data: {
        rentalId: rental.id,
        imageId: image.id,
        imageUrl: image.url,
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        promptHash: 'hash-middle',
        requestedById: manager.id,
        createdAt: new Date(base - 2 * 60 * 60 * 1000),
      },
    });
    const newest = await prisma.photoListingAnalysis.create({
      data: {
        rentalId: rental.id,
        imageId: image.id,
        imageUrl: image.url,
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        promptHash: 'hash-newest',
        requestedById: manager.id,
        createdAt: new Date(base - 60 * 60 * 1000),
      },
    });

    const res = await request(app)
      .get(listEndpoint(rental.id))
      .set('Authorization', 'Bearer ' + managerToken);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const items = res.body.data.items;
    expect(items.map((item: any) => item.id)).toEqual([newest.id, middle.id, oldest.id]);
    expect(items[0]).not.toHaveProperty('promptHash');
    expect(items[0]).not.toHaveProperty('requestedById');
    expect(items[0]).not.toHaveProperty('errorMessage');
  });

  it('allows an ADMIN to analyze', async () => {
    provider.extract.mockResolvedValue(KITCHEN_EXTRACTION());

    const res = await request(app)
      .post(analyzeEndpoint(rental.id, image.id))
      .set('Authorization', 'Bearer ' + adminToken);

    expect(res.status).toBe(200);
    expect(res.body.data.analysis.status).toBe('COMPLETED');
    expect(admin.id).toBeTruthy();
  });
});

describe('remote photo allowlist', () => {
  const original = process.env.PHOTO_ANALYSIS_ALLOWED_HOSTS;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.PHOTO_ANALYSIS_ALLOWED_HOSTS;
    } else {
      process.env.PHOTO_ANALYSIS_ALLOWED_HOSTS = original;
    }
  });

  it('is empty by default, so an arbitrary remote URL is rejected', () => {
    delete process.env.PHOTO_ANALYSIS_ALLOWED_HOSTS;
    expect(isAllowedRemoteImageUrl('https://cdn.example.com/photo.jpg')).toBe(false);
  });

  it('accepts only an https URL whose hostname exactly matches the allowlist', () => {
    process.env.PHOTO_ANALYSIS_ALLOWED_HOSTS = 'cdn.example.com, images.example.net';
    expect(isAllowedRemoteImageUrl('https://cdn.example.com/photo.jpg')).toBe(true);
    expect(isAllowedRemoteImageUrl('https://images.example.net/a/b.jpg')).toBe(true);
    expect(isAllowedRemoteImageUrl('http://cdn.example.com/photo.jpg')).toBe(false);
    expect(isAllowedRemoteImageUrl('https://cdn.example.com.evil.test/photo.jpg')).toBe(false);
    expect(isAllowedRemoteImageUrl('https://127.0.0.1/photo.jpg')).toBe(false);
  });
});
