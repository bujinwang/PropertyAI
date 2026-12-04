# Listing syndication and performance

Phase 1 roadmap item T1.10 replaces platform-level "sync" with a per-rental publication ledger, and replaces the invented performance numbers on the syndication screen with partner-reported events. It is the operator and engineer guide to what the code does today and what it deliberately does not do. Nothing here is a marketplace partnership or legal advice.

Status of this change set: schema, migration, feed client, service, controller, routes, dashboard rewrite, tests, and this guide ship together. The dashboard page is `dashboard/src/pages/marketing/MarketingSyndication.tsx`; the API is mounted at `/api/syndication` (`backend/src/routes/index.ts:166-169`).

## 1. The problem

`backend/src/controllers/marketingController.ts` used to implement "sync" like this: set the channel row to `SYNCING`, write a `SyncActivity` row saying *initiated*, wait five seconds in a `setTimeout`, then set the row to `CONNECTED` and write *Sync completed successfully*. No listing payload was built, no partner was contacted, and no external id was ever received. `syncAllPlatforms` did the same for every enabled row. The two handlers now return `410 SYNDICATION_SYNC_RETIRED` (`marketingController.ts:725-749`) with a message pointing here; historical `SyncActivity` rows are still readable but nothing writes new ones.

`dashboard/src/pages/marketing/MarketingSyndication.tsx` matched that backend: 571 lines of hardcoded Zillow/Apartments.com totals, a fake Facebook row, a fake Craigslist error, and the comment *"Mock data - replace with actual API call"*. The rewrite has no mock rows, no timer, and no invented activity.

The product claim being protected is narrow and checkable: **a listing is shown as published only when a partner returned an external id for that rental on that channel, and a metric is shown only because a partner reported it.**

## 2. What the ledger guarantees

The new tables are `ListingPublication` and `ListingPerformanceEvent` (`backend/prisma/schema.prisma:2598`, `:2623`), plus `PublicationStatus` (`:2492`) and `ListingEventType` (`:2499`).

- One row per `(rentalId, platformId)` — `@@unique([rentalId, platformId])`.
- A publish attempt writes `PENDING` **before** the partner call, so an interrupted call still leaves an auditable attempt.
- `PUBLISHED` requires a non-empty `externalId` from a 2xx partner response; `externalUrl` is optional.
- A failed attempt sets `FAILED` and a fixed sentence, `The listing channel did not accept this listing.` The partner's response body, headers, and URL are never stored or returned.
- A withdrawal that the partner does not confirm leaves the row `PUBLISHED` and records `The listing channel did not confirm the withdrawal.` An undelivered withdrawal must not look withdrawn.
- Each outcome writes an `AuditEntry` with `entityType: 'ListingPublication'`, `entityId` = row id, `correlationId` = rental id, and `details {rentalId, platformId}`: `LISTING_PUBLISHED` (INFO), `LISTING_PUBLISH_FAILED` (WARNING), `LISTING_WITHDRAWN` (INFO). Audit failure is logged and swallowed so a successful partner call is not reported as failed.
- Channel `status` only becomes `CONNECTED` with `lastSync` set after a successful publish. A channel created by an admin starts `DISCONNECTED`: having an endpoint is not evidence that the partner answers.

## 3. API contract

All responses use the project envelope: success `{ success: true, data: … }`, failure `{ success: false, error: { code, message } }`. Rental routes authenticate with JWT and `requireRentalAccess(rentalIdFromParams)` — tenancy is resolved from the path only, never a body `rentalId`.

