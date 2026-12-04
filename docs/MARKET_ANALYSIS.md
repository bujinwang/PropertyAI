# Market analysis from the platform's own rent roll

Phase 1 adds a market-analysis endpoint that computes rent statistics from the operator's own `Rental` and `Lease` rows. It does not call a market-data provider, and it refuses to produce a number when the sample is too small. This document describes what it computes, what it refuses, and where it stops. It is not legal advice; the open questions for counsel are collected at §8.

Endpoint: `POST /api/ai/listings/:rentalId/market-analysis`.

## 1. The problem it replaces

The platform already has a market-intelligence surface, and every number on it is invented. `backend/src/routes/marketIntelligence.routes.ts` imports no model and reads no database; each handler returns a literal. Some examples:

| Endpoint | What it returns | How it is produced |
|---|---|---|
| `GET /api/market-intelligence/` | `averageRent: 2450`, `vacancyRate: 0.08`, `marketTrend: "increasing"`, `demandScore: 0.85` | literals, `marketIntelligence.routes.ts:47-62` (rent at `:50`) |
| `GET /api/market-intelligence/summary` | “strong growth … increasing 5.2% year-over-year”, `confidence: 0.87` | literals, `:65-82` (content at `:68`, confidence at `:69`) |
| `GET /api/market-intelligence/competitors` | “Metro Properties”, “Urban Living Co”, rents 2380 and 2520 | literals, `:85-112` (names at `:90` and `:99`) |
| `GET /api/market-intelligence/valuation` | `estimatedValue: 485000`, comparables at “123 Main St” and “456 Oak Ave” | literals, `:228-250` (value at `:234`, comps at `:237-238`) |
| `GET /api/market-intelligence/investment-analysis` | ROI, cash flow, appreciation | `Math.random()`, `:253-273` (at `:260-262`) |
| `GET /api/market-intelligence/rental-analysis` | `averageRent: 2450` | literal, `:276-300` (at `:282`) |

Every route applies `authMiddleware.protect` and nothing else: no tenancy, no ownership check, no query. The same user gets the same San Francisco and New York numbers regardless of which rental they asked about.

Two service modules make the fabrication look like an integration:

- `backend/src/services/zillow.service.ts:26-36` calls `https://api.zillow.com/v1/property/${rentalId}/comps` (`:28`) with a `zws-id` header (`:31`). `https://api.zillow.com/v1` is not a public Zillow API; the publishing method below it (`:38-41`) does not make a network call at all — it logs and returns success.
- `backend/src/services/apartmentsComService.ts:7` defines `https://api.apartments.com/v1`. The comparable method (`:135-151`) returns an empty list and the message “Apartments.com comparable properties feature not yet implemented” (`:141-146`). The publishing methods (`:75-133`) POST to the same invented base URL.

The database does not rescue this. `MarketData` (`backend/prisma/schema.prisma:707-719`) has `averageRent`, `location`, `vacancyRate`, `bedrooms`, `dataDate`, and `propertyType`. It has no `source`, `provider`, `observedAt`, or `asOf` column, so a row cannot say where its number came from. The only writes are seed scripts: `backend/prisma/seed.ts:404-446` inserts three rows (San Francisco 1BR at 3500, San Francisco 2BR at 4200, New York 1BR at 3200, all dated 2025-01-01), and `backend/prisma/seed-enhanced.ts:479-489` and `backend/prisma/seed/data/marketData.ts:33` insert more synthetic rows (the enhanced seed uses `Math.random()` for rent and vacancy, `:482-483`). No production code reads `prisma.marketData`.

**The markers are not a fix.** The routes now set provenance headers at the router (`marketIntelligence.routes.ts:35-45`) and include `dataProvenance: 'SYNTHETIC_DEMO'` plus a note in object bodies (`:29-33`). The test `backend/src/__tests__/market-intelligence-provenance.test.ts` locks that contract. The numbers are unchanged. `averageRent: 2450` is still 2450, the ROI is still random, and “Metro Properties” is still not a company. The markers make the data honest to a machine; they do not make it useful.

