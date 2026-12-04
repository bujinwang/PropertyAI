# 0006 — Listing syndication ledger

- **Status:** Accepted
- **Date:** 2026-12-04
- **Area:** backend (`/api/syndication`), dashboard marketing syndication page
- **Supersedes:** the platform-level `syncPlatform` / `syncAllPlatforms` handlers (now `410`)
- **Related:** [0001 — Compliance guardrails](0001-compliance-guardrails.md), [0002 — Grounded listing generation](0002-grounded-listing-generation.md), [operator guide](../LISTING_SYNDICATION.md)

## Context

The product had a syndication screen and a "sync" action that could not be true. `marketingController.syncPlatform` flipped a channel to `SYNCING`, waited five seconds in-process, then wrote `CONNECTED` and "Sync completed successfully" without a partner request, a listing payload, or an external id. The dashboard page was a 571-line hardcoded mock (Zillow 45/42, Apartments.com 38/35, a fake error row). The schema could describe a channel and a global activity log, but not "rental X is live on channel Y since Z", and no table could hold a partner-reported view.

That matters beyond cosmetics: syndication is a claim that a listing is published somewhere. A fake success sends an operator to a marketplace that never received the listing, and fake performance numbers drive pricing and marketing decisions. The repo also carried fabricated partner clients (`zillow.service.ts` and `apartmentsComService.ts` both pointed at invented API paths), which is the same failure one layer down.

Constraints: additive schema with one migration, no new dependency, no invented partner integration, tenancy on every rental-scoped route, and a dashboard that can render every state the API can produce.

## Decision

1. **A per-rental publication ledger is the source of truth.** `ListingPublication` has one row per `(rentalId, platformId)`, a status (`PENDING`, `PUBLISHED`, `FAILED`, `WITHDRAWN`), the partner `externalId`/`externalUrl`, attempt time, and a sanitized `lastError`. `PENDING` is written before the partner call; `PUBLISHED` requires an external id in the response.
2. **No success without a real call.** The fake timer handlers are gone (`410 SYNDICATION_SYNC_RETIRED`). A channel is a configured feed endpoint plus an HMAC secret, created by an ADMIN (`POST /api/syndication/channels`); creating one is not connecting one, so it starts `DISCONNECTED` and only becomes `CONNECTED` after a publish succeeds.
3. **Failures are visible and sanitized.** A failed publish stores the fixed sentence *The listing channel did not accept this listing.* and returns `502 FEED_UNAVAILABLE`; partner bodies, headers, and URLs never reach the client. A withdrawal the partner does not confirm leaves the row `PUBLISHED` rather than claiming a withdrawal that did not happen.
4. **Performance is partner-reported only.** `ListingPerformanceEvent` is written only by a signed webhook, idempotent on `(platformId, externalEventId)`. The performance endpoint aggregates stored events over a window and lists silent channels explicitly. No impressions, no estimates, no interpolation.
5. **Webhook authenticity is per channel.** `POST /api/syndication/webhooks/:platformId` bypasses the JWT guard by path allowlist and verifies HMAC-SHA256 over raw bytes with `timingSafeEqual`. Unknown channel, missing secret, missing header, and bad signature return the same 401, so the endpoint cannot be used to enumerate channels.
6. **Tenancy comes from the path.** Publish, withdraw, list, and performance mount `requireRentalAccess(rentalIdFromParams)`, the path-only resolver added for the grounded listing endpoint; a body `rentalId` cannot redirect the check.
7. **The dashboard shows what exists.** Channels, publications, and performance come from the API; publish/withdraw are explicit actions with visible preconditions. There is no polling, no timer, and no placeholder row.

## Consequences

Positive:

- "Published" now means a partner accepted a specific listing and returned an id; `FAILED` carries a reason the operator can act on.
- The performance view has a defined provenance (partner webhooks) and says so when a channel is silent.
- Every publish, withdrawal, and failure leaves an `AuditEntry` correlated to the rental.
- The screen can no longer drift from the database: it has no local sample data.

Negative:

- **No marketplace is actually integrated.** The generic feed must be implemented on the partner side, or an adapter must be written per partner. This ships the ledger and the protocol, not a Zillow connection.
- Publish is synchronous with a 10 s timeout; there is no queue, retry, or backoff. A transient failure is a `FAILED` row the operator must retry.
- Channel secrets are stored in the existing plaintext `apiSecret` column.
- `channelsWithoutData` uses platform names while `byChannel` uses ids; the dashboard normalizes, but the API is inconsistent.
- Events are accepted for any publication row on the channel, regardless of whether that row is currently `PUBLISHED`.
- Partner-side listing edits are not reconciled; the ledger records our last attempt, not the partner's current state.

## Rejected alternatives

- **Keep the timer and relabel it "simulated".** The screen's whole purpose is to tell an operator where a listing is live; a simulation is not a lesser version of that, it is a different (and misleading) product.
- **Build a real Zillow/Apartments.com client now.** Those APIs are partner-gated and the existing clients were fabricated. Shipping another guessed URL would repeat the defect this change removes.
- **Poll partner APIs for listing status and metrics.** No partner credentials exist, and polling would make the platform claim data it cannot obtain. Webhooks invert the dependency: the partner reports, we record.
- **One global sync activity feed.** It cannot answer "is this rental live on this channel", which is the only question the screen exists to answer.
- **Estimate performance when a partner is silent.** A zero with an explicit "not reporting" label is more useful than a plausible number; the latter is how the previous screen failed.
