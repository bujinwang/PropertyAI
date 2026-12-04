import http from 'http';
import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import { aiService } from '../services/ai.service';

jest.mock('../services/ai.service', () => ({
  aiService: {
    generateText: jest.fn(),
  },
}));

const generateText = aiService.generateText as unknown as jest.Mock;

const endpoint = (rentalId: string): string => '/api/ai/listings/' + rentalId + '/generate';

// Contains only facts that exist on the rental created below: 2 bedrooms,
// 2 bathrooms, 950 sq ft, $1,800 rent/deposit, parking + balcony amenities,
// dishwasher appliance, 12-month lease.
const GROUNDED_TEXT =
  'This bright two-bedroom, two-bathroom apartment in Austin, Texas offers 950 sq ft of comfortable living space. ' +
  'The home features a dishwasher, a private balcony, and dedicated parking. ' +
  'Monthly rent is $1,800, with a matching deposit of $1,800. ' +
  'The unit is available on January 15, 2026, and the lease term is 12 months.';

// The pool is not in the rental's amenities/appliances. The sentinel sits more
// than 40 characters away from the offending phrase, so it can only appear in
// the response if the full draft leaked (excerpts are limited to +/-40 chars).
const INVENTED_AMENITY_TEXT =
  'DRAFT_SENTINEL_ALPHA. This two-bedroom apartment has plenty of natural light and a comfortable layout ' +
  'with generous closet space throughout the main living areas. Residents also enjoy a heated swimming pool ' +
  'and a shared resident lounge. Monthly rent is $1,800 and the deposit is $1,800.';

const INVENTED_SIZE_TEXT =
  'This two-bedroom apartment offers a generous 1,400 sq ft of living space, with a dishwasher, ' +
  'a private balcony, and dedicated parking. Monthly rent is $1,800.';

const DISCRIMINATORY_TEXT =
  'This comfortable apartment is perfect for a quiet household with no children and plenty of space. ' +
  'Monthly rent is $1,800 and the deposit is $1,800.';

