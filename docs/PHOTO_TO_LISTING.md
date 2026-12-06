# Photo-to-listing fact extraction

Phase 2 roadmap item T2.11 adds photo-to-listing fact extraction to PropertyFlow AI: an operator picks one photo already stored on a rental, a Gemini vision model reports only what is visibly present, and the server turns those observations into a narrow set of proposed amenities and appliances. A person then checks the proposals and explicitly applies them. The model never writes to the listing, never generates copy, and never supplies bedrooms, bathrooms, size, rent, schools, safety, or neighborhood claims.

This is the operator and engineer guide. It describes what the code does today, which claims the pipeline refuses, and what the record can and cannot prove. Nothing here is legal advice.

Status of this change set: the schema, migration, provider, service, routes, dashboard tab, and tests ship together. The provider is not configured in a checkout without `GEMINI_API_KEY`; in that deployment every analyze request returns 503 and leaves an auditable `BLOCKED` row, which is expected and tested.

## 1. The problem

A rental listing needs facts: does the kitchen have a dishwasher, are the floors hardwood, is there a balcony? Operators often have photographs that show the answer but no structured field for it, so the facts are retyped by hand or omitted. A vision model can read visible features from the photo and save that work.

The same shortcut is dangerous for anything a photograph cannot establish. A picture cannot prove the bedroom count, the square footage, the rent, the school district, the crime rate, or whether the unit suits a particular family. Those are material representations owned by the `Rental` record, and inferring them from pixels would launder a guess into a listing fact. Fair-housing risk adds a second boundary: a model describing a photo can produce text that excludes or steers protected classes, and that text must not become listing data.

The product therefore treats the model output as a **proposal with provenance**: observations are normalized, material numeric claims are dropped, fair-housing language blocks the row, proposals are derived server-side from a fixed lexicon, and nothing reaches the rental until a human calls apply.

## 2. What the pipeline does, end to end

```
JWT + rental tenancy (route, path rentalId only)
  -> parse :imageId as a positive integer
  -> load RentalImage where id AND rentalId match
       missing/foreign -> 404 IMAGE_NOT_FOUND (no row)
  -> create PENDING PhotoListingAnalysis row
  -> provider.extract({ imageUrl, mimeType })
       no GEMINI_API_KEY -> BLOCKED row + 503 (auditable attempt)
       provider failure  -> FAILED row + 502, sanitized
  -> normalize roomType/condition/lighting/observations
       numeric material claim -> drop label + UNSUPPORTED_FACT warning
  -> fair-housing scan over surviving observation labels
       hit -> BLOCKED row, observations NULL, violations JSON + 422
  -> derive proposedAmenities / proposedAppliances from fixed lexicons
  -> COMPLETED row with observations, proposals, warnings
  -> audit PHOTO_FACTS_EXTRACTED
  -> AIDisclosure (IMAGE_ANALYSIS / GOOGLE / photo-fact-extraction)
  -> best-effort AIUsageLog (toolName photo_fact_extraction)
  -> 200 { analysis, image }

human selects a subset of proposed facts
  -> POST .../analyses/:analysisId/apply
  -> validate analysis belongs to rental, is COMPLETED, not applied
  -> validate every selected string against that row proposals
  -> atomic claim (appliedAt is null -> set), merge amenities (cap 50)
  -> create missing Appliances with type PHOTO_EXTRACTED
  -> audit PHOTO_FACTS_APPLIED (no AI disclosure: this is a human action)
  -> 200 { analysis, rentalFacts }
```

