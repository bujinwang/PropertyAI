# Virtual staging

Phase 1 roadmap item T1.6 adds virtual staging to PropertyFlow AI: an operator picks a real photo of a rental, a room type, and a style, and a Gemini image model adds furniture and decor to that photo. The result is stored with a disclosure record and shown in a sixth **Virtual staging** tab in the compliance page.

This is the operator and engineer guide. It describes what the code does today, what the guardrails can and cannot prove, and where the legal obligation sits. The sourced legal research is in [`docs/research/virtual-staging-disclosure.md`](research/virtual-staging-disclosure.md). Nothing here is legal advice.

Status of this change set: the backend service, provider abstraction, controller, routes, dashboard tab, tests, and this guide ship together. The API lists past renders (§3); the dashboard still has no gallery for them (§10).

## 1. The problem

An unfurnished room photographs badly. Empty rooms read smaller than they are, give no sense of scale or use, and lose the click against a furnished competing listing. Virtual staging is the common fix: keep the real room shell and render furniture into it.

The same act creates a representation. A buyer or tenant looking at the image is being shown a room that does not exist in that condition. The risk is not only "the sofa is fake". A rendering can imply:

- a room is larger or better proportioned than it is;
- a feature exists that does not (a fireplace, a balcony, a view, new flooring);
- the unit is suited to a particular kind of tenant (a nursery, a luxury lifestyle, a religious household);
- the unit is in better repair than it is.

MLS rules, state licensing statutes, the FTC's deception standard, and fair-housing law all attach to that representation. The product cannot make the image true. It can constrain what is asked for, refuse some requests before they are sent, keep a record of what was requested and produced, and make the disclosure part of the record rather than a note in someone's memory.

## 2. What the pipeline does, end to end

```
JWT + rental tenancy (route)
  -> validate roomType, style, notes
  -> resolve source photo that belongs to this rental
  -> scan notes: fair housing, then structural claims
       hit -> BLOCKED row + audit + 422 (no provider call)
  -> build hardcoded prompt (+ optional designer notes)
  -> PENDING row
  -> provider.generate (Gemini image model, lazy API key)
       no key      -> BLOCKED row (PROVIDER_NOT_CONFIGURED) + 503
       any failure -> FAILED row + 502, sanitized
  -> write PNG/JPEG to uploads/staging
  -> COMPLETED row with disclosureLabel/disclosureRequired
  -> audit VIRTUAL_STAGING_COMPLETED
  -> 201 { success: true, data: { staging } }
```

1. **Tenancy.** Both routes mount `authenticateToken` and `requireRentalAccess(rentalIdFromParams)` (`backend/src/routes/ai.routes.ts:1133-1145`). The resolver reads the path parameter only, so a body or query value cannot redirect the check to another rental.
2. **Validation.** Room and style are closed enums. Notes must be a string of at most 400 characters after trimming; empty notes become `null`.
3. **Source photo.** `sourceImageId` is optional. If supplied, it must be an integer greater than zero and must match a `RentalImage` row with both that id and this `rentalId`; otherwise 404 `SOURCE_IMAGE_NOT_FOUND`. If omitted, the service takes the rental's featured photo, then the oldest, and returns 409 `NO_SOURCE_IMAGE` if the rental has none.
4. **Notes scan.** The shared fair-housing lexicon from `complianceScan.service.ts` plus one staging-only familial-status rule is applied first, then the 14 structural-claim rules in §7. A hit creates a `BLOCKED` row before any provider call, records the violation excerpts, and returns 422. Fair-housing hits take precedence over structural hits when both match.
5. **Prompt.** The body cannot supply a prompt. The service composes one from the enum labels and a fixed instruction block (`backend/src/services/virtualStaging.service.ts:34-35`):

   > Add furniture, rugs, art and decor only. Do not change walls, windows, doors, flooring, ceilings, fixtures, appliances or the view. Preserve the room's original dimensions, camera angle and lighting. Photorealistic interior photograph.

   Designer notes, when present, are appended as `Designer notes: ...`. A blocked request stores and hashes the base prompt only; the rejected notes are kept in `requestNotes`, not folded into `promptText`.
