# 0002 — Grounded listing generation

- **Status:** Accepted
- **Date:** 2026-12-04
- **Area:** backend (`/api/ai`), dashboard listing panel
- **Supersedes:** nothing
- **Related:** [0001 — Compliance guardrails](0001-compliance-guardrails.md)

## Context

The platform's only listing-copy endpoint is `POST /api/ai/property-description` (`backend/src/routes/ai.routes.ts:322-365`). It takes `type`, `bedrooms`, `bathrooms`, `location`, `amenities`, and `price` from the request body, interpolates them into a prompt (`backend/src/services/ai.service.ts:313-347`), and returns the model's text under `success: true` with a hardcoded `confidence: 0.9`. It never reads the rental record, never checks the output, and applies only `authenticateToken` — no tenancy, no ownership check.

That is a publish-path problem, not a model-quality problem. Listing copy is pasted into a live listing. An invented amenity, square footage, school rating, or safety claim is a representation to prospective tenants, and a school or safety claim can function as a proxy for a protected class. HUD's May 2024 guidance treats disparate impact as actionable without discriminatory intent (`docs/adr/0001-compliance-guardrails.md:16`); whether any particular sentence is unlawful is for counsel, but the platform should not hand an operator a pasteable string that no rule has read.

ADR 0001 built the substrate this decision reuses: a versioned five-rule fair-housing scan (`backend/src/services/complianceScan.service.ts:25,34-75`), rental tenancy middleware (`backend/src/middleware/complianceAccess.ts:80-125`), and an AI disclosure ledger (`backend/src/middleware/aiDisclosure.middleware.ts`). The `Rental` model already carries the fields a fact sheet needs (`backend/prisma/schema.prisma:882-966`), and appliances live in the `Appliance` relation (`:48-58`). No new table is required. The work is roadmap Phase 1 item T1.2.

Constraints: no schema change or migration, no new dependency, additive to the existing `/api/ai` router, and a sibling agent is building the dashboard panel against the same contract.

## Decision

Add a grounded generator at `POST /api/ai/listings/:rentalId/generate`.

1. **Tenancy first.** The route mounts `requireRentalAccess(rentalIdFromBodyParamsOrQuery)`: ADMIN, the rental's manager, owner, or creator only. Missing id is 400, unknown rental 404, non-tenant 403.
2. **Facts come from the database.** The fact sheet is built from the `Rental` row and its `Appliance` rows. The request body may carry `tone` (`PROFESSIONAL` | `WARM` | `CONCISE`) and `length` (`SHORT` | `STANDARD`) and nothing else; a body-supplied bedroom count, rent, or amenity is ignored, not merged.
3. **Constrain the prompt, then verify independently.** The prompt is built from the fact sheet, but the check does not trust the prompt. Every returned draft is scanned for numeric claims, amenity claims, prohibited claims, and fair-housing rule hits.
4. **One rule set.** The fair-housing check imports the `RULES` array from `complianceScan.service.ts` verbatim, so the generator cannot refuse a phrase the audit scan accepts, or vice versa. Results are stamped with `GROUNDING_VERSION = '1.0.0'`, the same convention as `RULES_VERSION`.
5. **One repair attempt.** A failing draft is regenerated once with the violations fed back as constraints. A second failure returns 422 and **no text**.
6. **Two 422 causes, one envelope.** `FAIR_HOUSING_VIOLATION` takes precedence when a HIGH/MEDIUM fair-housing rule matched; otherwise `UNGROUNDED_OUTPUT` for numeric, amenity, or prohibited-claim failures. Both carry `violations`, `attempts`, and no generated text.
7. **Fail closed on the provider.** A provider error is 502 with a fixed message (`PROVIDER_UNAVAILABLE`); the raw provider error is logged server-side only.
8. **No schema change.** The response carries the fact sheet, the grounding result, and the scan result. No table or column is added; the only writes are the existing `AIUsageLog` row on success and an `AuditEntry` carrying the violation codes on refusal, so no migration is required.

