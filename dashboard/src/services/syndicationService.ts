import api from './api';

/**
 * Dashboard client for the Phase 1 listing-syndication endpoints
 * (/api/syndication). Every read unwraps the backend's `{ success, data }`
 * envelope; publish/withdraw deliberately resolve with a discriminated union
 * instead of rejecting, because a 409 or 502 there is a designed state the page
 * has to explain rather than a crash.
 *
 * The publish/withdraw calls send no body: the backend derives the feed payload
 * from the rental record, so the dashboard must never send rental facts.
 */

export type SyndicationChannelStatus = 'CONNECTED' | 'DISCONNECTED' | 'ERROR' | 'SYNCING';

/** One marketplace/channel the operator can syndicate to. */
export interface SyndicationChannel {
  id: string;
  name: string;
  enabled: boolean;
  status: SyndicationChannelStatus;
  lastSync: string | null;
  monthlyFee: number | null;
  hasCredentials: boolean;
  feedConfigured: boolean;
}

/** Body of POST /api/syndication/channels (ADMIN only). */
export interface CreateChannelPayload {
  name: string;
  feedEndpoint: string;
  apiSecret: string;
}

export type PublicationStatus = 'PENDING' | 'PUBLISHED' | 'FAILED' | 'WITHDRAWN';

export interface ListingPublicationPlatform {
  id: string;
  name: string;
}

/**
 * One rental's publication attempt on one platform. Mirrors
 * ListingPublication plus the joined platform summary the API returns.
 */
export interface ListingPublication {
  id: string;
  rentalId: string;
  platformId: string;
  status: PublicationStatus;
  externalId: string | null;
  externalUrl: string | null;
  publishedAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  platform: ListingPublicationPlatform;
}

export type ListingEventType = 'VIEW' | 'INQUIRY' | 'SAVED' | 'SHARE';

export interface SyndicationPerformanceTotals {
  VIEW: number;
  INQUIRY: number;
  SAVED: number;
  SHARE: number;
}

export interface ChannelPerformance extends SyndicationPerformanceTotals {
  platformId: string;
  name: string;
  lastEventAt: string | null;
}

export interface SyndicationPerformanceWindow {
  from: string;
  to: string;
  days: number;
}

/** Response body of GET /api/syndication/rentals/:rentalId/performance. */
export interface SyndicationPerformance {
  window: SyndicationPerformanceWindow;
  totals: SyndicationPerformanceTotals;
  byChannel: ChannelPerformance[];
  /** Platform ids that returned no events in the window. */
  channelsWithoutData: string[];
  /** Operator-facing caveat about the figures; the page shows it verbatim. */
  note: string;
}

/**
 * Result of a publish/withdraw call.
 *
 * - success    : 200 with the updated publication row
 * - conflict   : 409, with the backend code (FEED_NOT_CONFIGURED,
 *                CHANNEL_DISABLED, LISTING_NOT_PUBLISHABLE, NOT_PUBLISHED)
 * - unavailable: 502 FEED_UNAVAILABLE (channel upstream is down)
 * - forbidden  : 401/403 (session expired or no access to the rental)
 * - notFound   : 404 (unknown rental/platform/publication)
 * - error      : anything else, including a non-HTTP failure
 */
export type PublicationActionResult =
  | { outcome: 'success'; publication: ListingPublication }
  | { outcome: 'conflict'; code: string; message: string }
  | { outcome: 'unavailable'; code: string; message: string }
  | { outcome: 'forbidden'; message: string }
  | { outcome: 'notFound'; message: string }
  | { outcome: 'error'; status: number | null; message: string };

/**
 * Result of creating a channel.
 *
 * - success  : 201 with the new channel (starts DISCONNECTED until a publish)
 * - conflict : 409 CHANNEL_EXISTS
 * - invalid  : 400, validation rejected the name/feed endpoint/secret
 * - forbidden: 401/403 (only ADMIN may create channels)
 * - error    : anything else
 */
