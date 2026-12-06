# 0011 — Photo-to-listing fact extraction

- **Status:** Accepted
- **Date:** 2026-12-06
- **Area:** backend (`/api/ai`), dashboard compliance page
- **Supersedes:** nothing
- **Related:** [0001 — Compliance guardrails](0001-compliance-guardrails.md), [0002 — Grounded listing generation](0002-grounded-listing-generation.md), [0005 — Virtual staging](0005-virtual-staging.md), [0010 — Screening decisions](0010-screening-decisions.md), [operator guide](../PHOTO_TO_LISTING.md)

## Context

Rental listings need structured facts — amenities and appliances — and operators already hold photographs that show many of them. Retyping those facts is slow and lossy. A vision model can report visible features from one photo, but the same capability can turn a guess into a listing representation: a photograph cannot establish bedrooms, bathrooms, square footage, rent, deposit, price, schools, safety, neighborhood quality, family suitability, or any protected-class fact. Those are material facts owned by the `Rental` record, and fair-housing law attaches to model-generated descriptions of a home.

The platform already has the substrate this decision needs:

- the versioned fair-housing rule table in `backend/src/services/complianceScan.service.ts:34-75`;
- path-only tenancy middleware, `requireRentalAccess(rentalIdFromParams)`, in `backend/src/middleware/complianceAccess.ts:80-125`, `:147-148`;
- an audit ledger (`AuditEntry`) used by the compliance surfaces;
- an AI-disclosure and usage ledger (`AIDisclosure`, `AIInteractionLog`, `AIUsageLog`) wired through `backend/src/middleware/aiDisclosure.middleware.ts`;
- a JWT-guarded `/uploads` mount and an existing `RentalImage` table;
- a Gemini REST pattern behind a provider seam, already used for staging.

The new schema is `PhotoListingAnalysis` with `PhotoFactStatus` (`PENDING`, `COMPLETED`, `BLOCKED`, `FAILED`) and `PhotoRoomType` (`LIVING_ROOM`, `BEDROOM`, `KITCHEN`, `DINING_ROOM`, `BATHROOM`, `HOME_OFFICE`, `OUTDOOR`, `OTHER`). The row stores the image, provider/model, prompt hash, normalized observations, proposed arrays, warnings, block reason/violations, error message, disclosure fields, requester, timestamps, and the applied subset with applier (`backend/prisma/schema.prisma:3254-3314`; migration `backend/prisma/migrations/20261206180000_add_photo_listing_analysis/migration.sql:1-63`).

Constraints: documentation-only change set; no new dependency; additive routes on the existing `/api/ai` router; one new table and two enums; the dashboard tab is built in parallel against the same contract.

## Decision

Add three endpoints on `/api/ai`, all JWT- and rental-scoped, and a **Photo facts** dashboard tab:

1. **One stored photo per analysis.** `POST /api/ai/listings/:rentalId/photos/:imageId/analyze` accepts no body and takes the photo id from the path. The service loads `RentalImage` with both `id` and `rentalId` (`backend/src/services/photoFact.service.ts:486-489`); a foreign or missing photo is 404 `IMAGE_NOT_FOUND`. v1 reads existing rental photos only: no camera capture, no upload, no batch.
2. **Path-only tenancy.** All three routes mount `authenticateToken` and `requireRentalAccess(rentalIdFromParams)` (`backend/src/routes/ai.routes.ts:1195-1293`). The resolver reads `req.params.rentalId` and nothing else, and the service repeats the rental scope on the image and analysis lookups.
3. **The prompt is fixed and versioned.** `PHOTO_FACT_PROMPT` (`backend/src/services/photoFactProvider.ts:66-86`) asks for JSON with exactly `roomType`, `condition`, `lighting`, and at most 20 `observations`, and forbids bedrooms, bathrooms, size, price, schools, safety, neighborhood quality, family suitability, protected classes, people, and neighborhood names. The caller cannot supply a prompt. `PHOTO_FACT_PROMPT_VERSION` (`:47`) is hashed with the image id into `promptHash` (`backend/src/services/photoFact.service.ts:168-172`).
4. **Material numeric claims are dropped.** `UNSUPPORTED_FACT_PATTERNS` (`backend/src/services/photoFact.service.ts:192-198`) removes labels asserting bed/bath counts, square footage, dollar amounts, rent, deposit, price, or cost. The label is discarded and an `UNSUPPORTED_FACT` warning is stored, not rewritten. Bedrooms, bathrooms, size, rent, and deposit remain `Rental` columns and never appear in the analysis projection.
5. **Proposals are derived from a fixed lexicon.** The service matches observation labels by case-insensitive substring against 19 amenity labels and 7 appliance labels (`backend/src/services/photoFact.service.ts:56-122`, `:231-248`). The provider supplies no amenity or appliance array; a model cannot write an arbitrary string into `Rental.amenities`.
6. **Fair housing blocks completion.** Surviving labels are scanned against the shared `RULES` (`backend/src/services/photoFact.service.ts:208-224`, called at `:550-569`). A match sets `BLOCKED`, stores `{ ruleId, severity, excerpt }`, nulls `observations`, leaves proposals empty, and returns 422. The rejected observations are not available to a later apply.
7. **Persist before the provider, fail closed.** A `PENDING` row is created before `provider.extract()` (`backend/src/services/photoFact.service.ts:496-507`). No `GEMINI_API_KEY` produces a `BLOCKED` row with `PROVIDER_NOT_CONFIGURED` and 503; any provider failure produces a `FAILED` row with `PROVIDER_ERROR` and a fixed 502 message (`:509-546`). No placeholder or sample facts are returned.
8. **A human applies a subset explicitly.** `POST /api/ai/listings/:rentalId/photos/analyses/:analysisId/apply` accepts only `amenities` and `appliances` (`backend/src/routes/ai.routes.ts:1272-1293`). Each value must canonicalize to a proposal on that row; empty or unknown selections are 400 `INVALID_FACTS`; a non-completed row is 409 `ANALYSIS_NOT_COMPLETED`; a second apply is 409 `ALREADY_APPLIED`. An atomic claim on `appliedAt` prevents a double write, the merged amenity list is capped at 50, and only missing appliances are created with `type = PHOTO_EXTRACTED` (`backend/src/services/photoFact.service.ts:711-805`).
9. **The record is the provenance.** `PhotoListingAnalysis` stores what was observed, proposed, blocked, and applied, and `serializeAnalysis` returns a whitelist that omits `promptHash`, `errorMessage`, `requestedById`, `blockReason`, and `violations` (`backend/src/services/photoFact.service.ts:350-374`). Successful extraction and apply write `PHOTO_FACTS_EXTRACTED` / `PHOTO_FACTS_APPLIED` (`:392-411`). Analyze also stamps an `AIDisclosure` (`IMAGE_ANALYSIS` / `GOOGLE` / `photo-fact-extraction`) and a best-effort `AIUsageLog` (`photo_fact_extraction`); apply stamps no AI disclosure because it is a human action.
10. **Provider isolation and SSRF boundary.** Remote photos must be `https` and an exact hostname match against `PHOTO_ANALYSIS_ALLOWED_HOSTS`; the default is empty, so local `/uploads` only. Redirects are disabled, the image is capped at 15 MB, fetches time out at 20 s, extraction at 60 s, local paths are traversal-checked, the API key travels in a header, and upstream errors are not returned (`backend/src/services/photoFactProvider.ts:125-219`, `:287-357`).
11. **No copy and no automatic write.** The pipeline generates no listing text, headline, or alt text, and nothing reaches `Rental.amenities` or `Appliance` without the apply call. A completed analysis is a proposal, not a publication.

## Consequences

### Positive

- A caller cannot read another rental’s photo, apply another rental’s analysis, or redirect tenancy with a body id. The check and the work use the same path identifier.
- Material facts stay in the record that owns them. A photograph cannot become the source of a bedroom count or a rent figure, and the analysis projection cannot leak those fields.
- A model cannot invent an amenity name. Every proposal is a canonical string from a reviewed lexicon, and every applied string must already exist on the analysis row.
- Fair-housing text from the model is refused before completion, and the rejected observations are stored as violations rather than as facts available to apply.
- Every attempt is attributable. Blocked and failed attempts leave a `PhotoListingAnalysis` row, and successful extraction/apply leave an `AuditEntry` naming the rental, image, analysis, actor, and applied subset.
- Fail-closed behavior is visible and testable. An unconfigured deployment returns 503 instead of plausible placeholder facts.
- The human decision is recorded separately from the model output: who applied which subset of which analysis, and when.

### Negative