6. **Provider.** `stagingProvider.ts` is the abstraction: `{ name, model, generate({ prompt, sourceImageUrl, mimeType }) }`. The default is Gemini (`gemini-2.5-flash-image`, override with `STAGING_IMAGE_MODEL`). The API key is read inside `generate()`, so validation and the `PENDING` row happen before the no-key failure.
7. **Storage.** The output is written as PNG or JPEG; the magic-number type wins when the bytes are recognizable, otherwise the provider's declared MIME type is used. The file name is the row id plus the derived extension (not user input), the directory is `uploads/staging`, and the stored URL is `/uploads/staging/<id>.<ext>`.
8. **Record.** Every row, including blocked and failed ones, is a `VirtualStagedImage`. The disclosure label defaults to `Virtually staged` and `disclosureRequired` defaults to `true`; this service never overrides either to false. The schema comment is the design rule: a record is the disclosure, and an image without a row is not a PropertyFlow staging output.
9. **Audit.** Completion, guardrail blocks, provider-not-configured, provider failure, and storage failure each write an `AuditEntry` (§9).

The model never sees the listing record, the rent, the address, or the tenant. It sees the photo, the enum labels, the fixed instruction, and up to 400 characters of operator notes.

## 3. Request contract

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/ai/listings/:rentalId/staging/sources` | Up to 50 of the rental's photos, featured first then oldest, for the picker |
| `GET` | `/api/ai/listings/:rentalId/staging` | Past renders for the rental, newest first, each with its disclosure label |
| `POST` | `/api/ai/listings/:rentalId/staging` | Validate, scan, generate, store, and return one staged image |

All three require a JWT and rental access. `GET /api/ai/listings/:rentalId/staging` returns `{ success, data: { items } }`, newest first, with `limit` clamped to 1–100 (default 50). Each item is the same projection the POST returns, so it keeps `disclosureLabel` and `disclosureRequired` — that is what lets an operator audit which renders in circulation must be labelled. The dashboard still shows only the source picker and the current result, so history is an API capability, not a UI screen.

### Request body

```json
{
  "sourceImageId": 42,
  "roomType": "LIVING_ROOM",
  "style": "SCANDINAVIAN",
  "notes": "Warm neutral palette, no rugs."
}
```

- `sourceImageId` — optional positive integer. Omit to use the rental's featured/first photo.
- `roomType` — required: `LIVING_ROOM`, `BEDROOM`, `KITCHEN`, `DINING_ROOM`, `BATHROOM`, `HOME_OFFICE`, `OUTDOOR`.
- `style` — required: `MODERN`, `SCANDINAVIAN`, `TRADITIONAL`, `INDUSTRIAL`, `MINIMAL`.
- `notes` — optional string, maximum 400 characters. Scanned; not a free-text room description.

### 201 response

```json
{
  "success": true,
  "data": {
    "staging": {
      "id": "clx...",
      "status": "COMPLETED",
      "roomType": "LIVING_ROOM",
      "style": "SCANDINAVIAN",
      "disclosureLabel": "Virtually staged",
      "disclosureRequired": true,
      "outputUrl": "/uploads/staging/clx....png",
      "outputMimeType": "image/png",
      "provider": "gemini",
      "model": "gemini-2.5-flash-image",
      "createdAt": "2026-12-04T23:00:00.000Z",
      "completedAt": "2026-12-04T23:00:14.000Z"
    }
  }
}
```

The `outputUrl` is not public. `/uploads` is mounted behind `requireAuth` (`backend/src/app.ts:130`), so the dashboard fetches the bytes with the user's token and renders them from an object URL.

### Sources response

```json
{ "success": true, "data": { "items": [ { "id": 42, "url": "/uploads/...", "isFeatured": true, "createdAt": "..." } ] } }
```

## 4. Every error code

Service errors use `{ success: false, error: { code, message, violations? } }`. Route and tenancy middleware predate this contract and return `{ success: false, message }` with no code; that difference is visible to clients.

| HTTP | Code | When | Message |
|---|---|---|---|
| 400 | `INVALID_ROOM` | `roomType` missing or not in the enum | `roomType must be one of: LIVING_ROOM, BEDROOM, KITCHEN, DINING_ROOM, BATHROOM, HOME_OFFICE, OUTDOOR.` |
| 400 | `INVALID_STYLE` | `style` missing or not in the enum | analogous list |
| 400 | `INVALID_NOTES` | `notes` present but not a string | `notes must be a string.` |
| 400 | `NOTES_TOO_LONG` | notes longer than 400 characters | `notes must be 400 characters or fewer.` |
| 401 | `UNAUTHORIZED` | service called without a user id | `Not authorized.` |
| 401 | *(none)* | missing/invalid JWT, controller safety check | `Not authorized, token failed` / `Not authorized, no token` / `Not authorized` |
| 403 | *(none)* | authenticated but not ADMIN, manager, owner, or creator | `You do not have access to this rental` |
| 404 | `SOURCE_IMAGE_NOT_FOUND` | supplied photo id is not this rental's | `The selected source image does not belong to this rental.` |
| 404 | *(none)* | unknown rental | `Rental not found` / `Resource not found` |
| 409 | `NO_SOURCE_IMAGE` | no photo supplied and the rental has none | `This rental has no photos available for virtual staging.` |
| 422 | `FAIR_HOUSING_VIOLATION` | notes match the fair-housing scan | `The staging notes contain language that violates fair-housing rules.` |
| 422 | `STRUCTURAL_CLAIM` | notes match a structural/feature rule | `The staging notes describe features that virtual staging must not add.` |
| 500 | `STAGING_STORAGE_FAILED` | provider returned bytes but the write failed | `The staged image could not be saved.` |
| 500 | `INTERNAL_ERROR` | unexpected controller/service failure | `Something went wrong while staging this image.` |
| 502 | `STAGING_PROVIDER_FAILED` | provider call failed or returned no usable image | `Virtual staging is unavailable right now.` |
| 503 | `STAGING_PROVIDER_NOT_CONFIGURED` | no Gemini API key in the deployment | `Virtual staging is not configured for this deployment.` |

A 422 body also carries `error.violations`, an array of `{ ruleId, severity, excerpt }`. The excerpt is at most about 80 characters around the match with whitespace collapsed, enough to show the operator what was caught without reproducing the whole note.

Provider exception text is deliberately not returned, not persisted, and not logged; the server logs only the error class name because some upstream auth errors echo the key. The 502 message is fixed.

## 5. Guardrails: what they actually prevent, and what they cannot

### What they prevent

| Control | Effect |
|---|---|
| Path-only tenancy resolver + service source lookup | A user cannot stage another rental's photo by changing a body/query id; a foreign photo id is a 404. |
| Closed room/style enums | The prompt vocabulary cannot be expanded by the caller. |
| No prompt field in the body | The client cannot instruct the model directly. |
| Fixed instruction block | The model is told, every time, to leave the shell and view alone. |
| Notes lexicon | Named structural features and a familial-status pattern are refused before the provider is called, and the refusal is recorded. |
| Fail closed on missing key | No fake/sample image is returned; the row is `BLOCKED`, the response is 503. |
| Fixed 502/503 strings | Provider auth/error text cannot leak through the API. |
| Server-generated file name + fixed directory | The response cannot choose a path outside `uploads/staging`. |
| DB default label + `disclosureRequired` | Every row carries the label even if the UI forgets to set one. |
| Audit entries | Blocks and failures are reviewable after the fact. |
| JWT-guarded `/uploads` | A staged image URL is not anonymously fetchable. |

### What they cannot do

- **There is no image-content verification.** The pipeline never inspects the generated pixels. No classifier, no object detector, no second model, no human reviewer. The prompt is an instruction, not an enforcement mechanism, and the model can still render a fireplace, move a window, brighten a view, or change flooring. The only thing that would catch that today is a person looking at the result.
- **The notes scan is a regex lexicon, not comprehension.** It misses euphemisms, other languages, implied features ("make it look expensive"), and any claim phrased outside the patterns. It also blocks true statements about the room ("the room has a fireplace") because notes are treated as instructions, not facts.
- **It does not scan the image for fair-housing signals.** Staged decor can imply a preferred tenant — a nursery, religious art, family photos, luxury cues, or a layout that reads as unsuitable for children or wheelchair users. No rule in this pipeline looks at that. The shared fair-housing lexicon reads the operator's text, not the rendering.
- **Disclosure is a stored label and a UI overlay, not a watermark burned into pixels.** The badge is drawn over the image in the dashboard (`StagingPanel.tsx:253-267`); the PNG/JPEG bytes contain no "Virtually staged" mark. Anyone who downloads, screenshots, crops, or re-uploads the file can strip the label. The record says the label is required; it cannot make a downstream consumer honor it.
- **No structural claim is checked against the source photo.** The rule table blocks words, not visual differences. If the model silently changes a fixture, nothing compares before/after.
- **No publish gate.** The endpoint stores an image and returns a URL. It does not post to a listing, an MLS, or a syndication feed, and it cannot tell whether the operator published with the label.
- **No source-rights check.** The pipeline assumes the rental's photo may be used and that any people, plates, or trademarks in it are already cleared.
- **No detection of an already-manipulated source.** If the "real" photo was itself enhanced, the output inherits that.
- **No accuracy or scale check.** Floating furniture, wrong proportions, and an impossible layout are exactly the failure modes the Texas Real Estate Commission warns about; the pipeline has no geometric validator.
- **No jurisdiction logic.** It applies one label and one rule set everywhere, regardless of MLS or state.

The honest summary: this is a **request-and-record** control, not an **output-truth** control. It makes bad requests harder and makes every output attributable. It does not prove the image is accurate.

## 6. The disclosure obligation

The product's part is narrow and mechanical:

1. Every `VirtualStagedImage` row gets `disclosureLabel = "Virtually staged"` and `disclosureRequired = true` (schema defaults; the service never clears them).
2. The dashboard always draws the **Virtually staged** badge over the result, plus a "Disclosure required" chip and the sentence "Keep this label with the image wherever it is published, including the listing page and any syndicated copy."
3. The API returns both fields, so any future consumer can render the same label.

That is necessary but often not sufficient. MLS and state rules can require more than a UI badge:

- **Public remarks.** Some MLSs require the disclosure in the listing's public remarks, not only on the image (for example Bright MLS, per its support article: disclosure in both private and public remarks — snippet-verified, see the research note).
- **Original image adjacent.** California's AB 723 (sale of real property) requires a conspicuous statement that the image was altered and a link to the original unaltered image; CRMLS Rule 11.5.2 (January 2026) similarly requires the original next to the enhanced image with a disclosure. PropertyFlow does not generate that side-by-side.
- **Stamp/watermark.** SmartMLS requires a stamp/watermark on staged photos. The dashboard badge is not in the file, so it does not satisfy a file-level stamp rule.
- **Caption.** Realcomp requires a conspicuous caption on altered/staged photos. Again, a UI overlay is not a caption in the MLS record.
- **Alberta.** CREB's rule is disclosure in public remarks for virtual staging (unattached goods), while "virtual enhancing" of walls, windows, flooring, fireplaces, etc. is not permitted on MLS at all.
- **State statutes.** Wisconsin's 2025 Act 69 creates Wis. Stat. §452.136(1m), effective January 1, 2027: a licensee must disclose in all advertising if technology, including AI, altered the advertising to add, remove, or change property elements in a way that creates a false or misleading impression. California's AB 723 is sale-only on its face, so its application to a rental listing is a counsel question, not an assumption.

The platform does not publish to an MLS or syndication feed. It cannot put text in public remarks, attach the original, stamp the file, or verify what the operator did after download. The operator owns that step. What the platform owns is the record: the source, the request, the prompt hash, the provider/model, the output, the label, and the audit trail.

The schema states the design rule directly: an image without a row here is not a PropertyFlow staging output, and every row carries the label the UI must display. If the label is separated from the image, the image is no longer a disclosed PropertyFlow output.

## 7. Structural-claims rule table

All rules are severity `HIGH` and run case-insensitively. A match blocks the request with 422 `STRUCTURAL_CLAIM` and writes a `BLOCKED` row with `violations`. The rules live in `STAGING_STRUCTURAL_RULES` (`backend/src/services/virtualStaging.service.ts:78`).

| Rule ID | What it catches (examples) | Why it is blocked |
|---|---|---|
| `FIREPLACE` | fireplace, fireplaces | Staging may not add a fixture. |
| `BALCONY_PATIO_DECK` | balcony, balconies, patio, deck | Outdoor structure is part of the unit, not decor. |
| `VIEW` | water view, ocean view, mountain view, city/skyline view, "views of the lake" | A view is a material feature and easy to fake in pixels. |
| `VAULTED_CEILING` | vaulted ceiling | Ceiling height/structure is fixed. |
| `SKYLIGHT` | skylight | Roof/window feature is fixed. |
| `HARDWOOD_FLOORS` | hardwood | Flooring is explicitly off-limits. |
| `STONE_COUNTERTOPS` | granite, quartz, marble | Countertop material is a feature claim. |
| `STAINLESS_STEEL_APPLIANCES` | stainless, stainless steel | Appliance finish is a feature claim. |
| `RENOVATED` | renovated, remodeled, remodelled, refurbished | Condition/renovation claim. |
| `NEW_FLOORS_KITCHEN_BATH` | new floors, new kitchen, new bathroom | Renovation claim in another shape. |
| `SQUARE_FOOTAGE` | sq ft, sq. ft., square feet, square foot | Size claim; staging cannot verify it. |
| `POOL` | pool, swimming pool (not "pool table") | Amenity claim. |
| `GYM` | gym, gymnasium, home gym | Amenity claim. |
| `GARAGE` | garage | Amenity/structure claim. |

The fair-housing side adds `FAMILIAL_STATUS_STEERING` (`HIGH`): "perfect for young families", "kids welcome", "family-friendly", "kid-friendly", and similar. The shared rules from `complianceScan.service.ts` (familial-status exclusion, source-of-income discrimination, national-origin/religion steering, disability/ADA exclusion) also apply; only `HIGH` and `MEDIUM` severities block.

Two consequences are intentional:

- **False positives are accepted.** "The living room has a fireplace" is blocked even though it is a true statement about the unit, because notes are design instructions and the system cannot tell a fact from an instruction. The operator should remove the claim and describe furniture, palette, or mood instead.
- **The block happens before the provider call.** No money is spent and no image is generated for a request the rules can refuse.

## 8. Tenancy and access

`requireRentalAccess(rentalIdFromParams)` admits:

- any `ADMIN`;
- the rental's `managerId`;
- the rental's `ownerId`;
- the rental's `createdById`.

Everyone else gets 403. The resolver reads `req.params.rentalId` only; the service then re-checks the source photo against that `rentalId`, so the ownership check is not bypassed by the body.

The output file is written under `backend/uploads/staging` and served by the JWT-guarded `/uploads` static mount (`backend/src/app.ts:130`). It is not a public CDN URL. The dashboard fetches it through the authenticated API client and revokes the object URL when the component unmounts, so the token is not placed in an `<img src>` that could leak through logs or the DOM.

This is authorization, not confidentiality against a tenant who downloads the file. Once the bytes leave the platform, the label is the operator's responsibility.

## 9. Audit actions

Each action writes `AuditEntry` with `entityType = "VirtualStagedImage"`, `entityId = row.id`, `complianceType = FAIR_HOUSING`, `correlationId = rentalId`, and `entitySubType = "VirtualStaging"`.

| Action | Severity | Details | When |
|---|---|---|---|
| `VIRTUAL_STAGING_BLOCKED` | `WARNING` | sourceImageId, roomType, style, blockReason, ruleIds | Notes hit fair housing or a structural rule; or the provider is not configured. |
| `VIRTUAL_STAGING_FAILED` | `WARNING` | sourceImageId, roomType, style, provider, model; `storageFailure: true` for a write failure | Provider call failed or the file could not be stored. |
| `VIRTUAL_STAGING_COMPLETED` | `INFO` | sourceImageId, roomType, style, provider, model, outputMimeType, width, height | Image stored and row completed. |

The audit write is best effort: if `auditService.logComplianceAction` throws, the service logs the failure and continues with a direct `prisma.auditEntry.create`, and if that also fails it does not roll back the image or turn a successful staging into a 500. That keeps the product usable, but it means the audit trail is not transactionally guaranteed. Treat a missing entry as possible; treat the `VirtualStagedImage` row as the primary record.

## 10. Limits

- **Notes:** 400 characters. Longer is 400 `NOTES_TOO_LONG`.
- **Source photos:** one per request; the picker returns at most 50 (featured first, then oldest).
- **Generation:** 120 s provider timeout; 30 s source-image fetch timeout. There is no streaming and no progress channel; the request blocks until the image is stored or fails.
- **Formats:** output is PNG or JPEG, chosen from magic bytes first and the declared MIME type second. A combination that is neither is a provider failure: the row is marked `FAILED` and the caller gets the sanitized 502 `STAGING_PROVIDER_FAILED`, because a 200 with bytes we cannot serve is not an internal bug.
- **One image at a time.** No batch, no variants, no seed control, no inpainting mask, no "regenerate" endpoint. Retrying is a new POST and creates a new row.
- **History is API-only.** `GET /api/ai/listings/:rentalId/staging` lists up to 100 renders newest first, but the dashboard has no gallery, the list has no pagination or filters, and nothing marks an output as used or published. No delete exists.
- **No human review step.** Nothing waits for approval before the image is available at its URL.
- **No watermark/provenance.** No burned-in label, no C2PA, no EXIF disclosure. The label lives in the row and the UI.
- **No per-rental quota or rate limit** was found in the staging service or these routes. Platform-wide middleware may still apply; do not assume a staging-specific cap.
- **Local filesystem storage.** `uploads/staging` is a local directory. A multi-instance deployment needs a shared volume or the URL will 404 on another instance; the code does not abstract object storage.
- **No cleanup.** The service never deletes rows or files; retention is whatever the platform does with `uploads` and the table.
- **Configuration:** `GEMINI_API_KEY` is required; `STAGING_IMAGE_MODEL` is optional and defaults to `gemini-2.5-flash-image`. Without a key the feature is visible but returns 503, not a placeholder image.
- **Dashboard:** sixth tab in the compliance page (`CompliancePage.tsx:136-141`), with source picker, room/style selectors, notes field, and the result badge. It is not a listing-page editor.

## 11. What we do not claim

- This is not legal advice and not a compliance certification.
- It does not verify the generated image against the source photo.
- It does not detect or prevent every structural change, only the words in §7.
- It does not perform fair-housing review of the rendering; it scans operator notes only.
- It does not burn the disclosure into the pixels, and it cannot make a downstream site keep the label.
- It does not satisfy any particular MLS's virtual-staging rule (original image, remarks field, watermark, caption) by itself.
- It does not publish to a listing, MLS, or syndication feed, and it has no publish gate.
- It does not clear copyright, model releases, or privacy rights in the source photo.
- It does not detect a source photo that was already staged or altered.
- It does not guarantee the provider is available, that the output is photorealistic, or that furniture scale/layout is plausible.
- It does not provide a history, approval workflow, or retention policy.
- It does not make the operator's advertising truthful; it makes the request constrained and the output attributable.

## 12. For counsel

1. In each market we serve, is a stored `disclosureLabel` plus a UI badge sufficient disclosure, or must the disclosure appear in the MLS public remarks and/or on the image file itself?
2. California AB 723 is written for the sale of real property. Does it reach rental advertising, and are we a "person acting on behalf of" the broker/agent when we generate the image?
3. If AB 723 or CRMLS-style rules apply, must the original unaltered image be displayed adjacent to the staged image, and for how long must we retain both?
4. Does Wisconsin Stat. §452.136(1m) (effective 2027) require the disclosure in the advertisement itself, and does our label satisfy "disclose ... in all advertising" when the file is syndicated?
5. For Alberta listings, does our output count as permitted "virtual staging" (unattached goods) rather than prohibited "virtual enhancing", given that the prompt allows decor but the model can still alter fixed features?
6. What fair-housing review, if any, should we perform on the rendered decor — religious symbols, family/nursery cues, luxury cues, accessibility — and is a notes-only scan defensible?
7. Are we a "housing provider" or an advertising platform for purposes of 42 U.S.C. §3604(c) and HUD's 2024 advertising guidance when we generate marketing images for a landlord?
8. Does the FTC deception standard require us to keep the original photo available to consumers, or is a conspicuous disclosure on the listing enough?
9. What is the right retention period for source image, output, prompt, notes, and audit entry, and does deleting the output after publication undermine the disclosure record?
10. Who owns the staged image and the prompt text, and do the provider's terms permit real-estate advertising use?
11. What should the operator terms say about stripping the label, republishing, and responsibility for MLS compliance?
12. Do we need alt text or other accessibility treatment for a staged image that is presented as the listing photo?
