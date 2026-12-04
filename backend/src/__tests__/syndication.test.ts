import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { createHmac } from 'crypto';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';
import { FEED_UNAVAILABLE_MESSAGE, PUBLISH_FAILED_MESSAGE } from '../services/syndication.service';

const API = '/api/syndication';
const JWT_SECRET = process.env.JWT_SECRET as string;

const FEED_ENDPOINT = 'https://partner.example.com/feed';
const FEED_SECRET = 'zillow-secret-do-not-leak';
const PARTNER_FAILURE_BODY = 'partner exploded with zillow-secret-do-not-leak';

function bearer(token: string): { Authorization: string } {
  return { Authorization: 'Bearer ' + token };
}

function signToken(user: { id: string; role: string }): string {
  return jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '1h' });
}

function jsonResponse(status: number, body: unknown): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function signWebhook(secret: string, raw: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
}

describe('Listing syndication (T1.10)', () => {
  let owner: any;
  let otherManager: any;
  let admin: any;
  let ownerToken: string;
  let otherToken: string;
  let adminToken: string;

  let rental: any;
  let inactiveRental: any;
  let zillow: any;
  let apartments: any;
  let endpointOnly: any;
  let disabled: any;
  let fetchSpy: any;

  const publishUrl = (rentalId: string, platformId: string) =>
    API + '/rentals/' + rentalId + '/publications/' + platformId + '/publish';
  const withdrawUrl = (rentalId: string, platformId: string) =>
    API + '/rentals/' + rentalId + '/publications/' + platformId + '/withdraw';
  const publicationsUrl = (rentalId: string) => API + '/rentals/' + rentalId + '/publications';
  const performanceUrl = (rentalId: string) => API + '/rentals/' + rentalId + '/performance';

  beforeEach(async () => {
    await resetDatabase(prisma);

    const password = await bcrypt.hash('password123', 10);

    owner = await prisma.user.create({
      data: {
        email: 'syndication-owner@example.com',
        password,
        role: 'PROPERTY_MANAGER',
        firstName: 'Syndication',
        lastName: 'Owner',
      },
    });
    otherManager = await prisma.user.create({
      data: {
        email: 'syndication-other@example.com',
        password,
        role: 'PROPERTY_MANAGER',
        firstName: 'Syndication',
        lastName: 'Other',
      },
    });
    admin = await prisma.user.create({
      data: {
        email: 'syndication-admin@example.com',
        password,
        role: 'ADMIN',
        firstName: 'Syndication',
        lastName: 'Admin',
      },
    });

    ownerToken = signToken(owner);
    otherToken = signToken(otherManager);
    adminToken = signToken(admin);

    rental = await prisma.rental.create({
      data: {
        title: 'Syndication Rental',
        description: 'A rental that exists to be syndicated.',
        address: '10 Feed Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        propertyType: 'APARTMENT',
        bedrooms: 2,
        bathrooms: 1,
        rent: 1800,
        deposit: 1800,
        amenities: ['parking'],
        isActive: true,
        status: 'ACTIVE',
        slug: 'syndication-rental',
        managerId: owner.id,
        ownerId: owner.id,
        createdById: owner.id,
      },
    });
    inactiveRental = await prisma.rental.create({
      data: {
        title: 'Syndication Inactive Rental',
        address: '11 Feed Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        propertyType: 'APARTMENT',
        rent: 1500,
        isActive: false,
        status: 'ACTIVE',
        slug: 'syndication-inactive-rental',
        managerId: owner.id,
        ownerId: owner.id,
        createdById: owner.id,
      },
    });

    zillow = await prisma.syndicationPlatform.create({
      data: {
        name: 'Zillow Test',
        enabled: true,
        status: 'CONNECTED',
        monthlyFee: 99,
        apiKey: 'zillow-api-key-do-not-leak',
        apiSecret: FEED_SECRET,
        config: { feedEndpoint: FEED_ENDPOINT },
      },
    });
    apartments = await prisma.syndicationPlatform.create({
      data: {
        name: 'Apartments Test',
        enabled: true,
        status: 'DISCONNECTED',
        apiKey: 'apartments-api-key',
      },
    });
    endpointOnly = await prisma.syndicationPlatform.create({
      data: {
        name: 'Endpoint Only Test',
        enabled: true,
        status: 'DISCONNECTED',
        config: { feedEndpoint: 'https://partner.example.com/only' },
      },
    });
    disabled = await prisma.syndicationPlatform.create({
      data: {
        name: 'Disabled Test',
        enabled: false,
        status: 'DISCONNECTED',
        apiSecret: 'disabled-secret-do-not-leak',
        config: { feedEndpoint: 'https://partner.example.com/disabled' },
      },
    });

    // Fail closed: any unexpected outbound call errors instead of reaching the
    // network, and tests that expect a call replace this implementation.
    fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Unexpected outbound fetch'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('GET /channels', () => {
    it('rejects anonymous callers', async () => {
      const res = await request(app).get(API + '/channels');
      expect(res.status).toBe(401);
    });

    it('returns safe projections only, with feedConfigured reflecting credentials', async () => {
      const res = await request(app).get(API + '/channels').set(bearer(ownerToken));
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const items = res.body.data.items as any[];
      expect(items.map((item) => item.name)).toEqual([
        'Apartments Test',
        'Disabled Test',
        'Endpoint Only Test',
        'Zillow Test',
      ]);

      const zillowSummary = items.find((item) => item.id === zillow.id);
      expect(zillowSummary).toEqual({
        id: zillow.id,
        name: 'Zillow Test',
        enabled: true,
        status: 'CONNECTED',
        lastSync: null,
        monthlyFee: 99,
        hasCredentials: true,
        feedConfigured: true,
      });

      const apartmentsSummary = items.find((item) => item.id === apartments.id);
      expect(apartmentsSummary.hasCredentials).toBe(true);
      expect(apartmentsSummary.feedConfigured).toBe(false);

      const endpointOnlySummary = items.find((item) => item.id === endpointOnly.id);
      expect(endpointOnlySummary.hasCredentials).toBe(false);
      expect(endpointOnlySummary.feedConfigured).toBe(false);

      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain('apiKey');
      expect(serialized).not.toContain('apiSecret');
      expect(serialized).not.toContain('feedEndpoint');
      expect(serialized).not.toContain(FEED_SECRET);
      expect(serialized).not.toContain('zillow-api-key-do-not-leak');
      expect(serialized).not.toContain('disabled-secret-do-not-leak');
    });
  });

  describe('POST /channels', () => {
    it('rejects anonymous callers', async () => {
      const res = await request(app).post(API + '/channels').send({
        name: 'New Channel',
        feedEndpoint: 'https://new.example.com/feed',
        apiSecret: '0123456789abcdef',
      });
      expect(res.status).toBe(401);
    });

    it('rejects non-admin managers', async () => {
      const res = await request(app)
        .post(API + '/channels')
        .set(bearer(ownerToken))
        .send({
          name: 'New Channel',
          feedEndpoint: 'https://new.example.com/feed',
          apiSecret: '0123456789abcdef',
        });
      expect(res.status).toBe(403);
      expect(await prisma.syndicationPlatform.count({ where: { name: 'New Channel' } })).toBe(0);
    });

    it('creates a DISCONNECTED channel for an admin and never echoes the secret', async () => {
      const res = await request(app)
        .post(API + '/channels')
        .set(bearer(adminToken))
        .send({
          name: 'New Channel',
          feedEndpoint: 'https://new.example.com/feed',
          apiSecret: '0123456789abcdef',
        });

      expect(res.status).toBe(201);
      const channel = res.body.data.channel;
      expect(channel).toEqual({
        id: expect.any(String),
        name: 'New Channel',
        enabled: true,
        status: 'DISCONNECTED',
        lastSync: null,
        monthlyFee: null,
        hasCredentials: true,
        feedConfigured: true,
      });
      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain('0123456789abcdef');
      expect(serialized).not.toContain('feedEndpoint');

      const stored = await prisma.syndicationPlatform.findUnique({ where: { id: channel.id } });
      expect(stored?.enabled).toBe(true);
      expect(stored?.apiKey).toBeNull();
      expect(stored?.config).toEqual({ feedEndpoint: 'https://new.example.com/feed' });
    });

    it('rejects a duplicate channel name with 409', async () => {
      const first = await request(app)
        .post(API + '/channels')
        .set(bearer(adminToken))
        .send({
          name: 'Duplicate Channel',
          feedEndpoint: 'https://new.example.com/feed',
          apiSecret: '0123456789abcdef',
        });
      expect(first.status).toBe(201);

      const second = await request(app)
        .post(API + '/channels')
        .set(bearer(adminToken))
        .send({
          name: 'Duplicate Channel',
          feedEndpoint: 'https://other.example.com/feed',
          apiSecret: 'fedcba9876543210',
        });
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('CHANNEL_EXISTS');
    });

    it('rejects a non-http endpoint with 400', async () => {
      const res = await request(app)
        .post(API + '/channels')
        .set(bearer(adminToken))
        .send({
          name: 'Bad Endpoint',
          feedEndpoint: 'ftp://new.example.com/feed',
          apiSecret: '0123456789abcdef',
        });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_FEED_ENDPOINT');
      expect(await prisma.syndicationPlatform.count({ where: { name: 'Bad Endpoint' } })).toBe(0);
    });

    it('rejects a short secret with 400', async () => {
      const res = await request(app)
        .post(API + '/channels')
        .set(bearer(adminToken))
        .send({
          name: 'Short Secret',
          feedEndpoint: 'https://new.example.com/feed',
          apiSecret: 'too-short',
        });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_SECRET');
    });

    it('reports the created channel as feedConfigured on the next listing', async () => {
      const created = await request(app)
        .post(API + '/channels')
        .set(bearer(adminToken))
        .send({
          name: 'Listed Channel',
          feedEndpoint: 'https://listed.example.com/feed',
          apiSecret: '0123456789abcdef',
        });
      expect(created.status).toBe(201);

      const list = await request(app).get(API + '/channels').set(bearer(ownerToken));
      const summary = (list.body.data.items as any[]).find(
        (item) => item.id === created.body.data.channel.id
      );
      expect(summary.feedConfigured).toBe(true);
      expect(summary.status).toBe('DISCONNECTED');
    });
  });

  describe('publications', () => {
    it('forbids a manager who does not own the rental', async () => {
      const res = await request(app)
        .get(publicationsUrl(rental.id))
        .set(bearer(otherToken));
      expect(res.status).toBe(403);
    });

    it('lists publications with channel names for the owner', async () => {
      await prisma.listingPublication.create({
        data: {
          rentalId: rental.id,
          platformId: zillow.id,
          status: 'PUBLISHED',
          externalId: 'ext-existing',
          publishedAt: new Date(),
          createdById: owner.id,
        },
      });

      const res = await request(app).get(publicationsUrl(rental.id)).set(bearer(ownerToken));
      expect(res.status).toBe(200);
      expect(res.body.data.items).toHaveLength(1);
      expect(res.body.data.items[0].platform).toEqual({ id: zillow.id, name: 'Zillow Test' });
      expect(res.body.data.items[0].externalId).toBe('ext-existing');
    });
  });

  describe('publish', () => {
    it('refuses an unconfigured channel without calling the partner', async () => {
      const res = await request(app)
        .post(publishUrl(rental.id, apartments.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('FEED_NOT_CONFIGURED');
      expect(res.body.error.message).toBe('This channel has no feed endpoint configured.');
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(
        await prisma.listingPublication.count({
          where: { rentalId: rental.id, platformId: apartments.id },
        })
      ).toBe(0);
    });

    it('refuses a disabled channel with CHANNEL_DISABLED', async () => {
      const res = await request(app)
        .post(publishUrl(rental.id, disabled.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('CHANNEL_DISABLED');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('refuses an inactive rental with LISTING_NOT_PUBLISHABLE', async () => {
      const res = await request(app)
        .post(publishUrl(inactiveRental.id, zillow.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('LISTING_NOT_PUBLISHABLE');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('publishes with a correctly signed payload and persists the external id', async () => {
      fetchSpy.mockResolvedValue(
        jsonResponse(200, {
          externalId: 'ext-abc-123',
          externalUrl: 'https://partner.example.com/listings/ext-abc-123',
        })
      );

      const res = await request(app)
        .post(publishUrl(rental.id, zillow.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(200);
      const publication = res.body.data.publication;
      expect(publication.status).toBe('PUBLISHED');
      expect(publication.externalId).toBe('ext-abc-123');
      expect(publication.externalUrl).toBe(
        'https://partner.example.com/listings/ext-abc-123'
      );

      const stored = await prisma.listingPublication.findUnique({
        where: { rentalId_platformId: { rentalId: rental.id, platformId: zillow.id } },
      });
      expect(stored?.status).toBe('PUBLISHED');
      expect(stored?.externalId).toBe('ext-abc-123');
      expect(stored?.publishedAt).not.toBeNull();
      expect(stored?.lastError).toBeNull();

      const channelAfter = await prisma.syndicationPlatform.findUnique({ where: { id: zillow.id } });
      expect(channelAfter?.status).toBe('CONNECTED');
      expect(channelAfter?.lastSync).not.toBeNull();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0] as [string, any];
      expect(url).toBe(FEED_ENDPOINT);
      expect(init.method).toBe('POST');

      const bodyString = init.body as string;
      const expectedSignature =
        'sha256=' + createHmac('sha256', FEED_SECRET).update(bodyString).digest('hex');
      expect(init.headers['X-PF-Signature']).toBe(expectedSignature);
      expect(init.headers['X-PF-Platform']).toBe(zillow.id);
      expect(init.headers['X-PF-Event']).toBe('listing.publish');
      expect(init.headers['Content-Type']).toBe('application/json');

      const parsed = JSON.parse(bodyString);
      expect(parsed.event).toBe('listing.publish');
      expect(parsed.platformId).toBe(zillow.id);
      expect(parsed.listing.id).toBe(rental.id);
      expect(parsed.listing.title).toBe(rental.title);
      expect(Number(parsed.listing.rent)).toBe(rental.rent);
      expect(parsed.listing.address).toBe(rental.address);

      const audit = await prisma.auditEntry.findFirst({
        where: { action: 'LISTING_PUBLISHED', entityId: stored!.id },
      });
      expect(audit).not.toBeNull();
      expect(audit?.severity).toBe('INFO');
      expect(audit?.entityType).toBe('ListingPublication');
      expect(audit?.correlationId).toBe(rental.id);
    });

    it('records FAILED and returns 502 without leaking partner details on a 500', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(500, { error: PARTNER_FAILURE_BODY }));

      const res = await request(app)
        .post(publishUrl(rental.id, zillow.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe('FEED_UNAVAILABLE');
      expect(res.body.error.message).toBe(FEED_UNAVAILABLE_MESSAGE);

      const stored = await prisma.listingPublication.findUnique({
        where: { rentalId_platformId: { rentalId: rental.id, platformId: zillow.id } },
      });
      expect(stored?.status).toBe('FAILED');
      expect(stored?.lastError).toBe(PUBLISH_FAILED_MESSAGE);
      expect(stored?.externalId).toBeNull();

      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain(PARTNER_FAILURE_BODY);
      expect(serialized).not.toContain(FEED_SECRET);

      const audit = await prisma.auditEntry.findFirst({
        where: { action: 'LISTING_PUBLISH_FAILED', entityId: stored!.id },
      });
      expect(audit).not.toBeNull();
      expect(audit?.severity).toBe('WARNING');
    });

    it('records FAILED on a network rejection and returns 502', async () => {
      fetchSpy.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:9'));

      const res = await request(app)
        .post(publishUrl(rental.id, zillow.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe('FEED_UNAVAILABLE');
      expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');

      const stored = await prisma.listingPublication.findUnique({
        where: { rentalId_platformId: { rentalId: rental.id, platformId: zillow.id } },
      });
      expect(stored?.status).toBe('FAILED');
      expect(stored?.lastError).toBe(PUBLISH_FAILED_MESSAGE);
    });
  });

  describe('withdraw', () => {
    it('refuses to withdraw a publication that is not PUBLISHED', async () => {
      await prisma.listingPublication.create({
        data: { rentalId: rental.id, platformId: zillow.id, status: 'PENDING' },
      });

      const res = await request(app)
        .post(withdrawUrl(rental.id, zillow.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('NOT_PUBLISHED');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('returns 404 when the rental was never sent to the channel', async () => {
      const res = await request(app)
        .post(withdrawUrl(rental.id, zillow.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('PUBLICATION_NOT_FOUND');
    });

    it('withdraws with a signed listing.withdraw payload', async () => {
      await prisma.listingPublication.create({
        data: {
          rentalId: rental.id,
          platformId: zillow.id,
          status: 'PUBLISHED',
          externalId: 'ext-withdraw-me',
          publishedAt: new Date(),
          createdById: owner.id,
        },
      });
      fetchSpy.mockResolvedValue(jsonResponse(200, { externalId: 'ext-withdraw-me' }));

      const res = await request(app)
        .post(withdrawUrl(rental.id, zillow.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(200);
      expect(res.body.data.publication.status).toBe('WITHDRAWN');

      const [url, init] = fetchSpy.mock.calls[0] as [string, any];
      expect(url).toBe(FEED_ENDPOINT);
      const bodyString = init.body as string;
      expect(init.headers['X-PF-Signature']).toBe(
        'sha256=' + createHmac('sha256', FEED_SECRET).update(bodyString).digest('hex')
      );
      expect(init.headers['X-PF-Event']).toBe('listing.withdraw');
      const parsed = JSON.parse(bodyString);
      expect(parsed.event).toBe('listing.withdraw');
      expect(parsed.externalId).toBe('ext-withdraw-me');
      expect(parsed.rentalId).toBe(rental.id);

      const stored = await prisma.listingPublication.findUnique({
        where: { rentalId_platformId: { rentalId: rental.id, platformId: zillow.id } },
      });
      expect(stored?.status).toBe('WITHDRAWN');
      expect(stored?.lastAttemptAt).not.toBeNull();

      const audit = await prisma.auditEntry.findFirst({
        where: { action: 'LISTING_WITHDRAWN', entityId: stored!.id },
      });
      expect(audit).not.toBeNull();
    });

    it('keeps the listing PUBLISHED when the partner cannot be reached', async () => {
      await prisma.listingPublication.create({
        data: {
          rentalId: rental.id,
          platformId: zillow.id,
          status: 'PUBLISHED',
          externalId: 'ext-still-live',
          publishedAt: new Date(),
        },
      });
      fetchSpy.mockResolvedValue(jsonResponse(503, { error: 'unavailable' }));

      const res = await request(app)
        .post(withdrawUrl(rental.id, zillow.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe('FEED_UNAVAILABLE');

      const stored = await prisma.listingPublication.findUnique({
        where: { rentalId_platformId: { rentalId: rental.id, platformId: zillow.id } },
      });
      // An undelivered withdrawal must not look withdrawn.
      expect(stored?.status).toBe('PUBLISHED');
      expect(stored?.externalId).toBe('ext-still-live');
    });
  });

  describe('performance', () => {
    async function seedPublishedChannel(platformId: string, externalId: string) {
      return prisma.listingPublication.create({
        data: {
          rentalId: rental.id,
          platformId,
          status: 'PUBLISHED',
          externalId,
          publishedAt: new Date(),
        },
      });
    }

    it('reports partner-only totals and names channels without data', async () => {
      const zillowPublication = await seedPublishedChannel(zillow.id, 'ext-perf-z');
      await seedPublishedChannel(apartments.id, 'ext-perf-a');

      await prisma.listingPerformanceEvent.createMany({
        data: [
          {
            publicationId: zillowPublication.id,
            rentalId: rental.id,
            platformId: zillow.id,
            type: 'VIEW',
            quantity: 3,
            occurredAt: new Date(Date.now() - 60 * 60 * 1000),
            externalEventId: 'perf-view-1',
          },
          {
            publicationId: zillowPublication.id,
            rentalId: rental.id,
            platformId: zillow.id,
            type: 'INQUIRY',
            quantity: 1,
            occurredAt: new Date(Date.now() - 30 * 60 * 1000),
            externalEventId: 'perf-inquiry-1',
          },
        ],
      });

      const res = await request(app)
        .get(performanceUrl(rental.id))
        .set(bearer(ownerToken));

      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data.totals).toEqual({ VIEW: 3, INQUIRY: 1, SAVED: 0, SHARE: 0, total: 4 });
      expect(data.byChannel).toHaveLength(2);

      const zillowChannel = data.byChannel.find((channel: any) => channel.platformId === zillow.id);
      expect(zillowChannel.platformName).toBe('Zillow Test');
      expect(zillowChannel.VIEW).toBe(3);
      expect(zillowChannel.INQUIRY).toBe(1);
      expect(zillowChannel.SAVED).toBe(0);
      expect(zillowChannel.total).toBe(4);
      expect(typeof zillowChannel.lastEventAt).toBe('string');

      const apartmentsChannel = data.byChannel.find(
        (channel: any) => channel.platformId === apartments.id
      );
      expect(apartmentsChannel.VIEW).toBe(0);
      expect(apartmentsChannel.total).toBe(0);
      expect(apartmentsChannel.lastEventAt).toBeNull();

      expect(data.channelsWithoutData).toEqual(['Apartments Test']);
      expect(data.note).toContain('partner-reported');
      expect(data.days).toBe(30);
    });

    it('excludes events older than the requested window', async () => {
      const publication = await seedPublishedChannel(zillow.id, 'ext-window');

      await prisma.listingPerformanceEvent.createMany({
        data: [
          {
            publicationId: publication.id,
            rentalId: rental.id,
            platformId: zillow.id,
            type: 'VIEW',
            quantity: 1,
            // Pinned explicitly: a DB-defaulted timestamp races the app clock.
            occurredAt: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000),
            externalEventId: 'window-recent',
          },
          {
            publicationId: publication.id,
            rentalId: rental.id,
            platformId: zillow.id,
            type: 'VIEW',
            quantity: 5,
            occurredAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
            externalEventId: 'window-old',
          },
        ],
      });

      const res = await request(app)
        .get(performanceUrl(rental.id) + '?days=7')
        .set(bearer(ownerToken));

      expect(res.status).toBe(200);
      expect(res.body.data.days).toBe(7);
      expect(res.body.data.totals.VIEW).toBe(1);
      expect(res.body.data.totals.total).toBe(1);
    });
  });

  describe('partner webhook', () => {
    const webhookUrl = (platformId: string) => API + '/webhooks/' + platformId;

    function postWebhook(platformId: string, payload: unknown, signature?: string) {
      const raw = JSON.stringify(payload);
      const req = request(app)
        .post(webhookUrl(platformId))
        .set('Content-Type', 'application/json');
      if (signature !== undefined) {
        req.set('X-PF-Signature', signature);
      }
      return req.send(raw);
    }

    async function seedPublication() {
      return prisma.listingPublication.create({
        data: {
          rentalId: rental.id,
          platformId: zillow.id,
          status: 'PUBLISHED',
          externalId: 'ext-webhook',
          publishedAt: new Date(),
        },
      });
    }

    const validEvent = (overrides: Record<string, unknown> = {}) => ({
      eventId: 'evt-1',
      type: 'VIEW',
      rentalId: rental.id,
      occurredAt: new Date(Date.now() - 60 * 1000).toISOString(),
      quantity: 2,
      ...overrides,
    });

    it('rejects a bad signature with 401', async () => {
      await seedPublication();

      const res = await postWebhook(
        zillow.id,
        { events: [validEvent()] },
        'sha256=' + '0'.repeat(64)
      );
      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        success: false,
        error: { code: 'INVALID_SIGNATURE', message: 'Invalid signature.' },
      });
      expect(await prisma.listingPerformanceEvent.count()).toBe(0);
    });

    it('rejects a missing signature with the same 401', async () => {
      await seedPublication();
      const res = await postWebhook(zillow.id, { events: [validEvent()] });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    });

    it('accepts a correctly signed batch', async () => {
      await seedPublication();
      const payload = {
        events: [validEvent({ eventId: 'evt-a' }), validEvent({ eventId: 'evt-b', type: 'INQUIRY', quantity: 1 })],
      };
      const raw = JSON.stringify(payload);

      const res = await postWebhook(zillow.id, payload, signWebhook(FEED_SECRET, raw));

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        data: { accepted: 2, duplicates: 0, rejected: [] },
      });
      expect(await prisma.listingPerformanceEvent.count()).toBe(2);
    });

    it('counts a replayed event as a duplicate and does not insert twice', async () => {
      await seedPublication();
      const payload = { events: [validEvent({ eventId: 'evt-replay' })] };
      const raw = JSON.stringify(payload);
      const signature = signWebhook(FEED_SECRET, raw);

      const first = await postWebhook(zillow.id, payload, signature);
      expect(first.status).toBe(200);
      expect(first.body.data.accepted).toBe(1);

      const second = await postWebhook(zillow.id, payload, signature);
      expect(second.status).toBe(200);
      expect(second.body.data).toEqual({ accepted: 0, duplicates: 1, rejected: [] });
      expect(await prisma.listingPerformanceEvent.count()).toBe(1);
    });

    it('reports events for an unpublished rental as NO_PUBLICATION', async () => {
      await seedPublication();
      const payload = {
        events: [validEvent({ eventId: 'evt-unknown', rentalId: 'unknown-rental-id' })],
      };
      const raw = JSON.stringify(payload);

      const res = await postWebhook(zillow.id, payload, signWebhook(FEED_SECRET, raw));

      expect(res.status).toBe(200);
      expect(res.body.data.accepted).toBe(0);
      expect(res.body.data.rejected).toEqual([
        { eventId: 'evt-unknown', reason: 'NO_PUBLICATION' },
      ]);
    });

    it('rejects an unknown event type without failing the batch', async () => {
      await seedPublication();
      const payload = {
        events: [
          validEvent({ eventId: 'evt-ok' }),
          validEvent({ eventId: 'evt-bad', type: 'CLICK' }),
        ],
      };
      const raw = JSON.stringify(payload);

      const res = await postWebhook(zillow.id, payload, signWebhook(FEED_SECRET, raw));

      expect(res.status).toBe(200);
      expect(res.body.data.accepted).toBe(1);
      expect(res.body.data.rejected).toEqual([{ eventId: 'evt-bad', reason: 'INVALID_TYPE' }]);
    });

    it('tolerates extra fields in the body and in each event', async () => {
      await seedPublication();
      const payload = {
        events: [{ ...validEvent({ eventId: 'evt-junk' }), partnerNote: 'hello' }],
        billing: { ignored: true },
      };
      const raw = JSON.stringify(payload);

      const res = await postWebhook(zillow.id, payload, signWebhook(FEED_SECRET, raw));

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ accepted: 1, duplicates: 0, rejected: [] });
    });

    it('rejects a signed but malformed body with 400', async () => {
      const payload = { notEvents: [] };
      const raw = JSON.stringify(payload);
      const res = await postWebhook(zillow.id, payload, signWebhook(FEED_SECRET, raw));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_PAYLOAD');
    });

    it('does not distinguish an unknown channel from a bad signature', async () => {
      const payload = { events: [validEvent()] };
      const raw = JSON.stringify(payload);
      const res = await postWebhook('not-a-real-platform', payload, signWebhook(FEED_SECRET, raw));
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    });
  });
});
