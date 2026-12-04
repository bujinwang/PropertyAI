/**
 * Contract tests for the dashboard syndication client. The axios instance is
 * mocked, so these assert URL/params/body wiring, envelope unwrapping, and the
 * 409/502 outcomes the page must explain without treating them as crashes.
 */
jest.mock('./api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

import api from './api';
import {
  createChannel,
  getChannels,
  getPerformance,
  listPublications,
  publishListing,
  withdrawListing,
  type ListingPublication,
  type SyndicationPerformance,
} from './syndicationService';

const mockedGet = api.get as unknown as jest.Mock;
const mockedPost = api.post as unknown as jest.Mock;

const envelope = <T>(data: T) => ({ data: { success: true, data } });

const publication: ListingPublication = {
  id: 'publication-1',
  rentalId: 'rental-1',
  platformId: 'platform-1',
  status: 'PUBLISHED',
  externalId: 'ext-1',
  externalUrl: 'https://example.test/listing/1',
  publishedAt: '2026-12-01T10:00:00.000Z',
  lastAttemptAt: '2026-12-01T09:59:00.000Z',
  lastError: null,
  createdAt: '2026-12-01T09:58:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  platform: { id: 'platform-1', name: 'Zillow' },
};

const channel = {
  id: 'platform-1',
  name: 'Zillow',
  enabled: true,
  status: 'CONNECTED' as const,
  lastSync: '2026-12-01T10:00:00.000Z',
  monthlyFee: 299,
  hasCredentials: true,
  feedConfigured: true,
};

const httpError = (status: number, body: unknown) =>
  Object.assign(new Error('Request failed with status code ' + status), {
    response: { status, data: body },
  });

const failure = (code: string, message: string) => ({
  success: false,
  error: { code, message },
});

describe('syndicationService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getChannels', () => {
    it('unwraps the channels array from the envelope', async () => {
      mockedGet.mockResolvedValue(envelope({ channels: [channel] }));

      await expect(getChannels()).resolves.toEqual([channel]);
      expect(mockedGet).toHaveBeenCalledWith('/syndication/channels');
    });

    it('also accepts the implemented backend data.items shape', async () => {
      mockedGet.mockResolvedValue(envelope({ items: [channel] }));

      await expect(getChannels()).resolves.toEqual([channel]);
    });

    it('throws the backend message when the envelope is a failure', async () => {
      mockedGet.mockResolvedValue({
        data: { success: false, message: 'Channels are unavailable' },
      });

      await expect(getChannels()).rejects.toThrow('Channels are unavailable');
    });
  });

  describe('listPublications', () => {
    it('unwraps items and URL-encodes the rental id', async () => {
      mockedGet.mockResolvedValue(envelope({ items: [publication] }));

      await expect(listPublications('rental/1')).resolves.toEqual([publication]);
      expect(mockedGet).toHaveBeenCalledWith(
        '/syndication/rentals/rental%2F1/publications'
      );
    });

    it('throws when the request fails', async () => {
      mockedGet.mockRejectedValue(httpError(500, { success: false }));

      await expect(listPublications('rental-1')).rejects.toBeTruthy();
    });

    it('surfaces the backend error envelope message on a read failure', async () => {
      mockedGet.mockResolvedValue({
        data: failure('RENTAL_NOT_FOUND', 'Rental not found.'),
      });

      await expect(listPublications('rental-1')).rejects.toThrow('Rental not found.');
    });
  });

  describe('publishListing', () => {
    it('posts only the path (no rental facts in the body) and unwraps the publication', async () => {
      mockedPost.mockResolvedValue(envelope({ publication }));

      await expect(publishListing('rental-1', 'platform-1')).resolves.toEqual({
        outcome: 'success',
        publication,
      });
      expect(mockedPost).toHaveBeenCalledWith(
        '/syndication/rentals/rental-1/publications/platform-1/publish'
      );
      expect(mockedPost.mock.calls[0]).toHaveLength(1);
    });

    it('maps 409 FEED_NOT_CONFIGURED to a conflict outcome', async () => {
      mockedPost.mockRejectedValue(
        httpError(409, failure('FEED_NOT_CONFIGURED', 'The feed is not configured.'))
      );

      await expect(publishListing('rental-1', 'platform-1')).resolves.toEqual({
        outcome: 'conflict',
        code: 'FEED_NOT_CONFIGURED',
        message: 'The feed is not configured.',
      });
    });

    it('maps 409 CHANNEL_DISABLED to a conflict outcome', async () => {
      mockedPost.mockRejectedValue(
        httpError(409, failure('CHANNEL_DISABLED', 'This channel is disabled.'))
      );

      await expect(publishListing('rental-1', 'platform-1')).resolves.toEqual({
        outcome: 'conflict',
        code: 'CHANNEL_DISABLED',
        message: 'This channel is disabled.',
      });
    });

    it('maps 409 LISTING_NOT_PUBLISHABLE to a conflict outcome', async () => {
      mockedPost.mockRejectedValue(
        httpError(409, failure('LISTING_NOT_PUBLISHABLE', 'Listing is not active.'))
      );

      const result = await publishListing('rental-1', 'platform-1');

      expect(result.outcome).toBe('conflict');
      if (result.outcome === 'conflict') {
        expect(result.code).toBe('LISTING_NOT_PUBLISHABLE');
        expect(result.message).toBe('Listing is not active.');
      }
    });

    it('maps 502 FEED_UNAVAILABLE to an unavailable outcome, not an error', async () => {
      mockedPost.mockRejectedValue(
        httpError(502, failure('FEED_UNAVAILABLE', 'Zillow feed timed out.'))
      );

      await expect(publishListing('rental-1', 'platform-1')).resolves.toEqual({
        outcome: 'unavailable',
        code: 'FEED_UNAVAILABLE',
        message: 'Zillow feed timed out.',
      });
    });

    it('maps 401 to forbidden with a session message', async () => {
      mockedPost.mockRejectedValue(httpError(401, { success: false }));

      const result = await publishListing('rental-1', 'platform-1');

      expect(result.outcome).toBe('forbidden');
      if (result.outcome === 'forbidden') {
        expect(result.message).toMatch(/session/i);
      }
    });

    it('maps 403 to forbidden and keeps the backend message', async () => {
      mockedPost.mockRejectedValue(
        httpError(403, failure('FORBIDDEN', 'You cannot publish this rental.'))
      );

      await expect(publishListing('rental-1', 'platform-1')).resolves.toEqual({
        outcome: 'forbidden',
        message: 'You cannot publish this rental.',
      });
    });

    it('maps 404 to notFound', async () => {
      mockedPost.mockRejectedValue(
        httpError(404, failure('NOT_FOUND', 'Platform not found.'))
      );

      await expect(publishListing('rental-1', 'missing')).resolves.toEqual({
        outcome: 'notFound',
        message: 'Platform not found.',
      });
    });

    it('reports an unexpected success:false body as an error', async () => {
      mockedPost.mockResolvedValue({ data: { success: false, message: 'Nope' } });

      await expect(publishListing('rental-1', 'platform-1')).resolves.toEqual({
        outcome: 'error',
        status: null,
        message: 'Nope',
      });
    });
  });

  describe('withdrawListing', () => {
    it('posts only the path and unwraps the withdrawn publication', async () => {
      mockedPost.mockResolvedValue(
        envelope({ publication: { ...publication, status: 'WITHDRAWN' } })
      );

      const result = await withdrawListing('rental-1', 'platform-1');

      expect(result.outcome).toBe('success');
      if (result.outcome === 'success') {
        expect(result.publication.status).toBe('WITHDRAWN');
      }
      expect(mockedPost).toHaveBeenCalledWith(
        '/syndication/rentals/rental-1/publications/platform-1/withdraw'
      );
      expect(mockedPost.mock.calls[0]).toHaveLength(1);
    });

    it('maps 409 NOT_PUBLISHED to a conflict outcome', async () => {
      mockedPost.mockRejectedValue(
        httpError(409, failure('NOT_PUBLISHED', 'This listing is not published.'))
      );

      await expect(withdrawListing('rental-1', 'platform-1')).resolves.toEqual({
        outcome: 'conflict',
        code: 'NOT_PUBLISHED',
        message: 'This listing is not published.',
      });
    });
  });

  describe('getPerformance', () => {
    const performance: SyndicationPerformance = {
      window: {
        from: '2026-11-01T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
        days: 30,
      },
      totals: { VIEW: 120, INQUIRY: 8, SAVED: 4, SHARE: 2 },
      byChannel: [
        {
          platformId: 'platform-1',
          name: 'Zillow',
          VIEW: 120,
          INQUIRY: 8,
          SAVED: 4,
          SHARE: 2,
          lastEventAt: '2026-11-30T18:00:00.000Z',
        },
      ],
      channelsWithoutData: ['platform-2'],
      note: 'Counts only events the channels reported back.',
    };

    it('defaults to a 30-day window and passes the payload through, including channelsWithoutData', async () => {
      mockedGet.mockResolvedValue(envelope(performance));

      await expect(getPerformance('rental-1')).resolves.toEqual(performance);
      expect(mockedGet).toHaveBeenCalledWith(
        '/syndication/rentals/rental-1/performance',
        { params: { days: 30 } }
      );
    });

    it('forwards an explicit days window', async () => {
      mockedGet.mockResolvedValue(envelope({ ...performance, window: { ...performance.window, days: 7 } }));

      const result = await getPerformance('rental/1', 7);

      expect(result.window.days).toBe(7);
      expect(mockedGet).toHaveBeenCalledWith(
        '/syndication/rentals/rental%2F1/performance',
        { params: { days: 7 } }
      );
    });

    it('normalizes the implemented flat payload (platformName, name-based channelsWithoutData, derived window end)', async () => {
      mockedGet.mockResolvedValue(
        envelope({
          rentalId: 'rental-1',
          days: 30,
          from: '2026-11-01T00:00:00.000Z',
          totals: { VIEW: 120, INQUIRY: 8, SAVED: 4, SHARE: 2, total: 134 },
          byChannel: [
            {
              platformId: 'platform-1',
              platformName: 'Zillow',
              VIEW: 120,
              INQUIRY: 8,
              SAVED: 4,
              SHARE: 2,
              total: 134,
              lastEventAt: '2026-11-30T18:00:00.000Z',
            },
            {
              platformId: 'platform-2',
              platformName: 'Apartments.com',
              VIEW: 0,
              INQUIRY: 0,
              SAVED: 0,
              SHARE: 0,
              total: 0,
              lastEventAt: null,
            },
          ],
          channelsWithoutData: ['Apartments.com'],
          note: 'Counts are partner-reported events only.',
        })
      );

      const result = await getPerformance('rental-1');

      expect(result.window).toEqual({
        from: '2026-11-01T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
        days: 30,
      });
      expect(result.totals).toEqual({ VIEW: 120, INQUIRY: 8, SAVED: 4, SHARE: 2 });
      expect(result.byChannel).toEqual([
        {
          platformId: 'platform-1',
          name: 'Zillow',
          VIEW: 120,
          INQUIRY: 8,
          SAVED: 4,
          SHARE: 2,
          lastEventAt: '2026-11-30T18:00:00.000Z',
        },
        {
          platformId: 'platform-2',
          name: 'Apartments.com',
          VIEW: 0,
          INQUIRY: 0,
          SAVED: 0,
          SHARE: 0,
          lastEventAt: null,
        },
      ]);
      expect(result.channelsWithoutData).toEqual(['platform-2']);
      expect(result.note).toBe('Counts are partner-reported events only.');
    });
  });

  describe('createChannel', () => {
    const payload = {
      name: 'Zillow',
      feedEndpoint: 'https://feeds.example.test/zillow',
      apiSecret: 'super-secret',
    };

    it('posts the configuration and unwraps the new channel', async () => {
      mockedPost.mockResolvedValue(
        envelope({ channel: { ...channel, status: 'DISCONNECTED' } })
      );

      await expect(createChannel(payload)).resolves.toEqual({
        outcome: 'success',
        channel: { ...channel, status: 'DISCONNECTED' },
      });
      expect(mockedPost).toHaveBeenCalledWith('/syndication/channels', payload);
    });

    it('maps 409 CHANNEL_EXISTS to a conflict outcome', async () => {
      mockedPost.mockRejectedValue(
        httpError(409, failure('CHANNEL_EXISTS', 'A channel named Zillow already exists.'))
      );

      await expect(createChannel(payload)).resolves.toEqual({
        outcome: 'conflict',
        code: 'CHANNEL_EXISTS',
        message: 'A channel named Zillow already exists.',
      });
    });

    it('maps 400 validation to an invalid outcome', async () => {
      mockedPost.mockRejectedValue(
        httpError(400, failure('VALIDATION_ERROR', 'feedEndpoint must be an https URL.'))
      );

      await expect(createChannel(payload)).resolves.toEqual({
        outcome: 'invalid',
        code: 'VALIDATION_ERROR',
        message: 'feedEndpoint must be an https URL.',
      });
    });

    it('maps 403 to forbidden for non-admins', async () => {
      mockedPost.mockRejectedValue(httpError(403, { success: false }));

      const result = await createChannel(payload);

      expect(result.outcome).toBe('forbidden');
      if (result.outcome === 'forbidden') {
        expect(result.message).toMatch(/administrator/i);
      }
    });
  });
});