The duplicate block in `backend/src/routes/ai.routes.ts` is worse. After `export default router` at `:1116`, the file registers another set of market endpoints — `/competitors` (`:1121-1201`), `/opportunities` (`:1203-1253`), `/trends` (`:1255-1305`), and `/forecasts` (`:1307-1361`). Those four have no `authenticateToken`, so they are unauthenticated JSON literals. The file also registers `/alerts` (`:1396-1428`), `/valuation` (`:1430-1462`), `/investment-analysis` (`:1464-1494`), and `/rental-analysis` (`:1496-1529`) with authentication. These are not fixed by this work either; §7 lists them with a recommendation.

Why this matters beyond tidiness: a landlord can read 2450, 485000, or a 12% projected ROI and set a rent or approve a purchase against it. The number looks computed. Nothing on the screen says it was typed into a route file, and until the provenance headers landed nothing in the response said so either.

## 2. What replaces it

`POST /api/ai/listings/:rentalId/market-analysis` computes from rows the platform already stores. The route is registered on the existing `/api/ai` router in `backend/src/routes/ai.routes.ts` at `:995-1114`, next to the grounded listing route at `:844-968`. The logic lives in `backend/src/services/marketAnalysis.service.ts`.

```
JWT + tenancy
  -> load the subject Rental (404 if absent)
  -> query comparable Rentals (asking series)
  -> query comparable Leases (achieved series)
  -> if neither series reaches the minimum: 409, no model call
  -> compute nearest-rank statistics
  -> optional model-written summary
  -> verify the summary against the computed set
       pass -> 200, source: MODEL
       fail -> 200, source: DETERMINISTIC, summary assembled from the table
```

**Tenancy.** The route mounts `authenticateToken` and `requireRentalAccess(rentalIdFromParams)` (`ai.routes.ts:997-998`), the same pair the grounded listing route uses (`:846-847`). ADMIN, the rental's manager, owner, or creator is admitted; anyone else gets 403. An unknown rental is 404. The path id is the only rental id the handler reads, so a body `rentalId` cannot point at a different property.

**Comparable set.** A row is comparable when all of the following hold:

- same `city` and `state` as the subject (`backend/prisma/schema.prisma:887-888`);
- same `propertyType` (`:893`);
- `bedrooms` within one of the subject's (`:900`);
- the row is not the subject (`rentalId` excluded);
- the row is part of the operator's portfolio: `managerId`, `ownerId`, or `createdById` is the caller (`:911-913`), so one landlord cannot see another landlord's rents.

The asking series is `Rental.rent` (`:902`) for rows that are currently active (`isActive: true`, `rent > 0`). The achieved series is `Lease.rentAmount` (`:641`) for leases whose `startDate` (`:639`) falls inside a 24-month lookback; the window is reported in the response as `filters.achievedWindowMonths`. Lease status is deliberately not consulted: a signed lease is historical evidence, and the unit may have been taken off the market after signing, so requiring an active lease would make the achieved series structurally empty. A `Lease` row is unique per rental (`:648`), so “achieved” means the rent on the current signed lease, not a history of every renewal. There is no time series to compute.

**Why those filters.** City, state, and property type are the smallest set that keeps a house in Edmonton from being compared with a condo in Toronto. Bedrooms ±1 is wide enough to find comps in a thin market and narrow enough that a studio is not compared with a three-bedroom. Both are heuristics, not a market definition; §6 covers what they miss.

**Why operator-scoped.** The comp queries are restricted to rows the caller manages, owns, or created, the same rule `requireRentalAccess` uses. A platform-wide sample would be larger and would price better in a thin market, but it is not the operator's market, and returning an aggregate that contains other landlords' rents makes one tenant's data legible to another. The cost is a smaller sample and more 409s; §6 states it.

**Nearest-rank percentiles.** With the sample sorted ascending and `n` values, the p-th percentile is the value at rank `ceil(p / 100 * n)`, 1-indexed. There is no interpolation between neighbours. With `n = 4` and values 1000, 1200, 1400, 2000:

- p25: `ceil(0.25 * 4) = 1` → 1000
- median: `ceil(0.50 * 4) = 2` → 1200
- p75: `ceil(0.75 * 4) = 3` → 1400