1. **Tenancy first.** All three routes mount `authenticateToken` and `requireRentalAccess(rentalIdFromParams)` (`backend/src/routes/ai.routes.ts:1195-1293`). The resolver reads `req.params.rentalId` only (`backend/src/middleware/complianceAccess.ts:147-148`), so a body or query value cannot redirect the check.
2. **The photo must belong to the rental.** The service loads `RentalImage` with both `id: imageId` and `rentalId` (`backend/src/services/photoFact.service.ts:486-489`). A photo from another rental is indistinguishable from a missing one: 404 `IMAGE_NOT_FOUND`.
3. **The row exists before the provider call.** A `PENDING` `PhotoListingAnalysis` is created at `backend/src/services/photoFact.service.ts:496-507`, carrying the image id, image URL, provider, model, prompt hash, and requester. An unconfigured or failing deployment therefore leaves an attempt, not a silent 5xx.
4. **The provider reads bytes, not the database.** It receives one image URL and MIME type. It never sees the rental record, address, rent, tenant, or listing copy (`backend/src/services/photoFactProvider.ts:21`, `:287-357`).
5. **Normalization is server-side.** The model returns free text; the service maps room/condition/lighting onto closed values, drops malformed observations, removes unsupported numeric claims, deduplicates, and caps the list at 20 (`backend/src/services/photoFact.service.ts:35`, `:258-320`).
6. **Fair housing blocks completion.** Surviving labels are scanned against the shared compliance rules before proposals are derived (`backend/src/services/photoFact.service.ts:208-224`, called at `:550-569`). A match sets `BLOCKED`, stores violation excerpts, nulls `observations`, and returns 422.
7. **Proposals are derived, not accepted.** The service matches observation labels against `PHOTO_AMENITY_LABELS` and `PHOTO_APPLIANCE_LABELS` by case-insensitive substring (`backend/src/services/photoFact.service.ts:56-122`, `:231-248`). The provider has no amenity or appliance array the server trusts.
8. **Completion records the evidence.** The `COMPLETED` row stores normalized observations, proposals, warnings, and `completedAt` (`backend/src/services/photoFact.service.ts:583-596`). Audit and AI-disclosure writes follow on the success path only.
9. **Apply is a second, human call.** The apply route reads only `amenities` and `appliances` from the body (`backend/src/routes/ai.routes.ts:1272-1293`). It validates each selection against that analysis row, claims the row atomically, merges the rental arrays, and records who applied which subset and when.