- **The model is not verified.** There is no image-content classifier, no before/after comparison, and no second model. A completed row can contain a false positive or miss a real feature; only a human checking the photo catches that.
- **The numeric filter is narrow.** It drops numeric claims matching five regexes, not every qualitative material claim. “Safe neighborhood” or “great for families” phrased outside the rule table is a known gap.
- **The lexicon is a ceiling.** An amenity outside the 19 labels can never be proposed through this path, and substring aliases can produce false positives (for example “pool table” triggering `Pool`).
- **The fair-housing scan reads words, not meaning.** It misses euphemisms, other languages, and implications, and a 422 does not prove the photo is discriminatory.
- **Confidence is advisory.** It is displayed but neither thresholded nor enforced, so a low-confidence proposal is as applicable as a high-confidence one.
- **No label correction.** The operator can accept or reject canonical proposals but cannot edit an observation or add a fact the lexicon missed.
- **No undo.** Apply has no revert route; correcting a bad fact is a manual rental edit, and the analysis row stays applied.
- **History is capped and unpaged.** The service accepts 1-50 (default 20) and the route supplies no limit, so the HTTP list currently returns at most 20. There is no filter, detail view, or delete.
- **Audit is success-only and best effort.** A 422/502/503 attempt has a row but no `AuditEntry`, and a failed audit write does not fail the extraction or apply.
- **Disclosure is a label, not a gate.** The panel draws `disclosureLabel` on the success card, but applying facts does not require acknowledging it and the history list does not repeat it.
- **No retention or purge policy.** Analysis rows, warnings, and violation excerpts persist with the rental/image cascade; there is no retention job, export, or PDF.
- **The provider may be absent.** The checkout is 503 unless `GEMINI_API_KEY` is set, and remote photos are unsupported unless an operator configures `PHOTO_ANALYSIS_ALLOWED_HOSTS`.

## Alternatives rejected

1. **Accept provider-supplied amenity and appliance arrays.** Rejected: it would let a model write arbitrary strings toward the listing and make the lexicon meaningless. The provider returns observations; the server owns the vocabulary and the mapping.
2. **Let the model infer bedrooms, bathrooms, size, or rent from the photo.** Rejected: a photograph cannot establish those facts, and a confident-looking guess would become a material representation. Those fields stay on `Rental`, and numeric claims are dropped with a warning.
3. **Auto-apply high-confidence proposals.** Rejected: confidence is model self-report, not accuracy, and apply is the human assertion that makes the record meaningful. Automatic writes would remove the only review step and make a bad extraction a listing change.
4. **Accept a client-supplied prompt or free-text photo description.** Rejected: the prompt is the extraction policy. A caller could ask for material facts or protected-class language, and the stored hash would no longer describe a platform-controlled instruction. The instruction is fixed and versioned.
5. **Store and expose the full prompt text on every row.** Rejected for this change set: the prompt is one constant, the hash plus version identifies it, and exposing it widens the response without helping the operator. The trade-off is that the hash identifies a revision, not the exact bytes; the version must be bumped when the prompt changes.
6. **Return placeholder facts when no provider is configured.** Rejected: placeholder facts look real, can be applied, and are worse than an outage. A 503 plus an auditable `BLOCKED` row is honest and testable.
7. **Block fair-housing matches without persisting a row.** Rejected: a refusal with no record cannot be reviewed or counted. The `BLOCKED` row, violation excerpts, and 422 preserve what was rejected while keeping observations unavailable to apply.
8. **Fetch any image URL the caller supplies.** Rejected: it is an SSRF primitive against link-local metadata and internal services. The default is local `/uploads`; remote images require an explicit `https` host allowlist and redirects are disabled.
9. **Scan the image for fair-housing signals instead of the labels.** Rejected for v1: no classifier, no ground truth for decor implications, and a model verdict is not replayable against a fixed rule set. The text scan is narrow but deterministic; the rendering gap is documented.

## Notes

The operator guide, contract, error table, lexicons, limits, and open questions are in [`docs/PHOTO_TO_LISTING.md`](../PHOTO_TO_LISTING.md).

The targeted backend suite is `backend/src/__tests__/photo-listing.test.ts` with 18 tests (16 endpoint/service, 2 allowlist); the dashboard client file `dashboard/src/services/photoListingService.test.ts` has 34 cases. On the final tree the full backend suite passed (86 suites, 952 passed, 3 skipped), the dashboard client suite passed 34/34, and both typechecks exited 0.

Contract note: the brief describes the list endpoint as capped at 50 with a default of 20. The service does clamp to 1-50 with default 20 (`backend/src/services/photoFact.service.ts:619-621`), but the route calls `listAnalyses(rentalId)` without a limit (`backend/src/routes/ai.routes.ts:1201`), so the HTTP response today is capped at 20. This is a code-only difference; the guide documents the effective behavior.
