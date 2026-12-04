# 0005 — Virtual staging

- **Status:** Accepted
- **Date:** 2026-12-04
- **Area:** backend (`/api/ai`), dashboard compliance page
- **Supersedes:** nothing
- **Related:** [0001 — Compliance guardrails](0001-compliance-guardrails.md), [0002 — Grounded listing generation](0002-grounded-listing-generation.md), [operator guide](../VIRTUAL_STAGING.md), [disclosure research](../research/virtual-staging-disclosure.md)

## Context

Unfurnished rooms photograph badly: they read smaller, give no scale, and lose the click against a furnished listing. Virtual staging — rendering furniture into a real photo — is the standard fix. It is also a representation of the unit. The image can imply a size, layout, feature, condition, or tenant type that the unit does not have. MLS rules, state licensing statutes, the FTC's deception standard, and fair-housing law can all attach to that representation.

The platform already has the substrate this decision needs:

- a versioned fair-housing lexicon in `backend/src/services/complianceScan.service.ts`, shared with the listing generator;
- rental tenancy middleware in `backend/src/middleware/complianceAccess.ts`, including the path-only `rentalIdFromParams` resolver;
- an audit service used by the compliance surfaces;
- a JWT-guarded `/uploads` static mount (`backend/src/app.ts:130`);
- a Gemini integration pattern behind a provider abstraction.

The new schema is `VirtualStagedImage` with `VirtualStagingStatus` (`PENDING`, `COMPLETED`, `BLOCKED`, `FAILED`), room and style enums, source/output URLs, prompt text and hash, provider/model, block reason, violations JSON, `disclosureLabel` defaulting to `Virtually staged`, and `disclosureRequired` defaulting to `true`. The table is the record of the representation, not a cache of generated files.

Constraints: no new dependency, no schema edit outside the staging migration, additive routes on the existing `/api/ai` router, and a dashboard tab built in parallel against the same contract.

## Decision

Add `POST /api/ai/listings/:rentalId/staging` and a source-photo picker at `GET /api/ai/listings/:rentalId/staging/sources`. Both require a JWT and rental access. The pipeline is:

1. **Tenancy before generation.** The route mounts `authenticateToken` and `requireRentalAccess(rentalIdFromParams)` (`backend/src/routes/ai.routes.ts:1133-1145`). ADMIN, the rental's manager, owner, or creator is admitted; everyone else is 403. The resolver reads the path only.
2. **The caller chooses categories, not prose.** `roomType` and `style` are closed enums. `notes` is optional, capped at 400 characters, and treated as design direction, not a room description. There is no prompt field. These checks run before the source lookup, so a malformed request is a 400 even when the photo is also wrong.
3. **The source photo must belong to the rental.** After those checks, a supplied `sourceImageId` is checked with both `id` and `rentalId`; a mismatch is 404 `SOURCE_IMAGE_NOT_FOUND`, never a cross-rental read. An omitted id falls back to the featured/oldest photo, or 409 `NO_SOURCE_IMAGE`.
4. **The prompt is hardcoded and small.** The service composes it from the enum labels plus a fixed instruction to add furniture, rugs, art, and decor only, leave walls/windows/doors/flooring/ceilings/fixtures/appliances/view alone, and preserve dimensions, camera angle, and lighting (`backend/src/services/virtualStaging.service.ts:34-35`). The model never sees the listing record, address, rent, or tenant.
5. **Notes are scanned before the provider is called.** The shared fair-housing rules plus a staging-only familial-status rule run first; then 14 structural/feature rules (`virtualStaging.service.ts:78`). A hit creates a `BLOCKED` row with the violation excerpts and returns 422; no provider call is made and no money is spent. Fair-housing takes precedence when both match.
6. **Fail closed on the provider.** The provider is an abstraction (`stagingProvider.ts`); the default is Gemini with `GEMINI_API_KEY` read lazily inside `generate()`. No key is 503 `STAGING_PROVIDER_NOT_CONFIGURED`; any provider failure is 502 `STAGING_PROVIDER_FAILED` with a fixed message. Raw provider text is not returned, persisted, or logged.
7. **Output is private and named by the server.** PNG or JPEG by magic number, written to `uploads/staging/<row-id>.<ext>`, served only through the JWT-guarded `/uploads` mount. The request cannot choose the path.
8. **The row is the disclosure.** Every row defaulting to `disclosureLabel = "Virtually staged"` and `disclosureRequired = true`; the service never clears them. The dashboard always draws the badge over the result and tells the operator to keep it with the image.
9. **Every outcome is audited.** `VIRTUAL_STAGING_COMPLETED` (`INFO`), `VIRTUAL_STAGING_BLOCKED` (`WARNING`), `VIRTUAL_STAGING_FAILED` (`WARNING`), with `entitySubType = "VirtualStaging"` and `correlationId = rentalId`. Audit failure is logged and swallowed so it cannot turn a stored image into a 500.
10. **No publish.** The endpoint returns a URL. It does not write to the listing, an MLS, or a syndication feed. Publication and the MLS-specific disclosure steps remain operator actions.

## Consequences

### Positive

