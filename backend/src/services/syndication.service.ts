import {
  ListingEventType,
  Prisma,
  PublicationStatus,
  SyndicationPlatform,
} from '@prisma/client';
import { prisma } from '../config/database';
import {
  buildListingPayload,
  buildWithdrawPayload,
  FeedError,
  postToFeed,
  resolveFeedConfig,
} from './syndicationFeed';

/**
 * Listing syndication ledger.
 *
 * THE CONTRACT
 * ------------
 * A publication row exists only because this service tried to contact a real
 * partner. There is no timer, no fabricated "connected" state, and no success
 * without an external id from the partner. A failed attempt is recorded as
 * FAILED with a fixed, sanitized error; a withdrawal that cannot be delivered
 * leaves the row PUBLISHED, because an undelivered withdrawal must not look
 * withdrawn.
 *
 * Performance data is partner-reported only. A channel that has published a
 * rental but never sent an event is reported under `channelsWithoutData`
 * rather than being given invented impressions.
 */

/** Public 502 sentence. Fixed so a partner's internals can never leak through. */
export const FEED_UNAVAILABLE_MESSAGE = 'The listing channel is unavailable right now.';
/** Persisted on a failed publish. Fixed and sanitized. */
export const PUBLISH_FAILED_MESSAGE = 'The listing channel did not accept this listing.';
/** Persisted on a failed withdrawal; the row itself stays PUBLISHED. */
export const WITHDRAW_FAILED_MESSAGE = 'The listing channel did not confirm the withdrawal.';

const MAX_EVENT_QUANTITY = 100_000;
const EVENT_CLOCK_SKEW_MS = 5 * 60 * 1000;
const DEFAULT_PERFORMANCE_DAYS = 30;
const MAX_PERFORMANCE_DAYS = 365;

const LISTING_EVENT_TYPES: readonly ListingEventType[] = [
  'VIEW',
  'INQUIRY',
  'SAVED',
  'SHARE',
];

/** Error the HTTP layer knows how to render: status + stable code + message. */
export class SyndicationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'SyndicationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** The only fields a channel may expose. Secrets and config never leave here. */
export interface ChannelSummary {
  id: string;
  name: string;
  enabled: boolean;
  status: SyndicationPlatform['status'];
  lastSync: Date | null;
  monthlyFee: number | null;
  hasCredentials: boolean;
  feedConfigured: boolean;
}

export interface PublicationSummary {
  id: string;
  rentalId: string;
  platformId: string;
  status: PublicationStatus;
  externalId: string | null;
  externalUrl: string | null;
  publishedAt: Date | null;
  lastAttemptAt: Date | null;
  lastError: string | null;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
  platform: { id: string; name: string };
}

export interface PerformanceChannel {
  platformId: string;
  platformName: string;
  VIEW: number;
  INQUIRY: number;
  SAVED: number;
  SHARE: number;
  total: number;
  lastEventAt: string | null;
}

export interface ListingPerformance {
  rentalId: string;
  days: number;
  from: string;
  totals: {
    VIEW: number;
    INQUIRY: number;
    SAVED: number;
    SHARE: number;
    total: number;
  };
  byChannel: PerformanceChannel[];
  channelsWithoutData: string[];
  note: string;
}

export interface IngestRejection {
  eventId: string;
  reason: string;
}

export interface IngestResult {
  accepted: number;
  duplicates: number;
  rejected: IngestRejection[];
}

export interface CreateChannelInput {
  name: unknown;
  feedEndpoint: unknown;
  apiSecret: unknown;
}

interface NormalizedEvent {
  externalEventId: string;
  type: ListingEventType;
  rentalId: string;
  occurredAt: Date;
  quantity: number;
}

const PERFORMANCE_NOTE =
  'Counts are partner-reported events only. A channel listed under channelsWithoutData has not reported any.';

type PublicationWithPlatform = Prisma.ListingPublicationGetPayload<{
  include: { Platform: { select: { id: true; name: true } } };
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function projectChannel(platform: SyndicationPlatform): ChannelSummary {
  return {
    id: platform.id,
    name: platform.name,
    enabled: platform.enabled,
    status: platform.status,
    lastSync: platform.lastSync,
    monthlyFee: platform.monthlyFee,
    hasCredentials: Boolean(platform.apiKey || platform.apiSecret),
    feedConfigured: resolveFeedConfig(platform) !== null,
  };
}

function projectPublication(row: PublicationWithPlatform): PublicationSummary {
  return {
    id: row.id,
    rentalId: row.rentalId,
    platformId: row.platformId,
    status: row.status,
    externalId: row.externalId,
    externalUrl: row.externalUrl,
    publishedAt: row.publishedAt,
    lastAttemptAt: row.lastAttemptAt,
    lastError: row.lastError,
    createdById: row.createdById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    platform: { id: row.Platform.id, name: row.Platform.name },
  };
}

function clampDays(value: unknown): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric)) return DEFAULT_PERFORMANCE_DAYS;
  return Math.min(MAX_PERFORMANCE_DAYS, Math.max(1, Math.trunc(numeric)));
}