## 3. Request contract

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/ai/listings/:rentalId/photos/analyses` | Analysis history for the rental, newest first |
| `POST` | `/api/ai/listings/:rentalId/photos/:imageId/analyze` | Read one stored photo and create an analysis row |
| `POST` | `/api/ai/listings/:rentalId/photos/analyses/:analysisId/apply` | Apply a checked subset of proposals to the rental |

All three require a JWT and rental access. The rental id always comes from the path. There is no body rental id and no query fallback on these routes.

### List analyses

`GET /api/ai/listings/:rentalId/photos/analyses` returns:

```json
{ "success": true, "data": { "items": [ /* SerializedPhotoAnalysis */ ] } }
```

Items are ordered `createdAt` descending, then `id` descending (`backend/src/services/photoFact.service.ts:619-628`). The service clamps the limit to 1-50 with a default of 20. The route calls `listAnalyses(rentalId)` without a limit (`backend/src/routes/ai.routes.ts:1201`), so the HTTP response today contains at most 20 items. There is no pagination, no status filter, and no cursor.

Each item is the whitelisted projection in §10. Blocked and failed rows are listed too; that is what makes an attempt auditable. The list never includes `promptHash`, `errorMessage`, `requestedById`, `blockReason`, or the raw `violations` payload.

### Analyze one photo

`POST /api/ai/listings/:rentalId/photos/:imageId/analyze` has no request body. `:imageId` must match `^\d+$` and parse to a positive safe integer; anything else is 400 `INVALID_INPUT` before the service runs (`backend/src/routes/ai.routes.ts:1164-1168`, `:1215-1225`).

A 200 response is:

```json
{
  "success": true,
  "data": {
    "analysis": {
      "id": "clx...",
      "rentalId": "clx...",
      "imageId": 42,
      "imageUrl": "/uploads/...",
      "provider": "gemini",
      "model": "gemini-2.5-flash",
      "status": "COMPLETED",
      "roomType": "KITCHEN",
      "condition": "GOOD",
      "lighting": "NATURAL",
      "observations": [
        { "label": "Granite countertops", "category": "FEATURE", "confidence": 0.9 }
      ],
      "proposedAmenities": ["Granite countertops", "Hardwood floors"],
      "proposedAppliances": ["Refrigerator"],
      "warnings": [],
      "disclosureLabel": "AI-extracted from photo",
      "disclosureRequired": true,
      "createdAt": "2026-12-06T18:00:00.000Z",
      "completedAt": "2026-12-06T18:00:12.000Z",
      "appliedAt": null,
      "appliedAmenities": [],
      "appliedAppliances": []
    },
    "image": { "id": 42, "url": "/uploads/..." }
  }
}
```

The analysis object is a proposal. `appliedAt` is null and the applied arrays are empty until a separate apply call. Nothing has been written to `Rental` at this point.

### Apply selected facts

`POST /api/ai/listings/:rentalId/photos/analyses/:analysisId/apply` accepts:

```json
{ "amenities": ["Hardwood floors"], "appliances": ["Refrigerator"] }
```

- `amenities` and `appliances` are optional, but at least one selected fact is required.
- Each array must contain strings only. A non-array or non-string is 400 `INVALID_FACTS`.
- Each value must case-insensitively match one of the analysis row proposals. An arbitrary fact, even a real amenity the model did not propose, is 400 `INVALID_FACTS` with the allowed values in the message.
- Blanks, duplicates, and casing are normalized. The stored values are the canonical lexicon strings, not the caller string.
- Any other body field is ignored. The integration test sends `rent` and asserts the rental rent is unchanged.

A 200 response is:

```json
{
  "success": true,
  "data": {
    "analysis": { "id": "clx...", "appliedAt": "2026-12-06T18:05:00.000Z", "appliedAmenities": ["Hardwood floors"], "appliedAppliances": ["Refrigerator"], "...": "..." },
    "rentalFacts": {
      "amenities": ["Parking", "Hardwood floors"],
      "appliances": ["Refrigerator"]
    }
  }
}
```

`rentalFacts` is the post-apply state: existing amenities first with new facts appended, and existing appliance names followed by newly created ones.

## 4. Every error code

Service errors use `{ success: false, error: { code, message, violations? } }`. The tenancy middleware predates this contract and returns `{ success: false, message }` with no code; that difference is visible to clients.

| HTTP | Code | When | Message |
|---|---|---|---|
| 400 | `INVALID_INPUT` | `:imageId` is not a positive integer | `A positive numeric photo id is required.` |
| 400 | `INVALID_FACTS` | Selection is not an array of strings, names a fact the analysis did not propose, or both lists are empty | varies; see below |
| 401 | *(none)* | missing/invalid JWT | `Not authorized, token failed` / `Not authorized, no token` |
| 401 | *(none)* | authenticated middleware sees no user | `Not authorized` |
| 403 | *(none)* | authenticated but not ADMIN, manager, owner, or creator | `You do not have access to this rental` |
| 404 | `IMAGE_NOT_FOUND` | photo id does not exist on this rental | `Photo not found for this rental.` |
| 404 | `ANALYSIS_NOT_FOUND` | analysis id does not exist on this rental | `Photo analysis not found for this rental.` |
| 404 | `RENTAL_NOT_FOUND` | rental disappeared inside the apply transaction | `Rental not found.` |
| 409 | `ANALYSIS_NOT_COMPLETED` | row is `PENDING`, `BLOCKED`, or `FAILED` | `Only a completed photo analysis can be applied.` |
| 409 | `ALREADY_APPLIED` | row already has `appliedAt`, including a lost claim race | `These photo facts have already been applied.` |
| 409 | `AMENITY_LIMIT_REACHED` | merged amenities would exceed 50 | `This rental already has 50 amenities. Remove one before applying another.` |
| 422 | `FAIR_HOUSING_VIOLATION` | observation labels match a fair-housing rule | `The photo description contains a fair-housing violation.` |
| 500 | `PHOTO_ANALYSIS_FAILED` | unexpected controller/service exception | `Photo fact extraction is unavailable right now.` |
| 502 | `PHOTO_ANALYSIS_FAILED` | provider call failed or returned unusable output | `Photo fact extraction is unavailable right now.` |
| 503 | `PHOTO_ANALYSIS_NOT_CONFIGURED` | no `GEMINI_API_KEY` in this deployment | `Photo fact extraction is not configured for this deployment.` |

`INVALID_FACTS` messages are specific: `Unknown amenity "<value>". Allowed amenities: <list>.`, `Unknown appliance "<value>". Allowed appliances: <list>.`, `Select at least one proposed amenity or appliance to apply.`, or `<field> must be an array of strings.` (`backend/src/services/photoFact.service.ts:447-458`, `:666-708`).

A 422 body also carries `error.violations`, an array of `{ ruleId, severity, excerpt }`. The excerpt is up to about 80 characters around the match with whitespace collapsed (`backend/src/services/photoFact.service.ts:180-185`).

Provider exception text is deliberately not returned, not persisted as an error message, and not logged in full. The 502 message is fixed, and an unexpected non-service error becomes a 500 with the same fixed code. The integration test asserts an upstream string does not appear in the response body.

## 5. Material facts: what a photograph cannot establish

The prompt forbids the model from stating bedrooms, bathrooms, square footage, dimensions, lot size, rent, deposit, price, dollar amounts, schools, safety, crime, neighborhood quality, or suitability for families and protected classes (`backend/src/services/photoFactProvider.ts:78-86`). A prompt is an instruction, not an enforcement mechanism, so the server enforces the numeric half independently.

`UNSUPPORTED_FACT_PATTERNS` (`backend/src/services/photoFact.service.ts:192-198`) drops an observation label when it matches:

- a count followed by beds/bedrooms/br/baths/bathrooms/ba;
- a number followed by sq ft, sqft, square feet, square foot, square metres/metres, or sq m;
- a dollar amount;
- a number followed by dollars/usd/per month;
- the words rent, deposit, price, or cost within 15 non-digit characters of a number.

The label is discarded, not rewritten. The row records one `warnings` entry per dropped label:

```json
{ "code": "UNSUPPORTED_FACT", "excerpt": "3 bedrooms", "message": "Bedroom, bathroom, size and price facts come from the rental record, not a photo." }
```

Consequences that follow from the design:

- **Those facts stay owned by `Rental`.** `bedrooms`, `bathrooms`, `size`, `rent`, and `deposit` are never read from the analysis and never returned by it. The integration test asserts the analysis has no such properties and that its JSON contains no bedroom/bathroom/sq-ft string.
- **The warning is evidence, not an error.** Dropping a claim does not fail the analysis. The photo may still yield valid visible features, and the operator sees what was ignored.
- **The pattern list is deliberately narrow.** It catches numeric claims. It does not catch every qualitative material claim (for example “great for families” is left to the fair-housing rules; “safe neighborhood” is neither numeric nor a protected-class phrase). A model that volunteers such prose in an observation label is a known gap, not a supported behavior.
- **Non-numeric observations are still proposals.** A label like `Updated kitchen` can imply condition. It remains an operator-checkable proposal, not an accepted fact.

## 6. Proposals come from a fixed lexicon

The provider returns observation labels, not listings. The service maps labels onto two closed vocabularies:

- **19 amenity labels** (`backend/src/services/photoFact.service.ts:56-76`): Hardwood floors, Tile floors, Carpet, Fireplace, Balcony, Patio, Deck, Pool, Gym, Parking, Garage, Dishwasher, Washer/dryer, Air conditioning, Natural light, Walk-in closet, Updated kitchen, Stainless steel appliances, Granite countertops.
- **7 appliance labels** (`backend/src/services/photoFact.service.ts:78-86`): Refrigerator, Stove/oven, Dishwasher, Microwave, Washer, Dryer, Air conditioner.

Each canonical label has aliases (`backend/src/services/photoFact.service.ts:92-122`), because a vision model writes “wood flooring” rather than the display string “Hardwood floors”. Matching is case-insensitive substring over the concatenated label and aliases (`:231-248`). The canonical label is always its own alias.

This is the control that stops a model from smuggling an arbitrary amenity name into the listing. There is no `proposedAmenities` field in the provider response, no path from provider text to `Rental.amenities`, and no way for the apply body to introduce a fact the lexicon did not propose. The worst a provider can do is trigger a canonical label with a loose substring.

Known costs of substring matching:

- False positives are possible (“pool table” contains “pool”, so `Pool` can be proposed). The operator is expected to uncheck it.
- Distinct concepts can share a token (`Dishwasher` appears in both lexicons; `Air conditioning` and `Air conditioner` are separate labels). A single observation can therefore propose both an amenity and an appliance.
- Synonyms outside the alias table are missed. The proposal list is a floor, not a complete inventory.

## 7. Fair-housing scan

After unsupported numeric claims are dropped, every surviving observation label is scanned against the shared compliance rule table (`RULES` in `backend/src/services/complianceScan.service.ts:34-75`) through `scanFairHousingObservations` (`backend/src/services/photoFact.service.ts:208-224`). The current rules are:

| Rule | Severity | Catches |
|---|---|---|
| `FAMILIAL_STATUS_EXCLUSION` | HIGH | no children/kids/families, adults only, couples/singles only, not suitable for children |
| `SOURCE_OF_INCOME_DISCRIMINATION` | HIGH | no Section 8/vouchers/housing assistance |
| `NATIONAL_ORIGIN_RELIGION_STEERING` | HIGH | no immigrants/foreigners/Muslims/Jews/Christians/Asians/Hispanics, “X only”, English only |
| `DISABILITY_ADA_EXCLUSION` | HIGH | no wheelchairs/handicapped/disabled/service animals, able-bodied only |
| `EMPLOYMENT_REQUIREMENT` | MEDIUM | must be employed, employment required, no unemployed |

The scan has no severity filter; it runs every rule in `RULES`. All five current rules are HIGH or MEDIUM, so behavior matches the staging filter today, but a future LOW rule would also block here unless the scan is changed.

A match blocks the analysis:

1. The row becomes `BLOCKED` with `blockReason = "FAIR_HOUSING_VIOLATION"`.
2. `violations` stores `{ ruleId, severity, excerpt }` entries as evidence of what was rejected.
3. `observations` is set to database NULL. The rejected observations must not be available to a later apply call.
4. `proposedAmenities` and `proposedAppliances` stay empty, and `appliedAt` stays null.
5. The caller gets 422 with the violations array.

This is a text scan of model output, not a judgment about the photo. A 422 blocks the attempt; it does not prove the photo is discriminatory, and the same fair-housing concept could be expressed in words no rule matches. The rules read observation labels only, not the image pixels and not free-text operator input (there is no operator text field on this surface).

## 8. The apply step

Apply is the only write path to the rental record, and it is an operator assertion rather than model output. The route reads `amenities` and `appliances` from the body and nothing else; the service re-checks the analysis against the path `rentalId` (`backend/src/services/photoFact.service.ts:636-644`).

Before the transaction the service enforces:

- analysis exists on this rental, else 404 `ANALYSIS_NOT_FOUND`;
- status is `COMPLETED`, else 409 `ANALYSIS_NOT_COMPLETED`;
- `appliedAt` is null, else 409 `ALREADY_APPLIED`;
- every selected value canonicalizes against `proposedAmenities` or `proposedAppliances`, else 400 `INVALID_FACTS`;
- at least one fact is selected, else 400 `INVALID_FACTS`.

Inside `prisma.$transaction` (`backend/src/services/photoFact.service.ts:711-805`):

1. **Atomic claim.** `updateMany` with `where: { id, rentalId, status: COMPLETED, appliedAt: null }` sets `appliedAt`, `appliedById`, and the applied arrays. A zero count throws 409 `ALREADY_APPLIED`, so two operators cannot both report success or both create appliances (`:715-735`).
2. **Amenity merge.** Existing `Rental.amenities` keeps its order; new canonical facts are appended case-insensitively if absent. The merged array may not exceed 50; a breach throws 409 `AMENITY_LIMIT_REACHED` and the transaction rolls back, leaving `appliedAt` null (`:742-765`).
3. **Appliance insert only.** Existing appliance names are read; only names not already present are created, with `type: "PHOTO_EXTRACTED"` (`:767-790`). `Appliance.type` is a plain `String` in the schema (`backend/prisma/schema.prisma:48-58`), so the marker is a convention, not an enum.
4. **Post-state read.** The updated analysis and the merged rental facts are returned (`:792-802`).

After the transaction commits, `PHOTO_FACTS_APPLIED` is written with `entityType = "Rental"`, `entityId = rentalId`, and details naming the analysis, image, and applied subset (`:807-820`). The apply route stamps no AI disclosure because a human made the decision, not the model (`backend/src/routes/ai.routes.ts:1277-1280`).

There is no partial apply, no undo route, and no per-fact confidence gate. Removing an applied fact afterward is an ordinary rental edit.

## 9. Tenancy and access

`requireRentalAccess(rentalIdFromParams)` admits (`backend/src/middleware/complianceAccess.ts:80-125`):

- any `ADMIN`;
- the rental `managerId`;
- the rental `ownerId`;
- the rental `createdById`.

Everyone else gets 403. The resolver reads `req.params.rentalId` only, so a caller cannot pass access using a body rental id and then have the handler act on the path rental. The service repeats the rental scope on both the image lookup and the analysis lookup, so a valid membership on rental A cannot read or apply rental B rows.

Middleware responses use the older shape and have no `error.code`: 401 `{ message: "Not authorized" }`, 400 `{ message: "rentalId is required" }`, 404 `{ message: "Resource not found" }` or `"Rental not found"`, 403 `{ message: "You do not have access to this rental" }`.

The image bytes remain behind the JWT-guarded `/uploads` mount (`backend/src/app.ts:127-131`). The dashboard fetches them through the authenticated client and renders an object URL, so a photo URL is not anonymously fetchable by itself.

## 10. Records, projection, and audit

The durable record is `PhotoListingAnalysis` (`backend/prisma/schema.prisma:3276-3314`; migration `backend/prisma/migrations/20261206180000_add_photo_listing_analysis/migration.sql:8-63`). It stores the rental, image id and URL, provider/model, status, prompt hash, normalized room/condition/lighting, observations JSON, proposed arrays, warnings JSON, block reason/violations, error message, disclosure fields, requester, timestamps, and the applied subset with applier.

Schema defaults: `status = PENDING`, `disclosureLabel = "AI-extracted from photo"`, `disclosureRequired = true`, proposed/applied arrays default to `[]`. The service does not clear the disclosure fields on any path. Foreign keys cascade from `Rental` and `RentalImage`; `requestedById` restricts user deletion and `appliedById` sets null (`backend/prisma/migrations/20261206180000_add_photo_listing_analysis/migration.sql:52-62`).

`serializeAnalysis` is an explicit whitelist (`backend/src/services/photoFact.service.ts:350-374`). It returns: id, rentalId, imageId, imageUrl, provider, model, status, roomType, condition, lighting, observations, proposedAmenities, proposedAppliances, warnings, disclosureLabel, disclosureRequired, createdAt, completedAt, appliedAt, appliedAmenities, appliedAppliances. It deliberately omits `promptHash`, `errorMessage`, `requestedById`, `blockReason`, and `violations`. The list/analyze/apply surfaces all use this projection.

`promptHash` is `sha256(PHOTO_FACT_VERSION + String(imageId))` (`backend/src/services/photoFact.service.ts:168-172`). `PHOTO_FACT_VERSION` is `PHOTO_FACT_PROMPT_VERSION` (`:34`), currently `1.0.1` (`backend/src/services/photoFactProvider.ts:47`). It is a version plus image identity, not a hash of the prompt body: bumping the prompt text without bumping the version leaves the hash unchanged. Treat the pair as “which instruction revision read which photo”, not as cryptographic proof of the exact bytes sent.

Audit actions (`backend/src/services/photoFact.service.ts:392-411`):

| Action | Entity | When | Details |
|---|---|---|---|
| `PHOTO_FACTS_EXTRACTED` | `RentalImage` | completed extraction | analysisId, roomType, observationCount, proposed arrays |
| `PHOTO_FACTS_APPLIED` | `Rental` | committed apply | analysisId, imageId, applied arrays |

Both use `complianceType = FAIR_HOUSING`, `severity = INFO`, `actionType = AI_PHOTO_ANALYSIS`, `entitySubType = PhotoListingAnalysis`, and `correlationId = rentalId`. The write is direct and best effort: a failure is logged and swallowed so it cannot turn a completed extraction or a committed apply into a 500.

Only successful paths write audit rows. A 422 block, a 503 unconfigured attempt, and a 502 provider failure leave a `BLOCKED` or `FAILED` `PhotoListingAnalysis` row but no `AuditEntry`; the analysis row is the primary evidence for those attempts.

On a 200 analyze, the route stamps an `AIDisclosure` with `outputType = IMAGE_ANALYSIS`, `provider = GOOGLE`, `modelName = analysis.model`, `outputEntityType = RentalImage`, `outputId = imageId`, and `toolName = photo-fact-extraction` (`backend/src/routes/ai.routes.ts:1234-1241`). The router-wide disclosure middleware then creates the row and returns `aiDisclosure` plus `X-AI-*` headers (`backend/src/middleware/aiDisclosure.middleware.ts:35-77`). The write happens through `res.json`, so it is on the success path only.

A best-effort `AIUsageLog` with `toolName = photo_fact_extraction` records the rental, image, room type, observation count, and proposals after a successful analysis (`backend/src/routes/ai.routes.ts:1243-1263`). Failure is logged, not surfaced. Blocked and failed attempts are not logged there, because the call happens after the service returns successfully.

## 11. Provider and network boundary

`photoFactProvider.ts` is the seam. The service imports `getPhotoFactProvider()` and never the concrete Gemini REST shape; tests replace the provider with `setPhotoFactProviderForTests()` (`backend/src/services/photoFactProvider.ts:365-381`).

- **Default provider/model:** Gemini, model `gemini-2.5-flash`, overridable with `PHOTO_ANALYSIS_MODEL` (`:43-44`, `:283-285`).
- **Lazy key:** `GEMINI_API_KEY` is read inside `extract()`, after the `PENDING` row exists (`:287-291`). A missing key throws `PhotoFactProviderNotConfiguredError`, which the service maps to `BLOCKED` + 503, not to a provider outage.
- **Instruction:** a single fixed prompt (`:66-86`) demands JSON with exactly `roomType`, `condition`, `lighting`, and `observations`, at most 20 observations, each `{ label, category, confidence }`, and lists the material facts the model must not infer. The caller cannot supply or augment the prompt.
- **Remote images:** only `https:` and only an exact hostname match against `PHOTO_ANALYSIS_ALLOWED_HOSTS` (comma-separated, lowercased). The default is empty, so only local `/uploads` paths work (`:125-140`). An allowed host cannot redirect elsewhere: fetch uses `redirect: "error"` (`:161-165`).
- **Size and time limits:** 15 MB maximum, enforced against the declared `Content-Length` and the actual buffer or file size (`:143`, `:169-184`, `:202-205`); 20 s image fetch timeout and 60 s extraction timeout (`:53-54`).
- **Local traversal guard:** a `/uploads/` path is stripped of query/hash, rejected if any segment is `..`, resolved under the uploads root, and rejected unless the resolved path is inside that root (`:193-201`).
- **Key handling:** the API key travels in the `x-goog-api-key` header, not in a URL (`:321-324`).
- **Error hygiene:** upstream bodies are swallowed, provider exceptions become the fixed 502 message, and the raw exception text is not returned or persisted (`:336-339`; service `:529-545`).

Configuration summary: `GEMINI_API_KEY` is required for live extraction; `PHOTO_ANALYSIS_MODEL` is optional (default `gemini-2.5-flash`); `PHOTO_ANALYSIS_ALLOWED_HOSTS` is optional and empty by default. Without the key the feature is visible, returns 503, and leaves a `BLOCKED` row — it does not return placeholder facts.

## 12. Dashboard

The operator surface is the **Photo facts** tab in the compliance page: tab index 7, the eighth tab, selected by `tab === 7` (`dashboard/src/pages/Compliance/CompliancePage.tsx:146`, `:174-176`). It renders `PhotoToListingPanel` (`dashboard/src/pages/Compliance/PhotoToListingPanel.tsx`), which is scoped to the selected rental.

`dashboard/src/services/photoListingService.ts` wraps the three endpoints and returns discriminated outcomes instead of throwing for HTTP responses: `success`, `forbidden`, `notFound`, `unconfigured`, `blocked` (with violations), `unavailable`, `invalid`, `conflict`, or `error`. A 422, 503, and 409 are designed answers, not transport failures.

Panel behavior:

- **Photo picker.** It calls the staging source list (`stagingService.listSources`, `dashboard/src/pages/Compliance/PhotoToListingPanel.tsx:295-301`), so v1 reads existing `RentalImage` rows only. There is no camera capture, no upload, and no new image creation in this panel. It preselects the featured photo, else the first.
- **Explicit analyze.** Analysis runs only on the button press (`:424-427`). The panel states this in copy and clears the previous result first.
- **Review.** The success card shows room type, condition, lighting, status, every observation with category and confidence, and two checklists of proposed amenities and appliances (`:142-218`). It pre-checks **every** proposal when a fresh analysis arrives (`:326-333`); the human is expected to uncheck what is wrong. The apply button is disabled when zero facts are checked.
- **Blocked.** A 422 renders the violation list with severity, rule id, excerpt, and rationale, and states that no facts were extracted and nothing was written (`:220-237`).
- **Unconfigured.** A 503 renders a calm “not configured for this deployment” panel instead of an error toast (`:441-447`).
- **History.** A newest-first list of analysis rows shows status, image id, time, room type, and applied/not-applied state (`:239-273`). There is no row detail view and no delete.

The projection returns `disclosureLabel` and `disclosureRequired`, and the success card draws the label as a warning chip when disclosure is required. The history list does not repeat it; a row there is identified by status and image id.

## 13. Tests

`backend/src/__tests__/photo-listing.test.ts` contains **18** tests in two describes: 16 endpoint/service tests and 2 unit tests for the remote-image allowlist. The endpoint tests cover:

- anonymous analyze is 401 and the provider is not called;
- a manager outside the rental is 403 and the provider is not called;
- an outsider is 403 on both the history and apply routes;
- a foreign or missing photo is 404 `IMAGE_NOT_FOUND`;
- a non-numeric and zero image id are 400 `INVALID_INPUT`;
- an unconfigured provider is 503 and persists `BLOCKED` / `PROVIDER_NOT_CONFIGURED`;
- a visible-feature extraction is 200 with normalized values, proposals, disclosure fields, an audit row, and no bedroom/bathroom/sq-ft/prompt/requester leakage;
- a numeric bedroom claim is dropped and recorded as `UNSUPPORTED_FACT`;
- a fair-housing observation is 422, blocks the row, nulls observations, and empties proposals;
- a provider exception is 502, records `FAILED` / `PROVIDER_ERROR`, and does not leak the upstream string;
- apply of an unknown fact is 400 `INVALID_FACTS`;
- apply writes only selected facts, ignores body `rent`, creates only missing appliances with `type = PHOTO_EXTRACTED`, and audits `PHOTO_FACTS_APPLIED`;
- a second apply is 409 `ALREADY_APPLIED`;
- the 50-amenity cap is 409 `AMENITY_LIMIT_REACHED` and leaves `appliedAt` null;
- list is newest first and omits prompt/requester/error fields;
- an ADMIN can analyze.

The allowlist tests assert that the default is empty (an arbitrary remote URL is rejected) and that only an exact `https` hostname match is accepted, while `http`, a suffix-confusion host, and `127.0.0.1` are rejected.

A separate dashboard client test file, `dashboard/src/services/photoListingService.test.ts`, contains 34 cases covering envelope parsing, outcome mapping, URL encoding, malformed rows, and the apply body (`it(` count; not executed as part of this documentation task).

On the final tree the full backend suite passed: 86 suites, 952 passed, 3 skipped. The dashboard client suite passed 34/34, and both backend and dashboard `tsc --noEmit` exited 0.

## 14. Limits

- **One photo, one stored image.** v1 reads existing `RentalImage` rows only. There is no camera capture, no upload, no batch, and no gallery generation.
- **No undo.** Apply has no revert endpoint. Removing a fact afterward is a manual rental edit; the analysis row keeps `appliedAt` and the applied arrays as history.
- **No per-fact confidence threshold.** Confidence is normalized and displayed, but it does not gate a proposal or an apply. A 0.2-confidence label and a 0.95-confidence label are equally selectable.
- **No human correction of a label.** The operator can accept or reject canonical proposals; they cannot edit an observation label or add a fact the lexicon did not derive. A missing synonym is a code change, not an operator action.
- **The model can miss features.** False negatives are expected. An empty proposal list means “nothing matched the lexicon”, not “the photo has no amenities”.
- **A 422 is not proof of discrimination.** It means a rule matched model text. The scan reads labels, not pixels, intent, or context.
- **The provider may be unavailable.** Without `GEMINI_API_KEY` the endpoint is 503 by design. Remote photos additionally require `PHOTO_ANALYSIS_ALLOWED_HOSTS`; the default accepts local `/uploads` only. This is an SSRF boundary, not a claim that arbitrary CDN images are supported.
- **History is capped and unpaged.** The service accepts 1-50 with default 20; the route supplies no limit, so the API currently returns at most 20. There is no cursor, filter, or status query.
- **No retention or purge policy.** Analysis rows and their violation excerpts persist until the rental or image cascades or an operator deletes them out of band. There is no export, PDF, or retention job.
- **No listing copy.** The service generates no description, headline, or alt text, and it does not publish to a listing, MLS, or syndication feed.
- **The disclosure is informational, not enforced.** The success card draws the stored label, but nothing prevents an operator from applying facts without reading it, and the history list does not repeat it.
- **Audit is success-only and best effort.** Blocked, unconfigured, and failed attempts have a row but no `AuditEntry`; a successful path can lose its audit row if the write fails.
- **No per-rental rate limit or quota** was found in the service or these routes. Platform-wide middleware may still apply; do not assume a photo-analysis-specific cap.

## 15. What we do not claim

- This is not legal advice and not a fair-housing certification.
- It does not verify the photo, the model output, or the applied facts against the real unit.
- It does not establish bedrooms, bathrooms, square footage, rent, deposit, price, schools, safety, neighborhood quality, family suitability, or any protected-class fact. Those remain `Rental`-owned.
- It does not catch every material claim, only the numeric patterns in §5 and the rule phrases in §7.
- It does not prove that a 422 photo is discriminatory, or that a 200 photo is compliant.
- It does not guarantee the provider is available, the model is accurate, or the proposals are complete.
- It does not generate listing copy, alt text, exports, or syndication payloads.
- It does not prevent an operator from applying a fact the photo does not actually show. The human assertion is the control; the record makes it attributable.

## 16. For counsel and product

1. Is a stored `disclosureLabel` sufficient disclosure for an amenity that originated from a model reading a photo, or must the listing itself say the fact was AI-extracted?
2. If an operator applies a wrong proposal, what is the correction and retention obligation for the rental record and the analysis row?
3. Should the analysis row be retained after the photo is deleted, given the image id cascades and the URL may already be stale?
4. Does a model observation label that implies condition (“updated kitchen”, “new floors”) create a representation the platform must verify?
5. What is the right retention period for observations, warnings, violations, and the applied subset?
6. Should the panel require an explicit acknowledgment before apply, rather than pre-checking every proposal?