| Method and path | Auth | Success | Failures |
|---|---|---|---|
| `GET /api/syndication/channels` | JWT | 200 `data.items[]` of `{id,name,enabled,status,lastSync,monthlyFee,hasCredentials,feedConfigured}` | 401 |
| `POST /api/syndication/channels` | JWT ADMIN | 201 `data.channel`, same projection | 400 `INVALID_NAME` / `INVALID_FEED_ENDPOINT` / `INVALID_SECRET`; 409 `CHANNEL_EXISTS`; 401/403 |
| `GET /api/syndication/rentals/:rentalId/publications` | JWT + tenancy | 200 `data.items[]`, newest first, each with `platform {id,name}` | 401/403/404 |
| `POST /api/syndication/rentals/:rentalId/publications/:platformId/publish` | JWT + tenancy | 200 `data.publication` | 404 `RENTAL_NOT_FOUND` / `PLATFORM_NOT_FOUND`; 409 `CHANNEL_DISABLED` / `LISTING_NOT_PUBLISHABLE` / `FEED_NOT_CONFIGURED`; 502 `FEED_UNAVAILABLE` |
| `POST …/:platformId/withdraw` | JWT + tenancy | 200 `data.publication` (`WITHDRAWN`) | 404 `PLATFORM_NOT_FOUND` / `PUBLICATION_NOT_FOUND`; 409 `NOT_PUBLISHED` / `FEED_NOT_CONFIGURED`; 502 `FEED_UNAVAILABLE` |
| `GET /api/syndication/rentals/:rentalId/performance?days=` | JWT + tenancy | 200 `data {rentalId,days,from,totals,byChannel,channelsWithoutData,note}` | 401/403/404 |
| `POST /api/syndication/webhooks/:platformId` | HMAC only | 200 `data {accepted,duplicates,rejected[]}` | 401 `INVALID_SIGNATURE`; 400 `INVALID_PAYLOAD`; 500 `INTERNAL_ERROR` |

`LISTING_NOT_PUBLISHABLE` covers the honest precondition: the rental must have `isActive: true` **and** `status: 'ACTIVE'`. `CHANNEL_DISABLED` uses `enabled`, not `status`. `FEED_NOT_CONFIGURED` means the channel has no usable `config.feedEndpoint` or no `apiSecret` — the normal state of a row that has never been wired to anything.

`hasCredentials` is true when the row has an `apiKey` or `apiSecret` (the legacy Zillow-key shape); `feedConfigured` is the check that actually matters for publishing.

## 4. Channel setup, and what a "channel" is

There is no marketplace OAuth, no partner directory, and no built-in Zillow or Apartments.com API client. **A channel is an HTTP endpoint plus a shared HMAC secret that an administrator enters.** This is deliberate: the repo's earlier `zillow.service.ts` and `apartmentsComService.ts` pointed at fabricated `api.zillow.com` / `api.apartments.com` paths, and inventing a real integration would repeat that mistake.

`POST /channels` (ADMIN) validates a 2–80 character unique name, an http/https URL, and a secret of at least 16 characters, then stores `config: { feedEndpoint }` and `apiSecret` on `SyndicationPlatform`. Responses never include `apiSecret` or `config`.

Operational caveats for whoever wires a real partner:

- The secret is stored in the `apiSecret` column as plain text. That column predates this change; encrypting it at rest is not part of this work.
- The endpoint is SSRF-capable by design (the server POSTs to it): only ADMIN can set one, and it should point at a controlled partner host.
- Partner terms, data-processing agreements, and listing-content rules are commercial and legal work outside the code.

## 5. What goes over the wire

Publish (`buildListingPayload` in `backend/src/services/syndicationFeed.ts`) sends:

```json
{
  "event": "listing.publish",
  "platformId": "<channel id>",
  "sentAt": "2026-12-04T23:00:00.000Z",
  "listing": {
    "id": "<rental id>", "title": "…", "description": "…",
    "address": "…", "city": "…", "state": "…", "zipCode": "…", "country": "…",
    "propertyType": "APARTMENT", "bedrooms": 2, "bathrooms": 2, "size": 950,
    "rent": 1900, "deposit": 1900, "availableDate": "2027-01-01T00:00:00.000Z",
    "isActive": true, "status": "ACTIVE", "amenities": ["…"]
  }
}
```

Withdraw sends `{event: "listing.withdraw", platformId, sentAt, rentalId, externalId}`.

Both are signed with `X-PF-Signature: sha256=<hex>`, an HMAC-SHA256 over the exact serialized body using the channel secret, plus `X-PF-Platform` and `X-PF-Event`. The call times out after 10 seconds (`FEED_TIMEOUT_MS`). A 2xx is a success only if the JSON body has a non-empty string `externalId`; `externalUrl` is used when present.

## 6. Partner-reported performance

`POST /api/syndication/webhooks/:platformId` is the only ingestion path. It is allowlisted in `backend/src/middleware/requireAuth.ts` so the global `/api` JWT guard does not reject partners, and it authenticates itself: HMAC-SHA256 over the raw request bytes (`req.rawBody`) with the channel secret, compared with `timingSafeEqual`. An unknown channel, a channel with no secret, a missing header, and a bad signature all return the same `401 INVALID_SIGNATURE` so the endpoint cannot probe channel ids.