/**
 * Auditing goes straight to the AuditEntry table because the required
 * `correlationId` (the rental id) is not part of auditService.logEvent's
 * accepted shape. Failure is logged and swallowed: a partner call that
 * succeeded must not be reported as failed because the audit write raced.
 */
async function writeSyndicationAudit(input: {
  action: string;
  severity: 'INFO' | 'WARNING';
  userId?: string | null;
  publicationId: string;
  rentalId: string;
  platformId: string;
}): Promise<void> {
  try {
    await prisma.auditEntry.create({
      data: {
        userId: input.userId ?? undefined,
        action: input.action,
        entityType: 'ListingPublication',
        entityId: input.publicationId,
        severity: input.severity,
        correlationId: input.rentalId,
        details: {
          rentalId: input.rentalId,
          platformId: input.platformId,
        } as Prisma.InputJsonValue,
      },
    });
  } catch (error) {
    console.error('Failed to persist listing-syndication audit entry:', error);
  }
}

function normalizeEvent(raw: unknown): NormalizedEvent | { eventId: string; reason: string } {
  if (!isRecord(raw)) {
    return { eventId: '', reason: 'INVALID_EVENT' };
  }

  const eventId = nonEmptyString(raw.eventId);
  if (!eventId) {
    return { eventId: '', reason: 'INVALID_EVENT' };
  }

  const type = raw.type;
  if (typeof type !== 'string' || !LISTING_EVENT_TYPES.includes(type as ListingEventType)) {
    return { eventId, reason: 'INVALID_TYPE' };
  }

  const rentalId = nonEmptyString(raw.rentalId);
  if (!rentalId) {
    return { eventId, reason: 'INVALID_RENTAL' };
  }

  const occurredAtRaw = raw.occurredAt;
  if (typeof occurredAtRaw !== 'string' || occurredAtRaw.trim() === '') {
    return { eventId, reason: 'INVALID_OCCURRED_AT' };
  }
  const occurredAtMs = Date.parse(occurredAtRaw);
  if (!Number.isFinite(occurredAtMs)) {
    return { eventId, reason: 'INVALID_OCCURRED_AT' };
  }
  if (occurredAtMs > Date.now() + EVENT_CLOCK_SKEW_MS) {
    // A partner cannot report an event that has not happened yet.
    return { eventId, reason: 'INVALID_OCCURRED_AT' };
  }

  let quantity = 1;
  if (raw.quantity !== undefined && raw.quantity !== null) {
    const candidate = raw.quantity;
    if (
      typeof candidate !== 'number' ||
      !Number.isInteger(candidate) ||
      candidate < 1 ||
      candidate > MAX_EVENT_QUANTITY
    ) {
      return { eventId, reason: 'INVALID_QUANTITY' };
    }
    quantity = candidate;
  }

  return {
    externalEventId: eventId,
    type: type as ListingEventType,
    rentalId,
    occurredAt: new Date(occurredAtMs),
    quantity,
  };
}

function isRejection(
  value: NormalizedEvent | { eventId: string; reason: string }
): value is { eventId: string; reason: string } {
  return 'reason' in value;
}

export class SyndicationService {
  /** Every channel, ordered by name, with secrets and config stripped. */
  async listChannels(): Promise<ChannelSummary[]> {
    const platforms = await prisma.syndicationPlatform.findMany({ orderBy: { name: 'asc' } });
    return platforms.map(projectChannel);
  }