export type CreateChannelResult =
  | { outcome: 'success'; channel: SyndicationChannel }
  | { outcome: 'conflict'; code: string; message: string }
  | { outcome: 'invalid'; code: string; message: string }
  | { outcome: 'forbidden'; message: string }
  | { outcome: 'error'; status: number | null; message: string };

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

interface ApiFailureBody {
  success?: boolean;
  message?: unknown;
  error?: {
    code?: unknown;
    message?: unknown;
  };
}

/**
 * The channel endpoint is documented as `data.channels`, but the implemented
 * backend currently returns `data.items`. Accept both so the page works
 * against either without silently rendering an empty channel table.
 */
interface ChannelsPayload {
  channels?: SyndicationChannel[];
  items?: SyndicationChannel[];
}

/**
 * Shape the implemented performance endpoint actually returns: a flat window
 * (`from`/`days`) and `byChannel[].platformName`, with `channelsWithoutData`
 * holding channel names rather than platform ids. The public helper below
 * normalizes this to the documented contract so the page has one shape.
 */
interface RawPerformanceChannel extends SyndicationPerformanceTotals {
  platformId: string;
  name?: string;
  platformName?: string;
  lastEventAt: string | null;
}

interface RawPerformancePayload {
  window?: SyndicationPerformanceWindow;
  from?: string;
  to?: string;
  days?: number;
  totals?: SyndicationPerformanceTotals;
  byChannel?: RawPerformanceChannel[];
  channelsWithoutData?: string[];
  note?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const normalizePerformance = (data: RawPerformancePayload): SyndicationPerformance => {
  const days = data.window?.days ?? data.days ?? 30;
  const from = data.window?.from ?? data.from;
  if (!from) {
    throw new Error('Listing performance response is missing its window.');
  }
  if (!data.totals) {
    throw new Error('Listing performance response is missing its totals.');
  }

  const derivedToMs = new Date(from).getTime() + days * DAY_MS;
  const to =
    data.window?.to ??
    data.to ??
    (Number.isFinite(derivedToMs) ? new Date(derivedToMs).toISOString() : from);

  const byChannel: ChannelPerformance[] = (data.byChannel ?? []).map((row) => ({
    platformId: row.platformId,
    name: row.name ?? row.platformName ?? row.platformId,
    VIEW: row.VIEW,
    INQUIRY: row.INQUIRY,
    SAVED: row.SAVED,
    SHARE: row.SHARE,
    lastEventAt: row.lastEventAt,
  }));

  // The contract says ids; the implemented API sends names. Resolve names to
  // ids and leave already-id-shaped entries untouched.
  const idByName = new Map(byChannel.map((row) => [row.name, row.platformId]));
  const channelsWithoutData = Array.from(
    new Set((data.channelsWithoutData ?? []).map((entry) => idByName.get(entry) ?? entry))
  );

  return {
    window: { from, to, days },
    totals: {
      VIEW: data.totals.VIEW,
      INQUIRY: data.totals.INQUIRY,
      SAVED: data.totals.SAVED,
      SHARE: data.totals.SHARE,
    },
    byChannel,
    channelsWithoutData,
    note: data.note ?? '',
  };
};

const CONFLICT_MESSAGES: Record<string, string> = {
  FEED_NOT_CONFIGURED: 'This channel has no feed configured yet.',
  CHANNEL_DISABLED: 'This channel is disabled.',
  LISTING_NOT_PUBLISHABLE: 'This rental cannot be published to this channel.',
  NOT_PUBLISHED: 'This publication is not currently published.',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const unwrap = <T>(response: { data: ApiEnvelope<T> }, fallbackMessage: string): T => {
  const body = response.data;
  if (!body || body.success !== true) {
    // Reads fail with the controller's { success:false, error:{code,message} }
    // shape; fall back to a top-level message for older endpoints.
    const failure = body as unknown as ApiFailureBody | undefined;
    const nested = readString(failure?.error?.message);
    throw new Error(nested ?? body?.message ?? fallbackMessage);
  }
  return body.data;
};

const readString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

const readErrorCode = (payload: ApiFailureBody | undefined): string | null =>
  readString(payload?.error?.code);

const readErrorMessage = (payload: ApiFailureBody | undefined): string | null =>
  readString(payload?.error?.message) ?? readString(payload?.message);

const conflictMessage = (code: string | null, backendMessage: string | null): string => {
  if (backendMessage) return backendMessage;
  if (code && CONFLICT_MESSAGES[code]) return CONFLICT_MESSAGES[code];
  return 'The channel rejected this request.';
};

const mapPublicationError = (
  error: unknown,
  context: 'publish' | 'withdraw'
): PublicationActionResult => {
  const candidate = error as {
    response?: { status?: unknown; data?: unknown };
    message?: unknown;
  } | null;

  const status =
    typeof candidate?.response?.status === 'number' ? candidate.response.status : null;
  const payload = isRecord(candidate?.response?.data)
    ? (candidate.response.data as ApiFailureBody)
    : undefined;
  const code = readErrorCode(payload);
  const backendMessage = readErrorMessage(payload);

  const fallback =
    context === 'publish'
      ? 'Publishing this rental failed.'
      : 'Withdrawing this publication failed.';

  switch (status) {
    case 409:
      return {
        outcome: 'conflict',
        code: code ?? 'CONFLICT',
        message: conflictMessage(code, backendMessage),
      };
    case 502:
      return {
        outcome: 'unavailable',
        code: code ?? 'FEED_UNAVAILABLE',
        message:
          backendMessage ??
          'The syndication feed is unavailable right now. Try again in a moment.',
      };
    case 401:
      return {
        outcome: 'forbidden',
        message:
          backendMessage ?? 'Your session has expired. Sign in again to manage syndication.',
      };
    case 403:
      return {
        outcome: 'forbidden',
        message: backendMessage ?? 'You do not have access to this rental.',
      };
    case 404:
      return {
        outcome: 'notFound',
        message: backendMessage ?? 'The rental or platform could not be found.',
      };
    default: {
      const message =
        backendMessage ??
        (status ? fallback + ' (HTTP ' + status + ').' : fallback + ' Try again.');
      if (status === null) {
        console.error('[syndicationService] ' + context + ' failed', error);
      }
      return { outcome: 'error', status, message };
    }
  }
};

const postPublicationAction = async (
  url: string,
  context: 'publish' | 'withdraw'
): Promise<PublicationActionResult> => {
  try {
    const response = await api.post<ApiEnvelope<{ publication: ListingPublication }>>(url);
    const envelope = response?.data;
    if (!envelope || envelope.success !== true || !envelope.data?.publication) {
      return {
        outcome: 'error',
        status: null,
        message: envelope?.message || 'The syndication endpoint returned an unexpected response.',
      };
    }
    return { outcome: 'success', publication: envelope.data.publication };
  } catch (error) {
    return mapPublicationError(error, context);
  }
};

/** GET /api/syndication/channels */
export async function getChannels(): Promise<SyndicationChannel[]> {
  const data = unwrap(
    await api.get<ApiEnvelope<ChannelsPayload>>('/syndication/channels'),
    'Failed to load syndication channels'
  );
  if (Array.isArray(data.channels)) return data.channels;
  return Array.isArray(data.items) ? data.items : [];
}

/**
 * POST /api/syndication/channels (ADMIN only)
 *
 * Sends the channel configuration; a new channel starts DISCONNECTED and only
 * becomes connected after a successful publish. A 409/400 is a designed answer,
 * so it resolves with an outcome instead of rejecting.
 */
export async function createChannel(
  payload: CreateChannelPayload
): Promise<CreateChannelResult> {
  try {
    const response = await api.post<ApiEnvelope<{ channel: SyndicationChannel }>>(
      '/syndication/channels',
      payload
    );
    const envelope = response?.data;
    if (!envelope || envelope.success !== true || !envelope.data?.channel) {
      return {
        outcome: 'error',
        status: null,
        message: envelope?.message || 'The channel endpoint returned an unexpected response.',
      };
    }
    return { outcome: 'success', channel: envelope.data.channel };
  } catch (error) {
    const candidate = error as {
      response?: { status?: unknown; data?: unknown };
      message?: unknown;
    } | null;
    const status =
      typeof candidate?.response?.status === 'number' ? candidate.response.status : null;
    const body = isRecord(candidate?.response?.data)
      ? (candidate.response.data as ApiFailureBody)
      : undefined;
    const code = readErrorCode(body);
    const backendMessage = readErrorMessage(body);

    switch (status) {
      case 409:
        return {
          outcome: 'conflict',
          code: code ?? 'CHANNEL_EXISTS',
          message:
            backendMessage ??
            (code === 'CHANNEL_EXISTS' || code === null
              ? 'A channel with this name already exists.'
              : 'A channel with these settings already exists.'),
        };
      case 400:
        return {
          outcome: 'invalid',
          code: code ?? 'VALIDATION_ERROR',
          message:
            backendMessage ??
            'Check the channel name, feed endpoint, and signing secret and try again.',
        };
      case 401:
        return {
          outcome: 'forbidden',
          message: backendMessage ?? 'Your session has expired. Sign in again to add a channel.',
        };
      case 403:
        return {
          outcome: 'forbidden',
          message: backendMessage ?? 'Only an administrator can add a syndication channel.',
        };
      default: {
        const message =
          backendMessage ??
          (status
            ? 'Creating the channel failed (HTTP ' + status + ').'
            : 'Creating the channel failed. Try again.');
        if (status === null) {
          console.error('[syndicationService] createChannel failed', error);
        }
        return { outcome: 'error', status, message };
      }
    }
  }
}

/** GET /api/syndication/rentals/:rentalId/publications */
export async function listPublications(rentalId: string): Promise<ListingPublication[]> {
  const data = unwrap(
    await api.get<ApiEnvelope<{ items: ListingPublication[] }>>(
      '/syndication/rentals/' + encodeURIComponent(rentalId) + '/publications'
    ),
    'Failed to load rental publications'
  );
  return Array.isArray(data.items) ? data.items : [];
}

/**
 * POST /api/syndication/rentals/:rentalId/publications/:platformId/publish
 *
 * No body: the backend derives the feed payload from the rental record.
 */
export async function publishListing(
  rentalId: string,
  platformId: string
): Promise<PublicationActionResult> {
  return postPublicationAction(
    '/syndication/rentals/' +
      encodeURIComponent(rentalId) +
      '/publications/' +
      encodeURIComponent(platformId) +
      '/publish',
    'publish'
  );
}

/**
 * POST /api/syndication/rentals/:rentalId/publications/:platformId/withdraw
 *
 * No body: only the rental and platform in the path select the publication.
 */
export async function withdrawListing(
  rentalId: string,
  platformId: string
): Promise<PublicationActionResult> {
  return postPublicationAction(
    '/syndication/rentals/' +
      encodeURIComponent(rentalId) +
      '/publications/' +
      encodeURIComponent(platformId) +
      '/withdraw',
    'withdraw'
  );
}

/** GET /api/syndication/rentals/:rentalId/performance?days=30 */
export async function getPerformance(
  rentalId: string,
  days = 30
): Promise<SyndicationPerformance> {
  const data = unwrap(
    await api.get<ApiEnvelope<RawPerformancePayload>>(
      '/syndication/rentals/' + encodeURIComponent(rentalId) + '/performance',
      { params: { days } }
    ),
    'Failed to load listing performance'
  );

  return normalizePerformance(data);
}

export const syndicationService = {
  getChannels,
  createChannel,
  listPublications,
  publishListing,
  withdrawListing,
  getPerformance,
};

export default syndicationService;
