# 0003 — Market analysis from platform-observed rents

- **Status:** Accepted
- **Date:** 2026-12-04
- **Area:** backend (`/api/ai`), dashboard Compliance → Market analysis
- **Supersedes:** nothing
- **Related:** [0001 — Compliance guardrails](0001-compliance-guardrails.md), [0002 — Grounded listing generation](0002-grounded-listing-generation.md), [docs/MARKET_ANALYSIS.md](../MARKET_ANALYSIS.md)

## Context

The market-intelligence API returns numbers that were typed into a route file. `backend/src/routes/marketIntelligence.routes.ts` contains no database query and no model call: `/summary` returns a hardcoded paragraph and `confidence: 0.87` (`:65-82`), `/investment-analysis` computes ROI with `Math.random()` (`:253-273`), `/competitors` names “Metro Properties” and “Urban Living Co” (`:85-112`), and `/valuation` returns `estimatedValue: 485000` with comparables at “123 Main St” (`:228-250`). Every route applies `authMiddleware.protect` and nothing else, so the numbers are neither scoped to a rental nor to an operator.

The integrations behind the numbers are fabricated too. `backend/src/services/zillow.service.ts:26-36` calls `https://api.zillow.com/v1/property/${rentalId}/comps`, which is not a public Zillow API; `backend/src/services/apartmentsComService.ts:7` defines `https://api.apartments.com/v1`, and its comps method returns an empty list with “not yet implemented” (`:135-151`). `MarketData` (`backend/prisma/schema.prisma:707-719`) has no source or provenance column, and every row is written by a seed script (`backend/prisma/seed.ts:404-446`, `backend/prisma/seed-enhanced.ts:479-489`). No production code reads it.

A landlord can act on any of these figures: set a rent from 2450, approve a purchase from a 12% projected ROI, or forward a valuation to a lender. The failure is not that the numbers are wrong in a statistical sense. It is that the platform presents invented numbers with the shape and confidence language of an analysis, and there is no way for the reader to tell the difference. That is worse than an empty screen.

Two constraints shape the decision. First, the repository has no licensed or public market-data feed, and a real one (MLS, Zillow, apartments.com) is a commercial contract, not an HTTP client. Second, the platform already stores the operator's own rents: `Rental.rent` for asking rents (`backend/prisma/schema.prisma:902`) and `Lease.rentAmount` for signed rents (`:641`), both filterable by city, state, property type, and bedrooms (`:887-900`). That is a real, if narrow, dataset. The decision is to compute from it, publish the sample size, and refuse when it is too thin.

The work is additive. The old surfaces are marked with provenance headers (`marketIntelligence.routes.ts:35-44`) but not repaired; this ADR does not claim they are safe.

## Decision

Add `POST /api/ai/listings/:rentalId/market-analysis`, computed in `backend/src/services/marketAnalysis.service.ts` and registered on the existing `/api/ai` router in `backend/src/routes/ai.routes.ts`.