- A caller cannot stage another rental's photo, choose an arbitrary prompt, invent a room type, or inject a feature claim through the prompt. Those are properties of the request shape, not of the model's obedience.
- A missing key fails visibly (503) instead of returning a stock or sample image that an operator could mistake for this unit. That is the difference between an outage and a misrepresentation.
- The structural-claims table refuses the highest-risk language before the provider call. Even when the model would have ignored the instruction, the operator cannot ask for a fireplace, a view, hardwood, granite, a pool, or a garage.
- Every output is attributable: source id, room, style, notes, base/actual prompt, hash, provider, model, output dimensions, label, and audit action. A disputed image can be traced to a request and a record.
- The disclosure is data, not a convention. A consumer of the API gets `disclosureLabel` and `disclosureRequired` even if the dashboard is not involved.
- The provider is replaceable behind a three-field interface, and the route/service shape does not change if the model or vendor changes.
- Storage is private by default. A staged image is not anonymously fetchable by URL.

### Negative

- **The guardrails do not verify the image.** There is no classifier, no object detector, no before/after comparison, and no human review. The prompt can be disobeyed; the notes scan reads words, not pixels. A model can still render a changed fixture, a brighter view, or an impossible layout, and the record will say `COMPLETED`.
- **The notes scan is a lexicon.** It misses euphemisms, other languages, implied features, and fair-housing signals in decor. It also blocks true statements ("the room has a fireplace") because notes are instructions. The miss rate is not measured.
- **The label is not in the file.** The badge is a React overlay; the PNG/JPEG bytes have no watermark, no C2PA, no EXIF disclosure. Download, screenshot, crop, or syndication can strip it. The system can require the label but cannot enforce it downstream.
- **History is API-only.** `GET /api/ai/listings/:rentalId/staging` lists up to 100 renders newest first, so the rows are no longer write-only. There is still no gallery UI, no pagination, no delete, and no "published" flag, so an operator cannot retire an old render from the dashboard.
- **No publish gate.** The operator can download the image and publish it without the badge. The platform has no integration with the listing page that could enforce the label.
- **Best-effort audit.** If both audit writers fail, the image still completes. The `VirtualStagedImage` row is the durable record; the audit entry is not transactionally guaranteed.
- **Local disk.** `uploads/staging` is a filesystem path. Multi-instance deployments need a shared volume; there is no S3/object-storage abstraction.
- **One image at a time, one provider.** No batch, variants, seed, mask, or fallback provider. A 120-second provider call blocks the request.
- **No per-rental quota or rate limit** was found in the staging service or routes. Cost control is platform-wide at best.
- **No retention policy.** The service never deletes rows or files. Retention and deletion are unresolved.
- **Disclosure may be insufficient in some markets.** MLS rules can require public remarks, an adjacent original image, a file stamp, or a caption; the product supplies a UI badge and a stored label only.

## Alternatives rejected

1. **Ship without a real provider and return a placeholder/demo image.** Rejected: a fake staged image is worse than no image. It looks like this unit, gets downloaded, and can be published; the operator may not know it is not a rendering of their photo. A 503 with a fixed message is honest, testable, and cannot be mistaken for output. The same reasoning rejects a stock "sample staging" fallback.
2. **Accept a client-supplied prompt.** Rejected: the prompt is the representation. A caller could ask for a fireplace, a better view, new floors, or a particular tenant type, and the platform would be the delivery mechanism. The enum labels plus a fixed instruction keep the request vocabulary small and auditable. A prompt field would also make the stored `promptHash` meaningless as a record of what the platform asked for.
3. **Accept a free-text room description.** Rejected: "cozy studio with a view" is exactly the kind of text that smuggles in structural and fair-housing claims, and a scanner cannot reliably distinguish description from instruction. Room type is an enum; notes are capped design direction; both are scanned. A free-text description would move the hard problem into the model prompt and out of the rule table.
4. **Publish the result to the listing automatically.** Rejected: staging is a marketing rendering, not a photograph of the furnished unit. Auto-publishing would put an unlabeled or mislabeled image on a live listing without a human decision, create a disclosure obligation the pipeline cannot fulfill (remarks, original, stamp), and make rollback harder. The operator downloads and decides; the platform records.
5. **Watermark the pixels in v1.** Rejected for this change set: a burned-in label is harder to remove but also permanently mars a marketing asset, requires image compositing, and does not solve the MLS/remarks/original-image requirements. The label is stored data and a UI overlay; a file-level stamp is a follow-up if counsel or MLS rules require it. Do not describe the current badge as a watermark.
6. **Run an image classifier or a second model as a verifier.** Rejected for v1: no new dependency, no ground truth for "the fireplace was added", and a model verdict is not replayable against a fixed rule set. A human review step is the only credible output check today; it is not in this change set. Revisit if staged-output incidents show the prompt is insufficient.
7. **Sanitize notes instead of blocking.** Rejected: silently deleting "fireplace" from a design brief produces an image the operator did not ask for and hides the refusal. A 422 with the matched excerpts tells the operator what to change and leaves a `BLOCKED` row that shows the platform refused.

## Notes

The operator guide, contract, error table, structural rules, limits, and counsel questions are in [`docs/VIRTUAL_STAGING.md`](../VIRTUAL_STAGING.md).

The sourced disclosure research — NAR, TREC, California AB 723, CRMLS, SmartMLS, Realcomp, Bright MLS, CREB, Wisconsin Act 69, HUD, FTC, Zillow, Airbnb, and what remains unverified — is in [`docs/research/virtual-staging-disclosure.md`](../research/virtual-staging-disclosure.md).

Contract note: `GET /api/ai/listings/:rentalId/staging` landed after the first draft of this ADR, so the remaining gap is presentational — the dashboard is a source picker plus current result, not a history view — plus the missing delete/published flag. There is no separate retention policy.