Interpolation would report 1150 and 1500 — numbers no landlord ever asked for. Nearest-rank returns an observed rent, which is the only kind of number this endpoint is entitled to report. The cost is that the median of an even-sized sample is the lower of the two middle values, not their average; the doc says so rather than hiding it behind a formula.

**Rent per square foot.** When the subject and the asking comps carry `size` (`:899`), the response includes a median asking rent per square foot and its own sample size. When size is missing, the field is `null`; the endpoint does not guess a size or borrow one from another unit.

## 3. Request and response contract

Body: empty. The endpoint takes no parameters, because the subject is the path and the comp set is derived. Any body is ignored.

### 200

```json
{
  "success": true,
  "data": {
    "subject": {
      "rentalId": "string", "city": "Edmonton", "state": "AB",
      "propertyType": "APARTMENT", "bedrooms": 2, "bathrooms": 1,
      "size": 850, "rent": 1800, "deposit": 1800
    },
    "filters": {
      "city": "Edmonton", "state": "AB", "propertyType": "APARTMENT",
      "bedroomsMin": 1, "bedroomsMax": 3,
      "askingWindow": "current listings", "achievedWindowMonths": 24
    },
    "asking": { "sampleSize": 5, "median": 1850, "p25": 1700, "p75": 2000, "min": 1600, "max": 2100 },
    "achieved": { "sampleSize": 3, "median": 1780, "p25": 1750, "p75": 1800, "min": 1725, "max": 1800 },
    "rentPerSqft": { "sampleSize": 4, "median": 2.18 },
    "summary": {
      "text": "string",
      "source": "MODEL",
      "grounding": { "version": "1.0.0", "passed": true, "attempts": 1, "violations": [] }
    },
    "notes": ["string"]
  }
}
```

