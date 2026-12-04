import { createHmac } from 'crypto';
import type { Rental, SyndicationPlatform } from '@prisma/client';

/**
 * Outbound listing-feed client for partner syndication.
 *
 * WHAT THIS REPLACES
 * ------------------
 * `marketingController.syncPlatform()` used to flip a SyndicationPlatform row
 * to SYNCING and then, five seconds later, to CONNECTED with a fake
 * "Sync completed successfully" activity — without ever contacting a partner.
 * This module is the real thing: a per-rental listing payload, an HMAC-signed
 * POST to a partner endpoint, and an external id from the partner's response.
 * When there is no endpoint or no secret there is no channel, and
 * `resolveFeedConfig` says so instead of pretending.
 *
 * SECURITY
 * --------
 * Errors thrown from here never carry the partner's response body, response
 * headers, or the endpoint (which may contain credentials in its userinfo or
 * query). `FeedError` is deliberately message-less to callers: the service
 * layer maps it to a fixed public sentence.
 */

/** Everything needed to sign and address one feed request. */
export interface FeedConfig {
  endpoint: string;
  secret: string;
}

/** A partner's accepted answer to a publish or withdraw request. */
export interface FeedPostResult {
  externalId: string;
  externalUrl?: string;
}

/**
 * Any partner-side failure: unreachable endpoint, timeout, non-2xx response,
 * non-JSON body, or a 2xx body without a usable externalId. Callers map this
 * to a generic 502; the message must never be shown to a client.
 */
export class FeedError extends Error {
  constructor() {
    super('The listing channel request failed.');
    this.name = 'FeedError';
  }
}

/** Request timeout for every partner call. */
export const FEED_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Resolve the feed configuration for a channel, or null when the channel is
 * not actually wired to a partner.
 *
 * Both halves are required:
 *   - `config.feedEndpoint` — a non-empty http/https URL, and
 *   - `apiSecret` — a non-empty shared secret used to sign the request.
 *
 * A platform can be enabled, have an API key, and still be unconfigured for
 * feeds; that is the normal state for a channel that has not been connected.
 */
export function resolveFeedConfig(
  platform: Pick<SyndicationPlatform, 'config' | 'apiSecret'>
): FeedConfig | null {
  const config = platform?.config;
  if (!isRecord(config)) return null;

  const endpoint = nonEmptyString(config.feedEndpoint);
  if (!endpoint) return null;

  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  const secret = nonEmptyString(platform.apiSecret);
  if (!secret) return null;

  return { endpoint, secret };
}

/**
 * Build the publish event for one rental.
 *
 * Field names mirror the Rental columns exactly so a partner can map them
 * without a lookup table; nullable columns are sent as null rather than
 * dropped, which keeps the payload shape stable for the partner.
 */
export function buildListingPayload(rental: Rental, platformId: string) {
  return {
    event: 'listing.publish' as const,
    platformId,
    sentAt: new Date().toISOString(),
    listing: {
      id: rental.id,
      title: rental.title,
      description: rental.description,
      address: rental.address,
      city: rental.city,
      state: rental.state,
      zipCode: rental.zipCode,
      country: rental.country,
      propertyType: rental.propertyType,
      bedrooms: rental.bedrooms,
      bathrooms: rental.bathrooms,
      size: rental.size,
      rent: rental.rent,
      deposit: rental.deposit,
      availableDate: rental.availableDate ? rental.availableDate.toISOString() : null,
      isActive: rental.isActive,
      status: rental.status,
      amenities: rental.amenities,
    },
  };
}

/** Build the withdrawal event for a listing previously accepted by a partner. */
export function buildWithdrawPayload(rentalId: string, platformId: string, externalId: string) {
  return {
    event: 'listing.withdraw' as const,
    platformId,
    sentAt: new Date().toISOString(),
    rentalId,
    externalId,
  };
}

/**
 * Sign and POST one payload to the partner's feed endpoint.
 *
 * The signature is HMAC-SHA256 over the EXACT serialized body that is sent, so
 * the partner can verify without re-serializing. A 2xx response is only a
 * success when its JSON carries a non-empty string `externalId`; anything
 * else is a `FeedError`. Nothing about the failure — body text, headers, URL —
 * is attached to the error.
 */
export async function postToFeed(
  config: FeedConfig,
  payload: Record<string, unknown>
): Promise<FeedPostResult> {
  const bodyString = JSON.stringify(payload);
  const signature =
    'sha256=' + createHmac('sha256', config.secret).update(bodyString).digest('hex');

  const platformId = typeof payload.platformId === 'string' ? payload.platformId : '';
  const event = typeof payload.event === 'string' ? payload.event : '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(config.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-PF-Signature': signature,
        'X-PF-Platform': platformId,
        'X-PF-Event': event,
      },
      body: bodyString,
      signal: controller.signal,
    });
  } catch {
    // Network failure, abort/timeout, DNS, TLS — all indistinguishable to the
    // caller and all sanitized into the same fixed sentence.
    throw new FeedError();
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new FeedError();
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new FeedError();
  }

  if (!isRecord(body)) {
    throw new FeedError();
  }

  const externalId = nonEmptyString(body.externalId);
  if (!externalId) {
    throw new FeedError();
  }

  const externalUrl = nonEmptyString(body.externalUrl);
  return externalUrl ? { externalId, externalUrl } : { externalId };
}