1. **Platform-observed rents only.** The comp set is the operator's own `Rental` and `Lease` rows: same city and state, same property type, bedrooms within one, subject excluded, and the row belongs to the caller (manager, owner, or creator). City and state are part of the database predicate, and so is ownership; the remaining filters are applied to the rows that pass. No external provider is called in v1. A number the platform did not observe is not returned.
2. **Refuse below three comparables.** A series with fewer than three rows is reported as `null`, with a note giving the count found and the reason the column is empty. If both series are below three, return 409 `INSUFFICIENT_COMPARABLES` with the minimum, the observed sample size, and the filters. No model call, no partial statistic, no estimate. The threshold is a product judgment: a median of two rents is the midpoint of two numbers, and a landlord cannot audit a loss against a sample that small.
3. **Nearest-rank percentiles, no interpolation.** With `n` sorted values, the p-th percentile is the value at rank `ceil(p / 100 * n)`. Every reported figure is an observed rent. Interpolation would manufacture a value between two observations and present it with the same authority as a real one.
4. **The table is the product; the prose is decoration.** The response carries `asking`, `achieved`, and `rentPerSqft` statistics with `sampleSize`; the summary is optional text over them. The model is given the computed figures and checked against them: money figures must be in the computed set, the five fair-housing `RULES` are reused (`backend/src/services/complianceScan.service.ts:34-75`), and `PROHIBITED_TREND_CLAIMS` blocks “market is rising” or “prices up 7%”, because one snapshot has no trend.
5. **Verification failure degrades, it does not fail the request.** A summary that fails verification is replaced by a deterministic summary assembled from the table; the response is 200 with `summary.source: 'DETERMINISTIC'` and `grounding.passed: false`. This differs from ADR 0002's 422-without-text on purpose: there the text is the deliverable and a pasteable ungrounded string is the risk; here the table is the deliverable and the caption is not worth failing a correct analysis over.
6. **No confidence score.** The response publishes the sample size and the quartiles instead of a single confidence number. A confidence of 0.87 on a fabricated 2450 is what created the problem; a confidence on a three-comp median would repeat the mistake with better arithmetic. The reader can see the sample and judge it.
7. **Mark the old surfaces; do not pretend they are fixed.** The legacy market-intelligence routes keep their numbers but set `X-Data-Provenance: SYNTHETIC_DEMO`, a note header, and `Deprecation: true` with a `Link` to the successor. This ADR treats them as deprecated, not repaired. The duplicate mock block in `ai.routes.ts` after `export default router` (`:1121-1361`, four routes unauthenticated, plus `/` at `:1363`; authenticated duplicates at `:1396-1529`) is likewise not fixed here; §7 of the operator doc recommends deletion.

The dashboard panel consumes this contract and does not re-implement the checks.

## Consequences

### Positive

- Every figure the new endpoint returns can be traced to a row the caller owns. The response includes the filters and the sample size, so the number can be reproduced by hand.
- The refusal is explicit and machine-readable. A 409 with `INSUFFICIENT_COMPARABLES`, `"minimum": 3`, and a sample size is a different product from a 200 with an invented 2450, and the dashboard can render it as “not enough data” rather than an error.
- The prose cannot introduce a figure or a trend the table does not support. The verifier's money rule makes the summary a description, not a second source of numbers.
- The fair-housing rules are imported from the compliance scan rather than re-defined, so a phrase the audit scanner treats as a violation cannot be generated as market commentary.
- The endpoint is additive and requires no schema change, no migration, and no new dependency. It reuses tenancy, the compliance rule set, and the existing AI provider.
- The failure mode is honest: no feed, no estimate. An operator who sees 409 knows the platform looked at their portfolio and came up short, not that a service was down.

### Negative

- **Many operators will always get the 409 in v1.** A landlord with one or two buildings in a single city, or a new operator with no signed leases, cannot produce three comps in the exact city/state/type/bedroom band. The endpoint has no external data and no fallback, so for them the feature is a screen that says no. That is the correct trade against inventing a number, but it is a real product limitation and should be described as one.
- **The sample is biased by construction.** It contains the operator's own pricing decisions. If they have under-priced for years, the analysis confirms the under-pricing. If they have one luxury building and two older ones, the median is a blend of their portfolio, not a market.
- **Asking and achieved mean different things and neither is current.** Asking rents are aspirational and can be stale; achieved rents are signed and therefore lag by the lease term. The endpoint reports both rather than pretending one is the market.
- **Nearest-rank gives a low median on even samples.** With four values the median is the second, not the average of the second and third. That is defensible (it is an observed rent) but it is not what a reader expects from “median”, so the docs and the response notes have to say it.
- **The comp filters are crude.** Bedrooms ±1 and exact property type do not adjust for condition, amenities, floor, view, or lease term. A penthouse and a basement suite can share a comp set; a duplex and an apartment cannot. The output is a description of a filter window, not an appraisal.
- **Multi-family buildings can double count.** The schema creates one `Rental` row per unit (the seed does, `backend/prisma/seed.ts:233-246`), and there is no building id to deduplicate on. Forty units in one building look like forty observations.
- **The legacy surfaces remain live.** Marking them is not removing them. A caller that ignores headers still gets 2450, and the duplicate block in `ai.routes.ts` still has four unauthenticated routes. Until they are deleted, the fabricated data is one URL away.
- **No stored analysis snapshot.** The endpoint computes on request. It writes an `AuditEntry` on both outcomes and an `AIUsageLog` when a model was called, but stores no copy of the response. A later dispute can be answered from the audit trail (filters, sample sizes, whether a model ran), not from the figures shown; the same request tomorrow may produce a different sample.
- **The model can still write a bad sentence that no rule catches.** The verifier is a lexicon and a numeric check, not entailment. A misleading emphasis or a claim phrased outside the vocabulary passes.