The dashboard panel is a consumer of this contract; it does not re-implement verification.

## Consequences

### Positive

- Copy and rental record agree on the classes of fact the verifier covers: a number or amenity the row does not support cannot come back in a 200. That is a property of the pipeline, not of the model's obedience.
- The same five fair-housing rules now gate generation and explain audit findings. A rule change cannot silently apply to one surface and not the other.
- Listing generation gains tenancy it never had. Before this change, any authenticated user could generate copy for any property, including one that does not exist.
- Withholding the text on failure removes the paste path. A warning on a 200 is not a control, because the operator's next action is to copy the body.
- The work is additive: no table, no migration, no new dependency, and the existing `/api/compliance/scans` and disclosure surfaces keep their shapes.

### Negative

- **The verifier is a lexicon, not entailment.** A true claim worded outside the vocabulary passes; a legitimate sentence that matches a rule is blocked, and the repair can fail the same way. The miss rate is not measured by a test today.
- **A 422 can look like an outage.** The operator gets an error and no copy, with no gradient between "the model invented a pool" and "the model said 'quiet'". Fixing the fact sheet and retrying is the only recourse.
- **Facts are only as good as the row.** Grounding means consistency with the record, not truth. A sparse record (nulls, empty amenities) produces fewer supportable sentences and more 422s; a wrong record produces confident wrong copy.
- **No gate on publish.** The endpoint returns text; the operator pastes it. Nothing on `Rental` records that its description was machine-generated, so the platform cannot answer "which live listings contain generated copy", and there is no second reviewer.
- **Persistence is asymmetric.** An accepted generation is written to `AIUsageLog` (input `{ rentalId, tone, length }`, output the text), so the accepted copy can be reconstructed; the exact prompt cannot, because no prompt hash or input summary is stored. A refused generation leaves only an `AuditEntry` of violation codes — no text, no excerpts — so a blocked draft is provable but not readable.
- **Two provider calls on the repair path.** Latency and token cost are up to double for a draft that fails the first check.
- **T1.2 is only partly delivered.** Tone and length are supported; brand-voice conditioning and multi-variant generation are not. The roadmap item describes them, and this ADR does not claim them.

## Alternatives rejected

1. **Return the text with a warning and `grounding.passed: false`.** Rejected: a 200 body is a paste buffer. The warning is dropped the moment the text is copied, and the platform would be supplying copy it knew was ungrounded. It also makes the failure invisible to any downstream consumer that reads only `data.text`.
2. **Human-only authoring; remove generation.** Rejected: it leaves `/api/ai/property-description` in place, so the ungrounded path survives; human authors make the same unsupported claims, and the compliance scan is on demand rather than in the authoring path. The feature is also the T1.2 deliverable, and the measurable benefit — a draft in seconds instead of minutes — does not require accepting unverified text.
3. **Post-hoc moderation API or a second LLM judge.** Rejected for v1: no new dependency is allowed; a judge adds latency and cost to every request, has its own failure modes, and returns a verdict that cannot be replayed against a fixed rule set. A versioned lexicon plus a stamped fact sheet is auditable in a way "another model said it was fine" is not. Revisit if the lexicon's measured miss rate proves material.
4. **Prompt-only grounding (tell the model to use only the facts, no verifier).** Rejected: prompt instructions are not enforcement. The model can ignore them, and there is no artifact showing what was checked. It is the current endpoint with better wording.
5. **Put the generator behind the existing `/api/compliance/scans` flow.** Rejected: the scan is post-hoc and advisory (`docs/COMPLIANCE_GUARDRAILS.md:150`); it reads copy that already exists on the rental and blocks nothing. Generation needs a check before the text is returned, and it needs the fact sheet, which the scan never sees.

## Notes

Operator guide, response contract, full violation-code table, limits, and open legal questions: [`docs/GROUNDED_LISTINGS.md`](../GROUNDED_LISTINGS.md).