  /**
   * Create a channel from an admin-supplied endpoint + secret.
   *
   * The row starts DISCONNECTED: creating an endpoint is not evidence that the
   * partner answers. `status` only becomes CONNECTED after a publish attempt
   * succeeds (and the publication row's publishedAt is the real proof of that).
   */
  async createChannel(input: CreateChannelInput): Promise<ChannelSummary> {
    const name = nonEmptyString(input.name);
    if (!name || name.length < 2 || name.length > 80) {
      throw new SyndicationError(
        400,
        'INVALID_NAME',
        'Channel name must be between 2 and 80 characters.'
      );
    }

    const feedEndpoint = nonEmptyString(input.feedEndpoint);
    if (!feedEndpoint) {
      throw new SyndicationError(
        400,
        'INVALID_FEED_ENDPOINT',
        'Feed endpoint must be an http or https URL.'
      );
    }
    let parsedEndpoint: URL;
    try {
      parsedEndpoint = new URL(feedEndpoint);
    } catch {
      throw new SyndicationError(
        400,
        'INVALID_FEED_ENDPOINT',
        'Feed endpoint must be an http or https URL.'
      );
    }
    if (parsedEndpoint.protocol !== 'http:' && parsedEndpoint.protocol !== 'https:') {
      throw new SyndicationError(
        400,
        'INVALID_FEED_ENDPOINT',
        'Feed endpoint must be an http or https URL.'
      );
    }

    const apiSecret = nonEmptyString(input.apiSecret);
    if (!apiSecret || apiSecret.length < 16) {
      throw new SyndicationError(
        400,
        'INVALID_SECRET',
        'API secret must be at least 16 characters.'
      );
    }

    try {
      const platform = await prisma.syndicationPlatform.create({
        data: {
          name,
          enabled: true,
          status: 'DISCONNECTED',
          config: { feedEndpoint },
          apiKey: null,
          apiSecret,
        },
      });
      return projectChannel(platform);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new SyndicationError(409, 'CHANNEL_EXISTS', 'A channel with that name already exists.');
      }
      throw error;
    }
  }

  /** Publications for one rental, newest first, each with its channel name. */
  async listPublications(rentalId: string): Promise<PublicationSummary[]> {
    const rows = await prisma.listingPublication.findMany({
      where: { rentalId },
      include: { Platform: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(projectPublication);
  }

  /**
   * Publish one rental to one channel.
   *
   * Preconditions are checked before any state is written, then the attempt is
   * recorded (PENDING + lastAttemptAt) BEFORE the partner is called, so an
   * interrupted call still leaves an audit-visible attempt.
   */
  async publish(
    rentalId: string,
    platformId: string,
    actor?: string
  ): Promise<PublicationSummary> {
    const rental = await prisma.rental.findUnique({ where: { id: rentalId } });
    if (!rental) {
      throw new SyndicationError(404, 'RENTAL_NOT_FOUND', 'Rental not found.');
    }

    const platform = await prisma.syndicationPlatform.findUnique({ where: { id: platformId } });
    if (!platform) {
      throw new SyndicationError(404, 'PLATFORM_NOT_FOUND', 'Listing channel not found.');
    }

    if (!platform.enabled) {
      throw new SyndicationError(409, 'CHANNEL_DISABLED', 'This listing channel is disabled.');
    }

    if (!rental.isActive || rental.status !== 'ACTIVE') {
      throw new SyndicationError(
        409,
        'LISTING_NOT_PUBLISHABLE',
        'This rental is not publishable right now.'
      );
    }

    const feedConfig = resolveFeedConfig(platform);
    if (!feedConfig) {
      throw new SyndicationError(
        409,
        'FEED_NOT_CONFIGURED',
        'This channel has no feed endpoint configured.'
      );
    }

    const attemptAt = new Date();
    const row = await prisma.listingPublication.upsert({
      where: { rentalId_platformId: { rentalId, platformId } },
      create: {
        rentalId,
        platformId,
        status: 'PENDING',
        createdById: actor,
        lastAttemptAt: attemptAt,
      },
      update: {
        status: 'PENDING',
        lastAttemptAt: attemptAt,
        lastError: null,
      },
    });

    try {
      const result = await postToFeed(feedConfig, buildListingPayload(rental, platformId));
      const published = await prisma.listingPublication.update({
        where: { id: row.id },
        data: {
          status: 'PUBLISHED',
          externalId: result.externalId,
          externalUrl: result.externalUrl ?? null,
          publishedAt: new Date(),
          lastAttemptAt: attemptAt,
          lastError: null,
        },
        include: { Platform: { select: { id: true, name: true } } },
      });

      // A successful partner push is the only evidence that the channel is
      // reachable, so the channel's own status catches up to the ledger here.
      // A failure to persist that cosmetic status must not fail the publish.
      await prisma.syndicationPlatform
        .update({
          where: { id: platformId },
          data: { status: 'CONNECTED', lastSync: new Date() },
        })
        .catch(() => undefined);

      await writeSyndicationAudit({
        action: 'LISTING_PUBLISHED',
        severity: 'INFO',
        userId: actor,
        publicationId: published.id,
        rentalId,
        platformId,
      });

      return projectPublication(published);
    } catch (error) {
      if (!(error instanceof FeedError)) {
        throw error;
      }

      const failed = await prisma.listingPublication.update({
        where: { id: row.id },
        data: {
          status: 'FAILED',
          lastAttemptAt: attemptAt,
          lastError: PUBLISH_FAILED_MESSAGE,
        },
        include: { Platform: { select: { id: true, name: true } } },
      });

      await writeSyndicationAudit({
        action: 'LISTING_PUBLISH_FAILED',
        severity: 'WARNING',
        userId: actor,
        publicationId: failed.id,
        rentalId,
        platformId,
      });

      throw new SyndicationError(502, 'FEED_UNAVAILABLE', FEED_UNAVAILABLE_MESSAGE);
    }
  }

  /**
   * Withdraw a previously published listing.
   *
   * Success requires the partner to accept the withdrawal; on failure the row
   * remains PUBLISHED. Marking it WITHDRAWN when the partner never heard the
   * request would be the same class of lie as the old timer-based fake sync.
   */
  async withdraw(
    rentalId: string,
    platformId: string,
    actor?: string
  ): Promise<PublicationSummary> {
    const row = await prisma.listingPublication.findUnique({
      where: { rentalId_platformId: { rentalId, platformId } },
      include: { Platform: { select: { id: true, name: true } } },
    });
    if (!row) {
      throw new SyndicationError(
        404,
        'PUBLICATION_NOT_FOUND',
        'This rental has not been published to this channel.'
      );
    }

    if (row.status !== 'PUBLISHED' || !row.externalId) {
      throw new SyndicationError(
        409,
        'NOT_PUBLISHED',
        'This listing is not currently published to this channel.'
      );
    }

    const platform = await prisma.syndicationPlatform.findUnique({ where: { id: platformId } });
    if (!platform) {
      throw new SyndicationError(404, 'PLATFORM_NOT_FOUND', 'Listing channel not found.');
    }

    const feedConfig = resolveFeedConfig(platform);
    if (!feedConfig) {
      throw new SyndicationError(
        409,
        'FEED_NOT_CONFIGURED',
        'This channel has no feed endpoint configured.'
      );
    }

    const attemptAt = new Date();
    await prisma.listingPublication.update({
      where: { id: row.id },
      data: { lastAttemptAt: attemptAt },
    });

    try {
      await postToFeed(
        feedConfig,
        buildWithdrawPayload(rentalId, platformId, row.externalId)
      );
    } catch (error) {
      if (!(error instanceof FeedError)) {
        throw error;
      }
      // The partner never confirmed: keep PUBLISHED, record only the attempt.
      await prisma.listingPublication.update({
        where: { id: row.id },
        data: { lastAttemptAt: attemptAt, lastError: WITHDRAW_FAILED_MESSAGE },
      });
      throw new SyndicationError(502, 'FEED_UNAVAILABLE', FEED_UNAVAILABLE_MESSAGE);
    }

    const withdrawn = await prisma.listingPublication.update({
      where: { id: row.id },
      data: {
        status: 'WITHDRAWN',
        lastAttemptAt: attemptAt,
        lastError: null,
      },
      include: { Platform: { select: { id: true, name: true } } },
    });

    await writeSyndicationAudit({
      action: 'LISTING_WITHDRAWN',
      severity: 'INFO',
      userId: actor,
      publicationId: withdrawn.id,
      rentalId,
      platformId,
    });

    return projectPublication(withdrawn);
  }

  /**
   * Partner-reported performance for one rental over a window.
   *
   * `byChannel` is driven by publications, not by event rows: a channel that
   * published but stayed silent must appear with zeros and an explicit
   * `lastEventAt: null`, and its name is repeated in `channelsWithoutData`.
   */
  async getPerformance(rentalId: string, daysInput?: unknown): Promise<ListingPerformance> {
    const days = clampDays(daysInput);
    const from = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const window = { rentalId, occurredAt: { gte: from } };

    const [byType, byPlatformType, lastEvents, publications] = await Promise.all([
      prisma.listingPerformanceEvent.groupBy({
        by: ['type'],
        where: window,
        _sum: { quantity: true },
      }),
      prisma.listingPerformanceEvent.groupBy({
        by: ['platformId', 'type'],
        where: window,
        _sum: { quantity: true },
      }),
      prisma.listingPerformanceEvent.groupBy({
        by: ['platformId'],
        where: window,
        _max: { occurredAt: true },
      }),
      prisma.listingPublication.findMany({
        where: { rentalId },
        include: { Platform: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const totals = { VIEW: 0, INQUIRY: 0, SAVED: 0, SHARE: 0, total: 0 };
    for (const row of byType) {
      const quantity = row._sum.quantity ?? 0;
      totals[row.type] = quantity;
      totals.total += quantity;
    }

    const channels = new Map<string, PerformanceChannel>();
    for (const publication of publications) {
      channels.set(publication.platformId, {
        platformId: publication.platformId,
        platformName: publication.Platform.name,
        VIEW: 0,
        INQUIRY: 0,
        SAVED: 0,
        SHARE: 0,
        total: 0,
        lastEventAt: null,
      });
    }

    for (const row of byPlatformType) {
      const channel = channels.get(row.platformId);
      if (!channel) continue;
      const quantity = row._sum.quantity ?? 0;
      channel[row.type] = quantity;
      channel.total += quantity;
    }

    for (const row of lastEvents) {
      const channel = channels.get(row.platformId);
      if (!channel) continue;
      channel.lastEventAt = row._max.occurredAt ? row._max.occurredAt.toISOString() : null;
    }

    const byChannel = Array.from(channels.values()).sort((a, b) =>
      a.platformName.localeCompare(b.platformName)
    );
    const channelsWithoutData = byChannel
      .filter((channel) => channel.lastEventAt === null)
      .map((channel) => channel.platformName);

    return {
      rentalId,
      days,
      from: from.toISOString(),
      totals,
      byChannel,
      channelsWithoutData,
      note: PERFORMANCE_NOTE,
    };
  }

  /**
   * Ingest partner webhook events.
   *
   * Individual events never throw: an unparseable, unknown-rental, or replayed
   * event is reported in `rejected`/`duplicates`. Only a database failure
   * escapes, because that is not a fact about one event.
   */
  async ingestEvents(platformId: string, events: unknown[]): Promise<IngestResult> {
    const rejected: IngestRejection[] = [];
    const normalized: NormalizedEvent[] = [];

    for (const raw of events) {
      const result = normalizeEvent(raw);
      if (isRejection(result)) {
        rejected.push({ eventId: result.eventId, reason: result.reason });
        continue;
      }
      normalized.push(result);
    }

    if (normalized.length === 0) {
      return { accepted: 0, duplicates: 0, rejected };
    }

    const rentalIds = Array.from(new Set(normalized.map((event) => event.rentalId)));
    const publications = await prisma.listingPublication.findMany({
      where: { platformId, rentalId: { in: rentalIds } },
      select: { id: true, rentalId: true },
    });
    const publicationByRental = new Map(
      publications.map((publication) => [publication.rentalId, publication.id])
    );

    const candidates: Array<NormalizedEvent & { publicationId: string }> = [];
    for (const event of normalized) {
      const publicationId = publicationByRental.get(event.rentalId);
      if (!publicationId) {
        rejected.push({ eventId: event.externalEventId, reason: 'NO_PUBLICATION' });
        continue;
      }
      candidates.push({ ...event, publicationId });
    }

    if (candidates.length === 0) {
      return { accepted: 0, duplicates: 0, rejected };
    }

    const existing = await prisma.listingPerformanceEvent.findMany({
      where: {
        platformId,
        externalEventId: { in: candidates.map((event) => event.externalEventId) },
      },
      select: { externalEventId: true },
    });
    const seen = new Set(existing.map((event) => event.externalEventId));

    let accepted = 0;
    let duplicates = 0;

    for (const event of candidates) {
      if (seen.has(event.externalEventId)) {
        duplicates += 1;
        continue;
      }
      try {
        await prisma.listingPerformanceEvent.create({
          data: {
            publicationId: event.publicationId,
            rentalId: event.rentalId,
            platformId,
            type: event.type,
            quantity: event.quantity,
            occurredAt: event.occurredAt,
            externalEventId: event.externalEventId,
          },
        });
        seen.add(event.externalEventId);
        accepted += 1;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          // A concurrent delivery of the same event won the insert; it is a
          // duplicate, not a failure.
          duplicates += 1;
          continue;
        }
        throw error;
      }
    }

    return { accepted, duplicates, rejected };
  }
}

export const syndicationService = new SyndicationService();