Body: `{ events: [{ eventId, type, rentalId, occurredAt, quantity? }, …] }` with `type` one of `VIEW | INQUIRY | SAVED | SHARE` and `quantity` a positive integer ≤ 100 000 (default 1). `occurredAt` must parse and must not be more than five minutes in the future.

Per-event rejections are reported, not thrown: `INVALID_EVENT`, `INVALID_TYPE`, `INVALID_RENTAL`, `INVALID_OCCURRED_AT`, `INVALID_QUANTITY`, `NO_PUBLICATION` (no publication row for that `rentalId` on that channel). A replayed event is counted in `duplicates`, not inserted, because `@@unique([platformId, externalEventId])` makes delivery idempotent. A concurrent duplicate is caught as `P2002` and also counted as a duplicate.

`GET …/performance` aggregates **only** stored events inside the window (`days`, clamped 1–365, default 30). `byChannel` is driven by publication rows, so a channel that published but never reported appears with zeros and `lastEventAt: null`; its name is repeated in `channelsWithoutData`. The response carries the sentence *Counts are partner-reported events only. A channel listed under channelsWithoutData has not reported any.* There is no estimation, interpolation, or synthetic impression count.

Known normalization quirk: `channelsWithoutData` contains platform **names** while `byChannel` carries `platformId`; the dashboard resolves names back to ids. Names are unique, so this is unambiguous, but an API consumer should not assume ids there.

## 7. Dashboard

`MarketingSyndication.tsx` is data-driven end to end:

- Rental selector from `getRentals()`; switching rentals clears the previous rental's publications immediately.
- Channels table with status, enabled, feed-configured, last sync, fee, and the publication state for the selected rental.
- Publish is disabled with a visible reason when there is no rental, the rental is not `ACTIVE`, the channel is disabled, or the feed is not configured.
- Withdraw only for `PUBLISHED`, behind a confirmation. Failure alerts stay visible after the dialog closes, and the ledger reloads so the persisted `FAILED` row or withdrawal error is shown.
- Performance table with the four event types, totals, a **Not reporting** chip for silent channels, and the backend's note verbatim.
- Admin-only **Add channel** dialog (name, https feed endpoint, secret ≥ 16 characters). Non-admins see an explanation instead of the button when the list is empty.
- No polling and no fake sync activity.

## 8. What this does not do

- **No marketplace is integrated.** A real Zillow/Apartments.com/Facebook integration needs partner approval, their API contract, and credentials; none of that is in this repo. The feed payload is our contract, published to an endpoint the operator supplies.
- **No listing-status polling.** A partner deactivating a listing out-of-band is not reflected until the operator withdraws or publishes again.
- **No retry queue.** A publish is a synchronous request with a 10 s timeout; transient partner failures become a visible `FAILED` row, not an automatic retry.
- **Performance is only as good as the partner's webhook.** No webhook, no numbers — by design.
- **Events are accepted for any publication row on that channel**, including `FAILED`/`WITHDRAWN` rows; the ingest path checks existence, not current status. A stricter check would reject late-arriving views, which is why it is not there.
- **Webhook traffic is not rate-limited** beyond the signature check. A partner (or a secret holder) can post large batches.
- **Secrets are plaintext** in the database (see §4).
- The legacy marketing screen still exists at `/marketing/syndication`; only its data source changed. Campaign/promotion endpoints in `marketingController.ts` are untouched.

## 9. Verification

- `backend/src/__tests__/syndication.test.ts`: 32 integration tests (channel CRUD and secret non-disclosure, tenancy refusal, inactive rental, disabled channel, successful signed publish with persisted external id and channel status promotion, sanitized 502, withdraw success/failure, performance windows and silent channels, webhook signature/duplicate/rejection cases).
- `dashboard/src/services/syndicationService.test.ts`: 24 tests covering both documented and actual wire shapes, 409/502 classification, and admin channel creation.
- Backend `npx tsc --noEmit` exit 0; dashboard `npx tsc --noEmit` exit 0; eslint clean on the touched files.
- Full backend suite is run serially (`npm test` uses `--runInBand`) because the suites share one Postgres.
