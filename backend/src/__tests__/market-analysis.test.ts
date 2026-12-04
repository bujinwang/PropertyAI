import http from 'http';
import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { PropertyType } from '@prisma/client';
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

const endpoint = (rentalId: string): string =>
  '/api/ai/listings/' + rentalId + '/market-analysis';

/**
 * FIXTURE AND THE NUMBERS IT ASSERTS
 * ----------------------------------
 * Subject S1: Austin, TX, APARTMENT, 2 bd / 2 ba / 950 sqft, rent $1,900,
 * deposit $1,900.
 *
 * The three INCLUDED comps are the only CALLER-OPERATED matches, and each
 * carries different casing in city and/or state, so a passing count proves the
 * comparison is case-insensitive:
 *   C1 'austin' / 'tx'      2 bd   rent $1,700  size  850
 *   C2 'AUSTIN' / 'TX'      1 bd   rent $1,850  size  900
 *   C3 'Austin' / 'Tx'      3 bd   rent $2,050  size 1100
 *
 * Asking series sorted ascending: [1700, 1850, 2050], n=3.
 * Nearest-rank percentiles (NO interpolation):
 *   p25 = rank ceil(0.25*3)=1 -> 1700   (linear interpolation would give 1737.5)
 *   p50 = rank ceil(0.50*3)=2 -> 1850
 *   p75 = rank ceil(0.75*3)=3 -> 2050
 *   min 1700, max 2050, sampleSize 3
 * Rent per sqft of the three included comps: 2, 2.06, 1.86 -> median 2, n=3.
 *
 * The EXCLUDED rows each prove one filter:
 *   C4  4 bd, rent 9000          -> bedroom +/-1 (subject is 2 bd)
 *   C5  Dallas, TX, rent 1200    -> city
 *   C6  Austin, CA, rent 1300    -> state
 *   C7  isActive false, 1400     -> active-only asking universe
 *   C8  HOUSE, rent 1500         -> propertyType
 *   C9  bedrooms null, 1600      -> null-bedroom comps are excluded (subject has 2)
 *   C10 rent 0                   -> rent > 0
 * The subject itself lists at 1900: if it were counted, p75 would be 1900, so
 * asserting p75 === 2050 also proves the subject is excluded from its own comps.
 *
 * Subject S2: Denver, CO, HOUSE, 3 bd, rent 2400, with exactly two active
 * HOUSE comps (2000, 2200) and no leases -> the 409 insufficient-comparables
 * path. "2 found; 3 required."
 *
 * Subject S3: Portland, OR, CONDO, 2 bd, rent 1900. Its three comps are
 * INACTIVE (so asking n=0) but each has a signed Lease inside the 24-month
 * window (1500, 1600, 1700) -> the achieved-only 200 path:
 *   achieved: n=3, p25 1500, median 1600, p75 1700, min 1500, max 1700.
 *
 * A model-backed 200 is only possible when the prose uses figures from the
 * computed set, so VALID_TEXT below repeats only $1,850/$1,700/$2,050/$1,900.
 */
const VALID_TEXT =
  'Three active comparable 2-bedroom apartments in Austin, TX list at a median of $1,850 ' +
  '(range $1,700–$2,050). This unit lists at $1,900, about 2.7% above the median.';

const ACHIEVED_TEXT =
  'Three signed leases in the last 24 months have a median of $1,600. ' +
  'This unit lists at $1,900.';

const INVENTED_TEXT =
  'The comparable median is $2,400, which suggests this unit is priced well below the market.';

const TREND_TEXT =
  'The market is rising, so this unit is priced below the median of $1,850.';

interface RentalSpec {
  title: string;
  city: string;
  state: string;
  propertyType: PropertyType;
  bedrooms: number | null;
  rent: number;
  size: number | null;
  isActive?: boolean;
  managerId: string;
  ownerId?: string;
  createdById?: string;
  slug: string;
  deposit?: number | null;
}