| Field | Meaning |
|---|---|
| `subject` | The rental the analysis is about. Nulls are copied from the row, not filled in. |
| `filters` | The comp set that produced the numbers. `bedroomsMin`/`bedroomsMax` are the inclusive bounds; `achievedWindowMonths` is the lease lookback (24); `askingWindow` is the literal string `"current listings"`, because the asking series is the current rent roll rather than a windowed history. |
| `asking` | Present when the asking series has at least the minimum sample. `sampleSize` is `n`; `median`, `p25`, `p75`, `min`, and `max` are observed rents. |
| `achieved` | Same shape, from signed leases. Either series can be null independently. |
| `rentPerSqft` | Median asking rent per square foot, only when at least the minimum asking comps carry a size. |
| `summary.source` | `MODEL` when the text passed verification, `DETERMINISTIC` when it was assembled from the table after a failure. |
| `summary.grounding` | `version` is the rule-set version, `passed` is the verification result, `attempts` is how many drafts were produced, `violations` are the findings from the final attempt. |
| `notes` | Caveats the server wants shown with the figures (for example that a series was unavailable, or that the sample is the operator's own portfolio). |

A series with one or two observations is returned as `null`, not as a percentile: `notes` gives the count that matched and says the column is empty because the sample is below the floor. The 409 fires only when both series are null.

The text is not a source of figures. A consumer that wants a number reads `asking`, `achieved`, or `rentPerSqft`; the prose is a caption over the table.

### 409

Returned when neither series can meet the minimum.

```json
{
  "success": false,
  "error": {
    "code": "INSUFFICIENT_COMPARABLES",
    "message": "Not enough comparable rentals to price this unit. 2 found; 3 required.",
    "minimum": 3,
    "sampleSize": 2,
    "filters": { "city": "Edmonton", "state": "AB", "propertyType": "APARTMENT", "bedroomsMin": 1, "bedroomsMax": 3, "askingWindow": "current listings", "achievedWindowMonths": 24 }
  }
}
```

`sampleSize` is the size of the larger series, so the caller can tell 0 comps from 2. `filters` is the same object as the 200 response, so the operator can see which market came up short. There is no `estimatedRent` field, no range, and no placeholder number.

### Other responses

| Status | When |
|---|---|
| 400 | the tenancy resolver received no rental id (defensive; the route path always supplies one) |
| 401 | no or invalid token |
| 403 | caller is not ADMIN, manager, owner, or creator of the rental |
| 404 | the rental id does not resolve |
| 500 | an unexpected server error, such as a database read failure |

There is no 502. A model provider failure is absorbed by the service and returned as 200 with a deterministic summary (§5), because the table does not depend on the model.

## 4. Refusal as a feature

Each series is held to the same floor. With fewer than **3** observations it is returned as `null` and the `notes` array says how many matched and why the column is empty; the endpoint does not print a percentile from one or two rents. If neither series reaches three, the endpoint returns 409 `INSUFFICIENT_COMPARABLES`. It does not call the model, does not compute a partial statistic, and does not return an estimate.

The threshold is a product decision, not a statistical one. A median of two rents is the midpoint of two numbers; a “p25” and “p75” are the two numbers themselves. The output would have the shape of an analysis and none of the content. A landlord who prices against it loses money in a way they cannot audit: there is no third observation to check the estimate against, and the platform cannot show which two rents produced it.

Three is the smallest sample where the median is an observed value with a neighbour on each side, and where a person can check the calculation by hand. It is still a small sample. The endpoint does not claim otherwise — it reports `sampleSize` next to every statistic and repeats the number in the prose rules (§5) so the text cannot describe a three-comp median as a market rate.

The refusal is deliberately an HTTP error rather than a 200 with nulls. A 200 with `asking: null` renders as a panel with empty cells; the operator's next move is to ask again or to type a number. A 409 with a code and a sample size is a different message: the platform looked, found two comps, and declined. The dashboard maps 409 to an “insufficient” state, not a failure toast, and shows “2 found, 3 required. We will not estimate from a sample this small.”

The cost is real and is stated in §6: an operator with a small portfolio will see this screen often, and the platform has no external data to fall back on.

## 5. Prose is decoration

The computed table is the product. The summary is a sentence or two that helps an operator read it. That ordering decides the failure policy.

The model is given the computed figures and asked to describe them. Its output is then checked:

- **Money figures** must appear in the computed set: the subject's rent and deposit, and every median, p25, p75, min, max, and rent-per-square-foot median the response carries. A summary that says “the median is $2,100” when the median is $1,850 is rejected with `NUMBER_NOT_IN_FACTS`. This is the same class of check as the listing generator's numeric rule, but the reference set is the computed table, not a fact sheet.
- **Fair-housing rules** are the five `RULES` from `backend/src/services/complianceScan.service.ts:34-75`, imported rather than re-defined. A match is `FAIR_HOUSING_VIOLATION`, at the rule's own severity. A summary that describes the market in terms of who lives there fails the same rules an audit scan would apply.
- **Unverifiable marketing claims** — “safe neighbourhood”, school quality, “family-friendly”, “walking distance”, “exclusive” — are `PROHIBITED_CLAIM`. The list is intentionally short; it covers the claims the CMA contract names, not the full listing lexicon.
- **Trend claims are prohibited.** The `TREND_CLAIMS` patterns reject “the market is rising”, “prices are up 7%”, “rents will climb”, year-over-year and month-over-month language, and appreciation. The violation code is `PROHIBITED_TREND_CLAIMS`. One snapshot has no trend. The endpoint cannot know whether the market is rising, and a sentence that says so is not grounded in anything it computed.

A failing draft gets one repair attempt with the violations fed back. If the second draft also fails, the endpoint returns **200** with `summary.source: 'DETERMINISTIC'` and a summary assembled from the table, with `grounding.passed: false`, `attempts: 2`, and the violations attached. It does not return 422 and it does not withhold the figures.

This is the opposite of the grounded listing policy. In [docs/GROUNDED_LISTINGS.md](GROUNDED_LISTINGS.md) §5, a failed verification is a 422 with no text, because there the text **is** the deliverable: it is copied into a listing and published, and a warning on a 200 would be pasted away. Here the deliverable is the table. Withholding the prose would not withhold a number — the numbers are already computed and verified by construction — and failing the request would hide a correct table because a caption was wrong. The safe degradation is to drop the caption and say so, not to drop the analysis.

A provider failure is the same judgment. If the model cannot be reached, the endpoint returns the table with a deterministic summary: 200, `source: 'DETERMINISTIC'`, `grounding.passed: false`, and a `MODEL_ERROR` violation carrying no provider text. There is no 502 on this route. The analysis does not depend on the model, so an outage does not take it down; the raw provider error is logged server-side only, because provider messages have carried prompt fragments and keys.

The deterministic summary is not a template with blanks. It states the sample size, the median, and the interquartile range for each series that exists, and names the series that does not. It carries no adjective that the verifier would have blocked.

## 6. Limits and known gaps

1. **The sample is the operator's own portfolio.** Every comp is a `Rental` or `Lease` row belonging to the caller. The operator's own pricing decisions are in the sample: if they have kept rents below market for five years, the median says the market is below where it is. The endpoint measures the portfolio, not the market, and the label should not pretend otherwise.
2. **Asking rents are aspirational.** `Rental.rent` is what the operator is asking, not what a tenant agreed to. It can be stale, above what the unit will clear, or a placeholder. Achieved rents are signed and therefore firmer, but they lag: a lease signed two years ago reflects the market of two years ago, not today's.
3. **No external feed exists in this repository.** There is no Zillow, apartments.com, or MLS integration (the modules that claim to be one are fabricated; §1). A single-landlord portfolio in a small city will often have fewer than three comps in the exact city/state/type/bedroom band, so the 409 is a normal outcome, not an edge case. The endpoint has no fallback, by design.
4. **No rent per square foot without size.** If `Rental.size` is null on the subject or the comps, the field is null. The endpoint does not infer size from bedrooms or from another unit in the building.
5. **No time series.** `Lease` is one row per rental, unique on `rentalId` (`schema.prisma:648`), so there is no renewal history to compare. The endpoint reports one snapshot and explicitly prohibits trend language (§5). “Market is rising” cannot be computed from one snapshot, and the output will not say it.
6. **Multi-family buildings can double count.** The seed creates one `Rental` row per unit (`backend/prisma/seed.ts:233-246`), and the schema allows it. A 40-unit building can contribute 40 comps that share a location, condition, and owner — not 40 independent observations. The endpoint does not deduplicate by building (there is no building id on `Rental`), so a large operator's sample is narrower than its `sampleSize` suggests.
7. **Bedrooms ±1 and exact type are heuristics.** A 2-bedroom penthouse and a 2-bedroom basement suite are in the same comp set; a duplex and an apartment are not. There is no adjustment for condition, amenities, floor, view, or lease term. The table is a description of a crude comp set, not an appraisal.
8. **The median is nearest-rank.** For an even-sized sample it is the lower middle value, not the average of the two middle values. This is stated here and in the response's `notes`; a consumer that expects the arithmetic mean of the middle pair will read the table as slightly low.
9. **Not an appraisal and not a CMA in the regulated sense.** See §8. The output is a summary of observed rents in a filter window, not a professional opinion of value.

## 7. Fabricated surfaces this work does not fix

The new endpoint is additive. The old surfaces still serve their old numbers. They are marked, not repaired, and the marker is a header, not a correction.

| Surface | File:line | Status after this work | Recommendation |
|---|---|---|---|
| `/api/market-intelligence/*` (all routes) | `backend/src/routes/marketIntelligence.routes.ts:47-331` | Live, authenticated, still returns literals; now sets `X-Data-Provenance: SYNTHETIC_DEMO` and `Deprecation: true` per response (`:35-45`) | **Deprecate, then delete.** The dashboard should move to the market-analysis panel; once no caller remains, remove the router. Do not try to make these routes real — the endpoint shapes (competitors, valuation, forecasts) imply data the platform does not have. |
| Duplicate mock block in `ai.routes.ts` | `backend/src/routes/ai.routes.ts:1121-1361` (unauthenticated: `/competitors`, `/opportunities`, `/trends`, `/forecasts`), `:1396-1529` (authenticated: `/alerts`, `/valuation`, `/investment-analysis`, `/rental-analysis`) | Live. Registered **after** `export default router` at `:1116`; the unauthenticated four are reachable without a token. | **Delete.** These duplicate the market-intelligence router and are strictly worse (four have no auth). Removing them is a small, contained change; leaving them means the fabricated surface survives the deprecation of the router above. |
| Zillow comps service | `backend/src/services/zillow.service.ts:26-36`; called by `backend/src/services/marketData.service.ts:5-13` | Live, calls a URL that is not a real API; every call fails or returns nothing. | **Deprecate with the route.** `GET /api/market-data/comps/:propertyId` (`backend/src/routes/marketData.routes.ts:6`) is also unauthenticated (`backend/src/app.ts:189` mounts it with no auth). Remove the route first; then the service. |
| apartments.com comps | `backend/src/services/apartmentsComService.ts:135-151` | Returns an empty list and a “not yet implemented” message. | **Deprecate.** It is not a comp source and never was. The publishing methods (`:75-133`) are a separate integration decision; they also POST to an invented base URL (`:7`). |
| Pricing recommendation | `backend/src/services/pricing.service.ts:5-43` | Live. Calls the Zillow/apartments.com path (`:15`), falls back to constants (`avgRentPerSqFt: 1.5`, `medianRent: 1500`, `:45-53`), and labels the result `confidence: 'High'` (`:33`) with no basis. | **Replace the data source or deprecate the endpoint.** This is the highest-risk leftover: it returns a rent recommendation with a confidence label, built on a failed comp call. The constants are not a market. |
| `MarketData` table | `backend/prisma/schema.prisma:707-719`; seeds at `backend/prisma/seed.ts:404-446`, `backend/prisma/seed-enhanced.ts:479-489`, `backend/prisma/seed/data/marketData.ts:33` | Still has no provenance column; rows are synthetic; no production reader. | **Do not build on it.** Add a `source` column only if a real feed is ever adopted; until then the table is dead weight. Deleting it is a migration and is out of scope for this change. |
| trulia / realtor publishing stubs | `backend/src/services/trulia.service.ts:1-6`, `backend/src/services/realtor.service.ts:1-6` | Return success after a `console.log`; no network call. | **Deprecate or implement** as part of the publishing decision, not the market-analysis decision. |

Two clarifications:

- The provenance headers and `Deprecation: true` are a machine-readable warning, not a fix. A caller that ignores headers still gets 2450.
- `docs/research/fabricated-data-audit.md` is the wider inventory of fabricated data in the repository; it is referenced from the market-intelligence router (`marketIntelligence.routes.ts:27`). This section covers only the surfaces that a reader of the market-analysis feature is likely to reach.

## 8. For counsel and product

These are open questions, not conclusions this code settles.

1. **Is a CMA an appraisal where we operate?** Every jurisdiction draws the line differently. Some require a licensed appraiser for an opinion of value above a threshold; some exempt a broker's comparative market analysis produced in the ordinary course; some regulate the label. The endpoint reports observed rents and quartiles, not an opinion of value, but the line between “market analysis” and “appraisal” may depend on how the output is used and described. Counsel should review the endpoint name, the UI copy, and the disclaimer before launch.
2. **What disclaimer is required?** The output is derived from the operator's own records, may be based on as few as three observations, and is not a survey of the market. A disclaimer that says so is different from a generic “for informational purposes” line. Whether it must be shown on screen, in an export, or attached to a price recommendation is a product and legal question.
3. **Does refusing to estimate create a duty to advise?** If the platform knows the sample is too small and says only “not enough data”, does it owe the landlord an explanation of what would be enough, or a referral? The current UI explains the threshold and the comp set (§4); whether that is sufficient, or whether it creates an expectation the platform will estimate once data arrives, is open.
4. **How should “no data” be presented to a landlord who needs a number today?** The refusal is correct and unhelpful at the same time. The product options are: show the comp count and the filters so the operator can widen the search; explain that the platform has no external feed; suggest a local broker or appraiser. The one option that is not available is inventing a number. The UI should not offer a “use anyway” button.
5. **Recordkeeping.** Does a refused analysis need to be retained? The endpoint writes an `AuditEntry` with action `MARKET_ANALYSIS_REFUSED`, the filters, and the sample sizes, but no figure; it stores no analysis snapshot. That is a record that the platform declined, not a record of a rent. If a landlord later claims the platform told them a number, the audit entry is the defence; whether it is sufficient evidence, or whether a fuller refusal record is needed, is counsel's call.
6. **Naming.** “Market analysis” may imply a broader survey than the endpoint performs. “Portfolio rent comparison” is more accurate and less useful as a product name. The name is a legal and product decision, not a code one.