## Alternatives rejected

1. **Use the seeded `MarketData` table as the source.** Rejected: the rows are synthetic (three in `seed.ts`, random rents in `seed-enhanced.ts:482-483`), the table has no provenance column, and no production writer exists. Serving it would replace one invented number with another and add a database read that makes it look measured. It would also concentrate the problem: every operator would see the same San Francisco and New York rents.
2. **Call Zillow or apartments.com.** Rejected: the URLs in the repository are not public APIs, and a real integration is a commercial agreement, credentials, rate limits, and terms of use, not an `axios` call. Shipping a client against an invented endpoint produces failures that the current code hides behind fallbacks and hardcoded constants. If a licensed feed is adopted later, it should enter through a new decision with provenance and licensing reviewed, not through these services.
3. **Interpolate percentiles.** Rejected: with small samples interpolation invents values between observations (1150 between 1000 and 1200) and presents them with the same precision as a measured rent. Nearest-rank returns only observed rents. The cost — a low median on even samples — is stated rather than smoothed away.
4. **Return a confidence score.** Rejected: the legacy routes already demonstrate the failure. `confidence: 0.87` next to a hardcoded 2450 trains the reader to trust the number. A confidence computed from `n = 3` would be arithmetic over a sample too small to support it, and a confidence of “low” on a 200 still puts a figure on screen. Sample size and quartiles are more informative and harder to misread.
5. **Return 422 when verification fails, matching the listing generator.** Rejected: the listing generator withholds text because text is the deliverable and a pasteable ungrounded string is the harm (ADR 0002, decision 5). Here the deliverable is the table; the summary is a caption. A 422 would hide correct numbers because a sentence was wrong, and the caller would have no way to get the analysis without the prose. Degrading to `DETERMINISTIC` keeps the product and drops the unsupported claim.
6. **Return 200 with null series instead of 409.** Rejected: an empty table is ambiguous. The reader cannot tell “no comps” from “the query failed” from “the feature is broken”, and the natural next move is to supply a number by hand. A 409 with a code, a minimum, and a sample size is a designed answer.
7. **Collect comps platform-wide instead of per operator.** Rejected: the larger sample would price better, but it is not the operator's market, and returning an aggregate built from other landlords' rents makes one tenant's data legible to another. The per-operator query is smaller and refuses more often; that cost is accepted and stated in the operator doc.
8. **Add a source column to `MarketData` and keep the table.** Rejected for this change: the constraint is no schema change, and a provenance column would only make the synthetic rows honestly labelled, not useful. The table has no production reader and no writer other than seeds. If a licensed feed arrives, the storage decision should be made with the feed, not pre-built for it.

## Notes

Operator guide, response contract, limits, and open legal questions: [`docs/MARKET_ANALYSIS.md`](../MARKET_ANALYSIS.md).

The decision not to repair `pricing.service.ts` in this change is deliberate but leaves a live endpoint that calls the fabricated comp path and falls back to constants while reporting `confidence: 'High'` (`backend/src/services/pricing.service.ts:15,33,45-53`). It is named in §7 of the operator doc as a follow-up; it should not be treated as safe because the new endpoint exists.