describe('Grounded AI listing generation', () => {
  let server: http.Server;

  let ownerUser: any;
  let otherManager: any;
  let adminUser: any;
  let ownerToken: string;
  let otherManagerToken: string;
  let adminToken: string;

  let rental: any;
  let otherRental: any;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    const hashedPassword = await bcrypt.hash('password123', 10);

    ownerUser = await prisma.user.create({
      data: {
        email: 'listing-owner@example.com',
        password: hashedPassword,
        role: 'PROPERTY_MANAGER',
        firstName: 'Listing',
        lastName: 'Owner',
      },
    });

    otherManager = await prisma.user.create({
      data: {
        email: 'listing-other-manager@example.com',
        password: hashedPassword,
        role: 'PROPERTY_MANAGER',
        firstName: 'Other',
        lastName: 'Manager',
      },
    });

    adminUser = await prisma.user.create({
      data: {
        email: 'listing-admin@example.com',
        password: hashedPassword,
        role: 'ADMIN',
        firstName: 'Listing',
        lastName: 'Admin',
      },
    });

    // Signed directly so the tests do not depend on the login throttle.
    const sign = (user: any): string =>
      jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET as string, {
        expiresIn: '1h',
      });

    ownerToken = sign(ownerUser);
    otherManagerToken = sign(otherManager);
    adminToken = sign(adminUser);

    rental = await prisma.rental.create({
      data: {
        title: 'Sunny Grounded Unit',
        address: '10 Fact Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        propertyType: 'APARTMENT',
        rent: 1800,
        deposit: 1800,
        bedrooms: 2,
        bathrooms: 2,
        size: 950,
        yearBuilt: 2005,
        unitNumber: '4B',
        floorNumber: 2,
        availableDate: new Date('2026-01-15T12:00:00.000Z'),
        leaseTerms: '12 months',
        amenities: ['Parking', 'Balcony'],
        slug: 'sunny-grounded-unit',
        managerId: ownerUser.id,
        ownerId: ownerUser.id,
        createdById: ownerUser.id,
      },
    });

    await prisma.appliance.createMany({
      data: [
        { rentalId: rental.id, name: 'Dishwasher', type: 'DISHWASHER' },
        { rentalId: rental.id, name: 'Refrigerator', type: 'REFRIGERATOR' },
      ],
    });

    // Owned entirely by someone else, so the owner of the first rental has no access.
    otherRental = await prisma.rental.create({
      data: {
        title: 'Other Manager Unit',
        address: '20 Other Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78702',
        propertyType: 'APARTMENT',
        rent: 1400,
        slug: 'other-manager-unit',
        managerId: otherManager.id,
        ownerId: otherManager.id,
        createdById: otherManager.id,
      },
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    generateText.mockReset();
  });

  it('403s for a manager of a different rental without calling the model', async () => {
    const res = await request(app)
      .post(endpoint(rental.id))
      .set('Authorization', 'Bearer ' + otherManagerToken)
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/do not have access/i);
    expect(generateText).not.toHaveBeenCalled();
    expect(otherRental.id).toBeTruthy();
  });

  it('does not let a body rentalId override the path for tenancy', async () => {
    const res = await request(app)
      .post(endpoint(rental.id))
      .set('Authorization', 'Bearer ' + otherManagerToken)
      .send({ rentalId: otherRental.id });

    expect(res.status).toBe(403);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('404s for an unknown rental id', async () => {
    const res = await request(app)
      .post(endpoint('does-not-exist'))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(404);
    expect(res.body.message).toMatch(/not found/i);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('allows an ADMIN to generate', async () => {
    generateText.mockResolvedValue({ text: GROUNDED_TEXT });

    const res = await request(app)
      .post(endpoint(rental.id))
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ tone: 'WARM', length: 'SHORT' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.text).toBe(GROUNDED_TEXT);
    expect(adminUser.id).toBeTruthy();
  });

  it('ignores body-supplied bedrooms, rent and amenities (facts come from the DB)', async () => {
    generateText.mockResolvedValue({ text: GROUNDED_TEXT });

    const res = await request(app)
      .post(endpoint(rental.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({
        bedrooms: 9,
        bathrooms: 9,
        rent: 99999,
        deposit: 1,
        amenities: ['Pool'],
        size: 5000,
        tone: 'CONCISE',
      });

    expect(res.status).toBe(200);
    expect(res.body.data.facts.bedrooms).toBe(2);
    expect(res.body.data.facts.bathrooms).toBe(2);
    expect(res.body.data.facts.rent).toBe(1800);
    expect(res.body.data.facts.deposit).toBe(1800);
    expect(res.body.data.facts.size).toBe(950);
    expect(res.body.data.facts.amenities).toEqual(['Parking', 'Balcony']);
    expect(res.body.data.facts.appliances).toEqual(['Dishwasher', 'Refrigerator']);

    const prompt = generateText.mock.calls[0][0].text as string;
    expect(prompt).toContain('Bedrooms: 2');
    expect(prompt).toContain('Monthly rent: $1800');
    expect(prompt).toContain('Parking');
    expect(prompt).not.toContain('99999');
    expect(prompt).not.toContain('Pool');
    expect(prompt).not.toContain('5000');
  });

  it('200s a grounded draft and records disclosure, audit and usage rows', async () => {
    generateText.mockResolvedValue({ text: GROUNDED_TEXT });

    const disclosureBefore = await prisma.aIDisclosure.count({
      where: { outputEntityType: 'RentalListing', outputId: rental.id },
    });
    const usageBefore = await prisma.aIUsageLog.count({
      where: { toolName: 'listing_generation', userId: ownerUser.id },
    });
    const auditBefore = await prisma.auditEntry.count({
      where: { action: 'AI_LISTING_GENERATED', entityId: rental.id },
    });

    const res = await request(app)
      .post(endpoint(rental.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({ tone: 'PROFESSIONAL', length: 'STANDARD' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.text).toBe(GROUNDED_TEXT);
    expect(res.body.data.grounding).toMatchObject({
      version: '1.0.0',
      passed: true,
      attempts: 1,
      violations: [],
    });
    expect(res.body.data.scan).toEqual({ status: 'PASSED', issues: [] });
    expect(res.body.data.confidence).toBeUndefined();

    const disclosureHeader = res.headers['x-ai-disclosure-id'];
    expect(disclosureHeader).toBeTruthy();

    const disclosure = await prisma.aIDisclosure.findUnique({
      where: { id: String(disclosureHeader) },
    });
    expect(disclosure).not.toBeNull();
    expect(disclosure?.id).toBe(disclosureHeader);
    expect(disclosure?.outputEntityType).toBe('RentalListing');
    expect(disclosure?.outputId).toBe(rental.id);
    expect(disclosure?.outputType).toBe('TEXT_GENERATION');

    expect(
      await prisma.aIDisclosure.count({
        where: { outputEntityType: 'RentalListing', outputId: rental.id },
      })
    ).toBe(disclosureBefore + 1);

    const usage = await prisma.aIUsageLog.findFirst({
      where: { toolName: 'listing_generation', userId: ownerUser.id },
      orderBy: { timestamp: 'desc' },
    });
    expect(usage).not.toBeNull();
    expect(usage?.output).toBe(GROUNDED_TEXT);
    expect(
      await prisma.aIUsageLog.count({
        where: { toolName: 'listing_generation', userId: ownerUser.id },
      })
    ).toBe(usageBefore + 1);

    const audit = await prisma.auditEntry.findFirst({
      where: {
        action: 'AI_LISTING_GENERATED',
        entityType: 'Rental',
        entityId: rental.id,
      },
      orderBy: { timestamp: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect(audit?.severity).toBe('INFO');
    expect(audit?.correlationId).toBe(rental.id);
    expect(audit?.complianceType).toBe('AI_DISCLOSURE');
    expect((audit?.details as any).groundingVersion).toBe('1.0.0');
    expect((audit?.details as any).passed).toBe(true);
    expect(
      await prisma.auditEntry.count({
        where: { action: 'AI_LISTING_GENERATED', entityId: rental.id },
      })
    ).toBe(auditBefore + 1);
  });

  it('422s an invented amenity, never returns the draft, and calls the model exactly twice', async () => {
    generateText.mockResolvedValue({ text: INVENTED_AMENITY_TEXT });

    const res = await request(app)
      .post(endpoint(rental.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('UNGROUNDED_OUTPUT');
    expect(res.body.error.attempts).toBe(2);
    expect(res.body.error.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'AMENITY_NOT_IN_FACTS',
          severity: 'HIGH',
        }),
      ])
    );
    expect(res.body.data).toBeUndefined();
    expect(res.body.error.text).toBeUndefined();

    // Excerpts are allowed to quote the offending phrase, but the full draft is not.
    expect(JSON.stringify(res.body)).not.toContain('DRAFT_SENTINEL_ALPHA');
    expect(res.headers['x-ai-disclosure-id']).toBeUndefined();

    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it('422s invented square footage', async () => {
    generateText.mockResolvedValue({ text: INVENTED_SIZE_TEXT });

    const res = await request(app)
      .post(endpoint(rental.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('UNGROUNDED_OUTPUT');
    expect(res.body.error.attempts).toBe(2);
    expect(res.body.error.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'NUMERIC_NOT_IN_FACTS' }),
      ])
    );
    expect(res.body.data).toBeUndefined();
    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it('422s a discriminatory phrase as FAIR_HOUSING_VIOLATION', async () => {
    generateText.mockResolvedValue({ text: DISCRIMINATORY_TEXT });

    const res = await request(app)
      .post(endpoint(rental.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('FAIR_HOUSING_VIOLATION');
    expect(res.body.error.attempts).toBe(2);
    expect(res.body.error.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'FAMILIAL_STATUS_EXCLUSION', severity: 'HIGH' }),
      ])
    );
    expect(res.body.data).toBeUndefined();
  });

  it('502s a provider failure without leaking the provider message', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    generateText.mockRejectedValue(new Error('gemini exploded: api-key=SECRET123'));

    const res = await request(app)
      .post(endpoint(rental.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('PROVIDER_UNAVAILABLE');
    expect(res.body.error.message).toBe('Listing generation is unavailable right now.');

    const wire = JSON.stringify(res.body);
    expect(wire).not.toContain('gemini exploded');
    expect(wire).not.toContain('SECRET123');
    expect(res.body.data).toBeUndefined();

    consoleError.mockRestore();
  });

  it('repairs on the second attempt and returns attempts: 2', async () => {
    generateText
      .mockResolvedValueOnce({ text: INVENTED_AMENITY_TEXT })
      .mockResolvedValueOnce({ text: GROUNDED_TEXT });

    const res = await request(app)
      .post(endpoint(rental.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.text).toBe(GROUNDED_TEXT);
    expect(res.body.data.grounding.passed).toBe(true);
    expect(res.body.data.grounding.attempts).toBe(2);
    expect(res.body.data.grounding.violations).toEqual([]);
    expect(generateText).toHaveBeenCalledTimes(2);

    const repairPrompt = generateText.mock.calls[1][0].text as string;
    expect(repairPrompt).toContain('PROBLEMS TO FIX');
    expect(repairPrompt).toContain('AMENITY_NOT_IN_FACTS');
  });
});