describe('Comparable Market Analysis (POST /api/ai/listings/:rentalId/market-analysis)', () => {
  let server: http.Server;

  let ownerUser: any;
  let otherManager: any;
  let tenantUser: any;
  let ownerToken: string;
  let otherManagerToken: string;

  let subject: any;
  let smallMarketSubject: any;
  let achievedOnlySubject: any;
  let otherRental: any;

  const makeRental = async (spec: RentalSpec) =>
    prisma.rental.create({
      data: {
        title: spec.title,
        address: spec.title + ' address',
        city: spec.city,
        state: spec.state,
        zipCode: '00000',
        propertyType: spec.propertyType,
        bedrooms: spec.bedrooms,
        bathrooms: 2,
        size: spec.size,
        rent: spec.rent,
        deposit: spec.deposit === undefined ? spec.rent : spec.deposit,
        isActive: spec.isActive === undefined ? true : spec.isActive,
        slug: spec.slug,
        managerId: spec.managerId,
        ownerId: spec.ownerId ?? spec.managerId,
        createdById: spec.createdById ?? spec.managerId,
      },
    });

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    const hashedPassword = await bcrypt.hash('password123', 10);

    ownerUser = await prisma.user.create({
      data: {
        email: 'cma-owner@example.com',
        password: hashedPassword,
        role: 'PROPERTY_MANAGER',
        firstName: 'Cma',
        lastName: 'Owner',
      },
    });

    otherManager = await prisma.user.create({
      data: {
        email: 'cma-other-manager@example.com',
        password: hashedPassword,
        role: 'PROPERTY_MANAGER',
        firstName: 'Other',
        lastName: 'Manager',
      },
    });

    tenantUser = await prisma.user.create({
      data: {
        email: 'cma-tenant@example.com',
        password: hashedPassword,
        role: 'TENANT',
        firstName: 'Cma',
        lastName: 'Tenant',
      },
    });

    // Signed directly so the tests do not depend on the login throttle.
    const sign = (user: any): string =>
      jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET as string, {
        expiresIn: '1h',
      });

    ownerToken = sign(ownerUser);
    otherManagerToken = sign(otherManager);

    const ownerId = ownerUser.id;

    subject = await makeRental({
      title: 'CMA Subject Austin',
      city: 'Austin',
      state: 'TX',
      propertyType: 'APARTMENT',
      bedrooms: 2,
      rent: 1900,
      size: 950,
      deposit: 1900,
      slug: 'cma-subject-austin',
      managerId: ownerId,
    });

    // Included comps: mixed case and padding on both city and state.
    await makeRental({
      title: 'CMA Comp Lowercase',
      city: 'austin',
      state: 'tx',
      propertyType: 'APARTMENT',
      bedrooms: 2,
      rent: 1700,
      size: 850,
      slug: 'cma-comp-lowercase',
      managerId: ownerId,
    });
    await makeRental({
      title: 'CMA Comp Uppercase',
      city: 'AUSTIN',
      state: 'TX',
      propertyType: 'APARTMENT',
      bedrooms: 1,
      rent: 1850,
      size: 900,
      slug: 'cma-comp-uppercase',
      managerId: ownerId,
    });
    await makeRental({
      title: 'CMA Comp Mixed Case',
      city: 'Austin',
      state: 'Tx',
      propertyType: 'APARTMENT',
      bedrooms: 3,
      rent: 2050,
      size: 1100,
      slug: 'cma-comp-padded',
      managerId: ownerId,
    });

    // Excluded rows, one per filter.
    await makeRental({
      title: 'CMA Excluded Four Bedroom',
      city: 'Austin',
      state: 'TX',
      propertyType: 'APARTMENT',
      bedrooms: 4,
      rent: 9000,
      size: 2000,
      slug: 'cma-excluded-four-bedroom',
      managerId: ownerId,
    });
    await makeRental({
      title: 'CMA Excluded Other City',
      city: 'Dallas',
      state: 'TX',
      propertyType: 'APARTMENT',
      bedrooms: 2,
      rent: 1200,
      size: 900,
      slug: 'cma-excluded-other-city',
      managerId: ownerId,
    });
    await makeRental({
      title: 'CMA Excluded Other State',
      city: 'Austin',
      state: 'CA',
      propertyType: 'APARTMENT',
      bedrooms: 2,
      rent: 1300,
      size: 900,
      slug: 'cma-excluded-other-state',
      managerId: ownerId,
    });
    await makeRental({
      title: 'CMA Excluded Inactive',
      city: 'Austin',
      state: 'TX',
      propertyType: 'APARTMENT',
      bedrooms: 2,
      rent: 1400,
      size: 900,
      isActive: false,
      slug: 'cma-excluded-inactive',
      managerId: ownerId,
    });
    await makeRental({
      title: 'CMA Excluded Other Type',
      city: 'Austin',
      state: 'TX',
      propertyType: 'HOUSE',
      bedrooms: 2,
      rent: 1500,
      size: 900,
      slug: 'cma-excluded-other-type',
      managerId: ownerId,
    });
    await makeRental({
      title: 'CMA Excluded Null Bedrooms',
      city: 'Austin',
      state: 'TX',
      propertyType: 'APARTMENT',
      bedrooms: null,
      rent: 1600,
      size: 900,
      slug: 'cma-excluded-null-bedrooms',
      managerId: ownerId,
    });
    await makeRental({
      title: 'CMA Excluded Zero Rent',
      city: 'Austin',
      state: 'TX',
      propertyType: 'APARTMENT',
      bedrooms: 2,
      rent: 0,
      size: 900,
      slug: 'cma-excluded-zero-rent',
      managerId: ownerId,
    });

    // The 409 market: subject plus exactly two comparable listings, no leases.
    smallMarketSubject = await makeRental({
      title: 'CMA Subject Denver',
      city: 'Denver',
      state: 'CO',
      propertyType: 'HOUSE',
      bedrooms: 3,
      rent: 2400,
      size: 1800,
      slug: 'cma-subject-denver',
      managerId: ownerId,
    });
    await makeRental({
      title: 'CMA Denver Comp A',
      city: 'Denver',
      state: 'CO',
      propertyType: 'HOUSE',
      bedrooms: 3,
      rent: 2000,
      size: 1700,
      slug: 'cma-denver-comp-a',
      managerId: ownerId,
    });
    await makeRental({
      title: 'CMA Denver Comp B',
      city: 'Denver',
      state: 'CO',
      propertyType: 'HOUSE',
      bedrooms: 3,
      rent: 2200,
      size: 1750,
      slug: 'cma-denver-comp-b',
      managerId: ownerId,
    });

    // Achieved-only market: the three comps are off-market, but each was leased
    // inside the 24-month window, so only the achieved series reaches n=3.
    achievedOnlySubject = await makeRental({
      title: 'CMA Subject Portland',
      city: 'Portland',
      state: 'OR',
      propertyType: 'CONDO',
      bedrooms: 2,
      rent: 1900,
      size: 900,
      slug: 'cma-subject-portland',
      managerId: ownerId,
    });

    const leasedComps: Array<{ rent: number; daysAgo: number; slug: string }> = [
      { rent: 1500, daysAgo: 30, slug: 'cma-portland-leased-a' },
      { rent: 1600, daysAgo: 200, slug: 'cma-portland-leased-b' },
      { rent: 1700, daysAgo: 400, slug: 'cma-portland-leased-c' },
    ];

    for (const leased of leasedComps) {
      const rental = await makeRental({
        title: 'CMA Portland Leased ' + leased.rent,
        city: 'Portland',
        state: 'OR',
        propertyType: 'CONDO',
        bedrooms: 2,
        rent: leased.rent,
        size: 900,
        isActive: false,
        slug: leased.slug,
        managerId: ownerId,
      });

      const startDate = new Date(Date.now() - leased.daysAgo * 24 * 60 * 60 * 1000);
      const endDate = new Date(startDate.getTime() + 365 * 24 * 60 * 60 * 1000);

      await prisma.lease.create({
        data: {
          rentalId: rental.id,
          tenantId: tenantUser.id,
          startDate,
          endDate,
          rentAmount: leased.rent,
          securityDeposit: leased.rent,
          status: 'ACTIVE',
        },
      });
    }

    // Another operator's book, in the SAME market as S1: if comps were not
    // scoped to the caller these rows would change the asking sample and the
    // three leases below would populate the achieved series.
    const otherOperatorLeaseStarts = [60, 120, 180];
    for (let index = 0; index < 3; index += 1) {
      const rental = await makeRental({
        title: 'CMA Other Operator Austin ' + index,
        city: 'Austin',
        state: 'TX',
        propertyType: 'APARTMENT',
        bedrooms: 2,
        rent: 5000 + index * 1000,
        size: 1200,
        slug: 'cma-other-operator-austin-' + index,
        managerId: otherManager.id,
      });

      const startDate = new Date(
        Date.now() - otherOperatorLeaseStarts[index] * 24 * 60 * 60 * 1000
      );
      await prisma.lease.create({
        data: {
          rentalId: rental.id,
          tenantId: tenantUser.id,
          startDate,
          endDate: new Date(startDate.getTime() + 365 * 24 * 60 * 60 * 1000),
          rentAmount: 5000 + index * 1000,
          securityDeposit: 5000 + index * 1000,
          status: 'ACTIVE',
        },
      });
    }

    // Sub-threshold asking, sufficient achieved: 2 active comps, 3 leases on
    // inactive comps, all owned by the caller.
    const boiseId = ownerUser.id;
    await makeRental({
      title: 'CMA Subject Boise',
      city: 'Boise',
      state: 'ID',
      propertyType: 'HOUSE',
      bedrooms: 3,
      rent: 1900,
      size: 1500,
      slug: 'cma-subject-boise',
      managerId: boiseId,
    });
    await makeRental({
      title: 'CMA Boise Active A',
      city: 'Boise',
      state: 'ID',
      propertyType: 'HOUSE',
      bedrooms: 3,
      rent: 1800,
      size: 1500,
      slug: 'cma-boise-active-a',
      managerId: boiseId,
    });
    await makeRental({
      title: 'CMA Boise Active B',
      city: 'Boise',
      state: 'ID',
      propertyType: 'HOUSE',
      bedrooms: 3,
      rent: 2000,
      size: 1600,
      slug: 'cma-boise-active-b',
      managerId: boiseId,
    });
    const boiseLeases: Array<{ rent: number; daysAgo: number; slug: string }> = [
      { rent: 1500, daysAgo: 60, slug: 'cma-boise-leased-a' },
      { rent: 1600, daysAgo: 300, slug: 'cma-boise-leased-b' },
      { rent: 1700, daysAgo: 600, slug: 'cma-boise-leased-c' },
    ];
    for (const leased of boiseLeases) {
      const rental = await makeRental({
        title: 'CMA Boise Leased ' + leased.rent,
        city: 'Boise',
        state: 'ID',
        propertyType: 'HOUSE',
        bedrooms: 3,
        rent: leased.rent,
        size: 1500,
        isActive: false,
        slug: leased.slug,
        managerId: boiseId,
      });
      const startDate = new Date(Date.now() - leased.daysAgo * 24 * 60 * 60 * 1000);
      await prisma.lease.create({
        data: {
          rentalId: rental.id,
          tenantId: tenantUser.id,
          startDate,
          endDate: new Date(startDate.getTime() + 365 * 24 * 60 * 60 * 1000),
          rentAmount: leased.rent,
          securityDeposit: leased.rent,
          status: 'ACTIVE',
        },
      });
    }

    // Both series below the floor: 2 active comps and 1 lease -> 409.
    const tulsaId = ownerUser.id;
    await makeRental({
      title: 'CMA Subject Tulsa',
      city: 'Tulsa',
      state: 'OK',
      propertyType: 'HOUSE',
      bedrooms: 4,
      rent: 2200,
      size: 2000,
      slug: 'cma-subject-tulsa',
      managerId: tulsaId,
    });
    await makeRental({
      title: 'CMA Tulsa Active A',
      city: 'Tulsa',
      state: 'OK',
      propertyType: 'HOUSE',
      bedrooms: 4,
      rent: 2100,
      size: 2000,
      slug: 'cma-tulsa-active-a',
      managerId: tulsaId,
    });
    await makeRental({
      title: 'CMA Tulsa Active B',
      city: 'Tulsa',
      state: 'OK',
      propertyType: 'HOUSE',
      bedrooms: 4,
      rent: 2300,
      size: 2000,
      slug: 'cma-tulsa-active-b',
      managerId: tulsaId,
    });
    const tulsaLeased = await makeRental({
      title: 'CMA Tulsa Leased',
      city: 'Tulsa',
      state: 'OK',
      propertyType: 'HOUSE',
      bedrooms: 4,
      rent: 1900,
      size: 2000,
      isActive: false,
      slug: 'cma-tulsa-leased',
      managerId: tulsaId,
    });
    const tulsaLeaseStart = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    await prisma.lease.create({
      data: {
        rentalId: tulsaLeased.id,
        tenantId: tenantUser.id,
        startDate: tulsaLeaseStart,
        endDate: new Date(tulsaLeaseStart.getTime() + 365 * 24 * 60 * 60 * 1000),
        rentAmount: 1900,
        securityDeposit: 1900,
        status: 'ACTIVE',
      },
    });

    // Owned entirely by someone else, so the owner of the subjects has no access.
    otherRental = await makeRental({
      title: 'CMA Other Manager Unit',
      city: 'Dallas',
      state: 'TX',
      propertyType: 'APARTMENT',
      bedrooms: 2,
      rent: 1400,
      size: 900,
      slug: 'cma-other-manager-unit',
      managerId: otherManager.id,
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

  it('401s an anonymous request without calling the model', async () => {
    const res = await request(app).post(endpoint(subject.id)).send({});

    expect(res.status).toBe(401);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('403s a manager who does not operate the path rental', async () => {
    const res = await request(app)
      .post(endpoint(subject.id))
      .set('Authorization', 'Bearer ' + otherManagerToken)
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/do not have access/i);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('does not let a body rentalId override the path for tenancy', async () => {
    // The caller can access otherRental, but the PATH names someone else's unit.
    const res = await request(app)
      .post(endpoint(subject.id))
      .set('Authorization', 'Bearer ' + otherManagerToken)
      .send({ rentalId: otherRental.id });

    expect(res.status).toBe(403);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('does not let a body rentalId authorize a different path rental', async () => {
    // Inverse direction: the caller owns subject but the path names otherRental.
    const res = await request(app)
      .post(endpoint(otherRental.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({ rentalId: subject.id });

    expect(res.status).toBe(403);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('404s an unknown rental id', async () => {
    const res = await request(app)
      .post(endpoint('does-not-exist'))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(404);
    expect(res.body.message).toMatch(/not found/i);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('409s at two comparables with no model call, no invented figure, and a refusal audit row', async () => {
    const res = await request(app)
      .post(endpoint(smallMarketSubject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INSUFFICIENT_COMPARABLES');
    expect(res.body.error.message).toBe(
      'Not enough comparable rentals to price this unit. 2 found; 3 required.'
    );
    expect(res.body.error.minimum).toBe(3);
    expect(res.body.error.sampleSize).toBe(2);
    expect(res.body.error.filters).toMatchObject({
      city: 'Denver',
      state: 'CO',
      propertyType: 'HOUSE',
      bedroomsMin: 2,
      bedroomsMax: 4,
      askingWindow: 'current listings',
      achievedWindowMonths: 24,
    });

    // A refusal must not contain any dollar figure anywhere in the body.
    expect(JSON.stringify(res.body)).not.toContain('$');
    expect(generateText).not.toHaveBeenCalled();

    const refusedAudit = await prisma.auditEntry.findFirst({
      where: { action: 'MARKET_ANALYSIS_REFUSED', entityId: smallMarketSubject.id },
      orderBy: { timestamp: 'desc' },
    });
    expect(refusedAudit).not.toBeNull();
    expect(refusedAudit?.severity).toBe('WARNING');
    expect(refusedAudit?.entityType).toBe('Rental');
    expect(refusedAudit?.entitySubType).toBe('CMA');
    expect(refusedAudit?.correlationId).toBe(smallMarketSubject.id);
  });

  it('200s exact nearest-rank stats from three asking comps and uses verified model prose', async () => {
    generateText.mockResolvedValue({ text: VALID_TEXT });

    const res = await request(app)
      .post(endpoint(subject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.subject).toEqual({
      rentalId: subject.id,
      city: 'Austin',
      state: 'TX',
      propertyType: 'APARTMENT',
      bedrooms: 2,
      bathrooms: 2,
      size: 950,
      rent: 1900,
      deposit: 1900,
    });
    expect(res.body.data.filters).toEqual({
      city: 'Austin',
      state: 'TX',
      propertyType: 'APARTMENT',
      bedroomsMin: 1,
      bedroomsMax: 3,
      askingWindow: 'current listings',
      achievedWindowMonths: 24,
    });

    // [1700, 1850, 2050]: nearest-rank p25=1700, median=1850, p75=2050.
    expect(res.body.data.asking).toEqual({
      sampleSize: 3,
      median: 1850,
      p25: 1700,
      p75: 2050,
      min: 1700,
      max: 2050,
    });
    expect(res.body.data.achieved).toBeNull();
    expect(res.body.data.rentPerSqft).toEqual({ sampleSize: 3, median: 2 });
    expect(res.body.data.summary).toEqual({
      text: VALID_TEXT,
      source: 'MODEL',
      grounding: { version: '1.0.0', passed: true, attempts: 1, violations: [] },
    });
    expect(res.body.data.notes.length).toBeGreaterThan(0);
    expect(res.body.data.notes.join(' ')).toMatch(/achieved/i);

    const prompt = generateText.mock.calls[0][0].text as string;
    expect(prompt).toContain('$1,850');
    expect(prompt).toContain('$1,700');
    expect(prompt).toContain('$2,050');
    expect(prompt).not.toContain('9,000');
  });

  it('matches city and state case-insensitively after trimming', async () => {
    // C1/C2/C3 are 'austin'/'tx', 'AUSTIN'/'TX' and ' Austin '/'Tx'. If either
    // comparison were case- or whitespace-sensitive the sample would be smaller.
    generateText.mockResolvedValue({ text: VALID_TEXT });

    const res = await request(app)
      .post(endpoint(subject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.asking.sampleSize).toBe(3);
    expect(res.body.data.filters.city).toBe('Austin');
    expect(res.body.data.filters.state).toBe('TX');
  });

  it('excludes a 4-bedroom comp via the +/-1 bedroom filter', async () => {
    generateText.mockResolvedValue({ text: VALID_TEXT });

    const res = await request(app)
      .post(endpoint(subject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);
    // The 4-bedroom row rents for $9,000; a wider window would move max/p75.
    expect(res.body.data.asking.sampleSize).toBe(3);
    expect(res.body.data.asking.max).toBe(2050);
    const prompt = generateText.mock.calls[0][0].text as string;
    expect(prompt).not.toContain('9,000');
  });

  it('excludes the subject from its own comparables', async () => {
    generateText.mockResolvedValue({ text: VALID_TEXT });

    const res = await request(app)
      .post(endpoint(subject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);
    // Subject rent is $1,900: counting it would make p75 1900 and n 4.
    expect(res.body.data.asking.sampleSize).toBe(3);
    expect(res.body.data.asking.p75).toBe(2050);
  });

  it("does not include another operator's listings or leases in the same market", async () => {
    generateText.mockResolvedValue({ text: VALID_TEXT });

    const res = await request(app)
      .post(endpoint(subject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);

    // Another operator has three active $5,000/$6,000/$7,000 Austin listings
    // and three leases on them. If the comps were unscoped, asking would be n=6
    // and achieved would be n=3 here; operator scoping keeps both numbers the
    // caller's own.
    expect(res.body.data.asking).toEqual({
      sampleSize: 3,
      median: 1850,
      p25: 1700,
      p75: 2050,
      min: 1700,
      max: 2050,
    });
    expect(res.body.data.achieved).toBeNull();

    const prompt = generateText.mock.calls[0][0].text as string;
    expect(prompt).not.toContain('$5,000');
    expect(prompt).not.toContain('$6,000');
    expect(prompt).not.toContain('$7,000');
  });

  it('returns 200 with asking null and achieved populated when asking has only two comps', async () => {
    generateText.mockResolvedValue({ text: ACHIEVED_TEXT });

    const boiseSubject = await prisma.rental.findUniqueOrThrow({
      where: { slug: 'cma-subject-boise' },
    });

    const res = await request(app)
      .post(endpoint(boiseSubject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.asking).toBeNull();
    expect(res.body.data.achieved).toEqual({
      sampleSize: 3,
      median: 1600,
      p25: 1500,
      p75: 1700,
      min: 1500,
      max: 1700,
    });
    expect(res.body.data.notes.join(' ')).toMatch(/Only 2 active comparable listings/);
    expect(res.body.data.summary.source).toBe('MODEL');
  });

  it('409s with the larger undersized count when asking has 2 and achieved has 1', async () => {
    const tulsaSubject = await prisma.rental.findUniqueOrThrow({
      where: { slug: 'cma-subject-tulsa' },
    });

    const res = await request(app)
      .post(endpoint(tulsaSubject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_COMPARABLES');
    expect(res.body.error.sampleSize).toBe(2);
    expect(res.body.error.message).toBe(
      'Not enough comparable rentals to price this unit. 2 found; 3 required.'
    );
    expect(JSON.stringify(res.body)).not.toContain('$');
    expect(generateText).not.toHaveBeenCalled();
  });

  it('discards an invented $2,400 after one repair and falls back to deterministic prose', async () => {
    generateText.mockResolvedValue({ text: INVENTED_TEXT });

    const res = await request(app)
      .post(endpoint(subject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.summary.source).toBe('DETERMINISTIC');
    expect(res.body.data.summary.text).not.toContain('2,400');
    expect(res.body.data.summary.text).toContain('$1,850');
    expect(res.body.data.summary.grounding.passed).toBe(false);
    expect(res.body.data.summary.grounding.attempts).toBe(2);
    expect(
      res.body.data.summary.grounding.violations.some(
        (violation: any) => violation.code === 'NUMBER_NOT_IN_FACTS'
      )
    ).toBe(true);
    expect(res.body.data.asking).not.toBeNull();
    expect(generateText).toHaveBeenCalledTimes(2);
    expect(res.headers['x-ai-disclosure-id']).toBeUndefined();

    const audit = await prisma.auditEntry.findFirst({
      where: {
        action: 'MARKET_ANALYSIS_GENERATED',
        entityId: subject.id,
        severity: 'WARNING',
      },
      orderBy: { timestamp: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect(audit?.entitySubType).toBe('CMA');
  });

  it('flags a trend claim as PROHIBITED_TREND_CLAIMS and returns the computed table', async () => {
    generateText.mockResolvedValue({ text: TREND_TEXT });

    const res = await request(app)
      .post(endpoint(subject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.summary.source).toBe('DETERMINISTIC');
    expect(
      res.body.data.summary.grounding.violations.some(
        (violation: any) => violation.code === 'PROHIBITED_TREND_CLAIMS'
      )
    ).toBe(true);
    expect(res.body.data.asking.median).toBe(1850);
  });

  it('returns an achieved-only 200 when asking comps are below three', async () => {
    generateText.mockResolvedValue({ text: ACHIEVED_TEXT });

    const res = await request(app)
      .post(endpoint(achievedOnlySubject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.asking).toBeNull();
    expect(res.body.data.achieved).toEqual({
      sampleSize: 3,
      median: 1600,
      p25: 1500,
      p75: 1700,
      min: 1500,
      max: 1700,
    });
    expect(res.body.data.notes.join(' ')).toMatch(/active comparable listings/i);
    expect(res.body.data.summary.source).toBe('MODEL');

    const prompt = generateText.mock.calls[0][0].text as string;
    expect(prompt).toContain('Signed leases (achieved, last 24 months)');
    expect(prompt).toContain('$1,600');
  });

  it('stamps the AI disclosure, writes an AIUsageLog and an INFO audit on a model-backed 200', async () => {
    generateText.mockResolvedValue({ text: VALID_TEXT });

    const disclosuresBefore = await prisma.aIDisclosure.count({
      where: { outputEntityType: 'RentalMarketAnalysis', outputId: subject.id },
    });
    const usageBefore = await prisma.aIUsageLog.count({
      where: { toolName: 'market_analysis', userId: ownerUser.id },
    });

    const res = await request(app)
      .post(endpoint(subject.id))
      .set('Authorization', 'Bearer ' + ownerToken)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.summary.source).toBe('MODEL');

    const disclosureHeader = res.headers['x-ai-disclosure-id'];
    expect(disclosureHeader).toBeTruthy();

    const disclosure = await prisma.aIDisclosure.findUnique({
      where: { id: String(disclosureHeader) },
    });
    expect(disclosure).not.toBeNull();
    expect(disclosure?.outputEntityType).toBe('RentalMarketAnalysis');
    expect(disclosure?.outputId).toBe(subject.id);
    expect(disclosure?.outputType).toBe('TEXT_GENERATION');
    expect(
      await prisma.aIDisclosure.count({
        where: { outputEntityType: 'RentalMarketAnalysis', outputId: subject.id },
      })
    ).toBe(disclosuresBefore + 1);

    const usage = await prisma.aIUsageLog.findFirst({
      where: { toolName: 'market_analysis', userId: ownerUser.id },
      orderBy: { timestamp: 'desc' },
    });
    expect(usage).not.toBeNull();
    expect(usage?.output).toBe(VALID_TEXT);
    expect(
      await prisma.aIUsageLog.count({
        where: { toolName: 'market_analysis', userId: ownerUser.id },
      })
    ).toBe(usageBefore + 1);

    const audit = await prisma.auditEntry.findFirst({
      where: {
        action: 'MARKET_ANALYSIS_GENERATED',
        entityId: subject.id,
        severity: 'INFO',
      },
      orderBy: { timestamp: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect(audit?.entityType).toBe('Rental');
    expect(audit?.entitySubType).toBe('CMA');
    expect(audit?.correlationId).toBe(subject.id);
    expect(audit?.complianceType).toBe('AI_DISCLOSURE');
  });
});
