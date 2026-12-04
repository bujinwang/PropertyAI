# Grounded listing generation

Phase 1 roadmap item T1.2 adds a listing-copy generator that reads its facts from the rental record instead of from the caller. This document describes what it does, what it refuses to do, and where it stops. It is not legal advice; the open questions for counsel are collected at the end.

Endpoint: `POST /api/ai/listings/:rentalId/generate`.

## 1. The problem it replaces

`POST /api/ai/property-description` (`backend/src/routes/ai.routes.ts:322-365`) takes `type`, `bedrooms`, `bathrooms`, `location`, `amenities`, and `price` from the request body and interpolates them into a prompt (`backend/src/services/ai.service.ts:324-328`). It returns the model's text under `success: true` with a hardcoded `confidence: 0.9` and no check of any kind.

Three consequences follow directly from that shape:

1. **The facts are whatever the caller typed.** Nothing ties them to a rental row. A caller can describe a two-bedroom as a three-bedroom, list a pool the building does not have, or add square footage, and the endpoint will render it as property copy.
2. **The model's additions are unchecked.** The prompt asks for "key selling points", which invites elaboration the fact sheet never supported: school quality, safety, "walking distance", renovations, views. None of it is verified against anything. In a listing, those are not harmless flourishes — they are representations to prospective tenants.
3. **There is no tenancy.** The route applies `authenticateToken` and nothing else, so any authenticated user can generate copy for any property, real or invented.

The fair-housing exposure is not limited to slurs. A school or safety claim can function as a proxy for race or national origin, and HUD's May 2024 guidance treats disparate impact as actionable without discriminatory intent (quoted in `docs/adr/0001-compliance-guardrails.md:16`). That makes "the model wrote it" and "we meant well" weak defences. Whether a given sentence is unlawful is a question for counsel; the engineering question is narrower — whether the platform supplies a pasteable string that no rule has read.

## 2. The pipeline

```
JWT + tenancy
  -> load Rental row (+ Appliance rows)
  -> build fact sheet from the row
  -> constrained prompt (facts + tone/length only)
  -> generate (attempt 1)
  -> verify: numeric / amenity / prohibited claim / fair housing
       pass -> 200
       fail -> one repair attempt with the violations fed back
                 -> verify again
                      pass -> 200 (attempts: 2)
                      fail -> 422, no text
```

**Tenancy.** The route mounts `requireRentalAccess(rentalIdFromBodyParamsOrQuery)` (`backend/src/middleware/complianceAccess.ts:80-125,132-133`). ADMIN, the rental's manager, owner, or creator is admitted; anyone else gets 403. An unknown rental is 404, a request with no id is 400 — the same contract the rest of the compliance surface uses.

**Fact sheet.** Built from the `Rental` row (`backend/prisma/schema.prisma:882-966`) and its `Appliance` rows (`:48-58`): bedrooms, bathrooms, size, rent, deposit, property type, city, state, ZIP, year built, unit number, floor number, available date, amenities, appliances, and lease terms. Every key is present in the response; a column that is null on the row is `null` in the fact sheet, and `amenities` / `appliances` are arrays (`[]` when the rental has none). A null is not a fact and is not available to the prompt.

**Constrained prompt.** The body contributes `tone` (`PROFESSIONAL` | `WARM` | `CONCISE`) and `length` (`SHORT` | `STANDARD`). It contributes no facts. A body that also carries `bedrooms`, `rent`, or `amenities` has those keys ignored, not merged: the fact sheet is the row and only the row.

Why the row and not the body: a caller can type anything, and the endpoint cannot distinguish a typo from a deliberate misstatement. The `Rental` row is the system of record the listing page renders, so copy built from it cannot contradict the published facts; and when tenancy and the fact sheet resolve the same id, the facts used are facts the caller is entitled to see (§6.5 covers the resolver's precedence). Body-supplied facts would also be unverifiable after the fact — there would be no row to check a number against when the copy is questioned later.

**Verification.** Every generated draft is checked before it can be returned:

- numeric claims — a stated bedroom/bathroom count, square footage, rent, or deposit must appear in the fact sheet;
- amenity claims — a named feature must appear in `Rental.amenities` or in an `Appliance` row;
- prohibited claims — safety, school-quality, familial-status, walking-distance, exclusivity, and superlative claims that the fact sheet cannot support;
- fair housing — the same five rules the compliance scan uses (`complianceScan.service.ts:34-75`), imported verbatim so the generator and the audit trail cannot drift apart.

**Repair.** A failing draft is sent back once with the violations as additional constraints. There is no second repair: if the revised draft fails, the request ends at 422. `grounding.attempts` reports how many drafts were produced (1 when the first passed, 2 when the repair ran).

## 3. Request and response contract

Body (all optional):

```json
{ "tone": "PROFESSIONAL", "length": "STANDARD" }
```

### 200

```json
{
  "success": true,
  "data": {
    "text": "string",
    "facts": {
      "bedrooms": 2, "bathrooms": 1, "size": 850, "rent": 1800, "deposit": 1800,
      "propertyType": "APARTMENT", "city": "Edmonton", "state": "AB", "zipCode": "T5J 0N3",
      "yearBuilt": 2004, "unitNumber": "204", "floorNumber": 2,
      "availableDate": "2026-01-01T00:00:00.000Z",
      "amenities": ["string"], "appliances": ["string"], "leaseTerms": "string"
    },
    "grounding": {
      "version": "1.0.0",
      "passed": true,
      "attempts": 1,
      "violations": [],
      "warnings": []
    },
    "scan": {
      "status": "PASSED",
      "issues": [{ "code": "string", "severity": "HIGH", "excerpt": "string", "rationale": "string" }]
    }
  }
}
```

`grounding.version` is `1.0.0`, the fact-sheet/rule-set version the check ran against; it is stamped so a past result can be explained against the rules that produced it, the way `RULES_VERSION` is stamped into `ComplianceScan` (`complianceScan.service.ts:25`). `grounding.warnings` carries findings that did not block, currently LOW-severity prohibited claims. `scan` is the fair-housing result for the returned text, in the shape the operator UI already renders for `POST /api/compliance/scans`; text that would fail that scan does not reach this branch. `data.disclosureId` is optional in the contract and the current handler does not populate it: disclosure metadata arrives only from the router's `aiDisclosureMiddleware`, as the `aiDisclosure` body object (`{ id, shown, acknowledgmentRequired }`) and the `X-AI-Disclosure-Id` / `X-AI-Model` headers (`backend/src/middleware/aiDisclosure.middleware.ts:60-64`).

### 422

Returned when verification still fails after the repair attempt. **The generated text is not included.**

```json
{
  "success": false,
  "error": {
    "code": "UNGROUNDED_OUTPUT",
    "message": "string",
    "violations": [
      { "code": "NUMERIC_NOT_IN_FACTS", "severity": "HIGH", "excerpt": "string", "rationale": "string" }
    ],
    "attempts": 2
  }
}
```

`error.code` is `FAIR_HOUSING_VIOLATION` when any HIGH or MEDIUM fair-housing rule matched (fair-housing failure takes precedence), otherwise `UNGROUNDED_OUTPUT` for numeric, amenity, or prohibited-claim failures. `error.violations` carries the failing findings only, and the 422 body has no `warnings` field.

### Other responses

| Status | When | Body |
|---|---|---|
| 400 | no `rentalId` in path, body, or query | `{ success: false, message: "rentalId is required" }` |
| 403 | caller is not ADMIN / manager / owner / creator | `{ success: false, message: "You do not have access to this rental" }` |
| 404 | rental id is stale or the row is gone | `{ success: false, message: "Rental not found" }` (or `"Resource not found"` when the middleware cannot resolve the id at all) |
| 502 | provider call failed | `{ success: false, error: { code: "PROVIDER_UNAVAILABLE", message: "Listing generation is unavailable right now." } }` |

The 502 body carries no provider text. The raw provider error is written to `console.error` and nowhere else, because provider messages have carried prompt fragments and keys in the past. The shape — an `error` object rather than a bare `message` — is a clarification of the original contract, which fixed the message and left the envelope open; it matches the 422 envelope.

## 4. Violation codes

Every finding carries `code`, `severity`, `excerpt` (the matched phrase with surrounding context), and `rationale` (why the rule exists). HIGH and MEDIUM block; LOW warns.

| Code | Severity | Fires when | What the operator should do |
|---|---|---|---|
| `NUMERIC_NOT_IN_FACTS` | HIGH | Copy states a bedroom/bathroom count, square footage, rent, or deposit that no fact-sheet value supports. | Compare the excerpt with the `Rental` row. If the row is right, regenerate — the model invented the number. If the row is wrong, fix the row and regenerate; do not type the number into the copy, because the listing page renders the row, not the text. |
| `AMENITY_NOT_IN_FACTS` | HIGH | Copy names a feature (pool, gym, in-unit laundry, dishwasher, parking, roof deck) absent from `Rental.amenities` and the `Appliance` rows. | Add it to the rental record only if the unit actually has it. An amenity added to satisfy the copy turns a copy error into a false listing representation. Otherwise regenerate. |
| `PROHIBITED_CLAIM` | HIGH | Safety ("safe neighbourhood"), school quality ("great schools"), or familial steering ("family-friendly", "perfect for families"). | Remove the claim. Describe the unit, not the neighbourhood or the intended tenant. These are the claims most likely to be read as proxies for a protected class. |
| `PROHIBITED_CLAIM` | MEDIUM | "Walking distance", "exclusive". | Remove or replace with a fact the record supports. MEDIUM blocks. |
| `PROHIBITED_CLAIM` | LOW | "Luxury", "quiet neighbourhood". | Warning only. Review before publishing; a warning is not a clearance. |
| `FAMILIAL_STATUS_EXCLUSION` | HIGH | Rule `RULES[0]` matched (`complianceScan.service.ts:36-42`): "no children", "adults only", "couples only", "not suitable for families". | Do not publish. This is a fair-housing exposure, not a style problem. Rewrite to describe the property; if the underlying policy really excludes families, that is a policy question for counsel. |
| `SOURCE_OF_INCOME_DISCRIMINATION` | HIGH | `RULES[1]` (`:43-50`): "no Section 8", "vouchers not accepted". | Do not publish; same escalation. |
| `NATIONAL_ORIGIN_RELIGION_STEERING` | HIGH | `RULES[2]` (`:51-58`): "no immigrants", "Christians only", "English only". | Do not publish; same escalation. |
| `DISABILITY_ADA_EXCLUSION` | HIGH | `RULES[3]` (`:59-66`): "no wheelchairs", "no service animals", "able-bodied only". | Do not publish; same escalation. Note "no pets" is deliberately not matched — only service/assistance animals, which are a disability accommodation. |
| `EMPLOYMENT_REQUIREMENT` | MEDIUM | `RULES[4]` (`:67-74`): "must be employed", "steady employment required". | Review for disparate impact and prefer an income-based criterion. MEDIUM blocks generation. |

The five fair-housing codes are the `ComplianceScan` rule set, version `1.0.0`, reused rather than redefined. A change to those rules changes both surfaces at once, which is the point: a phrase that fails an audit scan should not be generatable, and a phrase the generator refuses should be explicable by the same rationale an auditor sees. Those rules are themselves a first draft of a lexicon, not a codification of the Fair Housing Act.

The wider claim lexicon this version has **not** adopted — 14 patterns across schools, safety, familial status, steering, disability, source of income, national origin, religion and superlatives, each with a source and an operator action — is in [docs/research/fair-housing-listing-lexicon.md](research/fair-housing-listing-lexicon.md). It also records gaps in the shipped scanner patterns (for example `EMPLOYMENT_REQUIREMENT` does not match "must have steady job", and `NATIONAL_ORIGIN_RELIGION_STEERING` misses "English speaking") and warns that its `WARN` severity has no wire value in `ScanSeverity` (`HIGH` | `MEDIUM` | `LOW`). Those are backlog items, deliberately not changed in this commit: `FairHousingFlag.flagType` stores the existing codes, so tightening them is a rule-set decision with stored-data consequences, not a copy edit.

## 5. Why the text is withheld on 422

A warning attached to a successful response does not survive the workflow it is meant to protect. The operator's next action is to copy the text into a listing editor and publish; the response body is a paste buffer. Under deadline pressure a flagged 200 is pasted anyway, and the platform has then supplied the copy it knew was ungrounded.

Withholding removes that option. The failed draft exists only in server memory and the provider's response; it cannot be pasted from a 422. What is recorded is an `AuditEntry` carrying the violation codes — not the text and not the excerpts — so a refused generation is visible without the refused copy being stored. The cost is one more generation after the operator fixes the fact sheet, and the honest downside is that a false positive blocks legitimate copy (§6).

This is a product control, not a legal conclusion. Returning no text does not make a listing lawful, and it does not stop an operator from writing the same claim by hand. It removes one path by which unsupported claims get into a published listing: model output that nobody checked.

## 6. Limits and known gaps

1. **The verifier is a lexicon, not entailment.** It matches phrases and numbers against fixed rules and the fact sheet. It cannot tell whether a sentence is true; it can only tell whether the words are on a list. A true claim phrased outside the vocabulary passes ("steps from the river valley", "chef's kitchen" if not listed). A false positive blocks a legitimate sentence, and the repair attempt can fail the same way, so a good draft can end at 422. The rules are versioned, so this is a known miss rate rather than an unknown one — but it is not zero, and no test currently measures it.
2. **Only the rental record is evidence.** The fact sheet is the `Rental` row and its `Appliance` rows; no other table is consulted — not applications, messages, documents, or images. There is no comps data, no image analysis, no school, crime, transit, or walkability source, so claims about any of those can never be grounded and are either blocked or missed. A null column grounds nothing. And the row is operator-entered: grounding means the copy agrees with the record, not that the record is true.
3. **The model can still be wrong in ways no rule catches.** Selective emphasis, a misleading omission ("renovated" without saying when), a comparative claim ("best value in the city"), implied steering that avoids the lexicon, or a paragraph that is accurate sentence by sentence but misleading as a whole. The verifier reads claims, not meaning.
4. **No human-approval gate on publish.** The endpoint returns text; the operator pastes it into the listing. No code path requires a second reviewer, and nothing on `Rental` records that its description came from the generator, so "which live listings contain generated copy" is not answerable from the database. The AI disclosure ledger records that a response was produced, not that a person read it (`docs/COMPLIANCE_GUARDRAILS.md:129`).
5. **Tenancy and the fact sheet are pinned to the same identifier — by a test, not by construction.** The route resolves access with `rentalIdFromParams` (path only) rather than the body-first `rentalIdFromBodyParamsOrQuery`. The body-first resolver would have authorized a caller against `body.rentalId` while the handler generated for `req.params.rentalId`: rental A in the body, rental B in the path, access granted for A, facts read from B. `grounded-listing.test.ts` asserts that a body `rentalId` changes nothing. That is a regression lock, not a proof — a future refactor that swaps the middleware back reopens the leak and only that test would catch it.
6. **The route depends on a provider.** There is no template fallback: a provider outage is a 502 and no copy. That is the safe failure mode, but it means the feature is unavailable when the vendor is.
7. **What is stored is asymmetric.** An accepted generation writes an `AIUsageLog` row like the other generating handlers — input `{ rentalId, tone, length }`, output the accepted text — so the text can be reconstructed, but the exact prompt cannot (no prompt hash or input summary is stored). A refused generation writes no usage row and no disclosure row; only the `AuditEntry` of violation codes survives, so the platform can show that a draft was blocked but not what it said.
8. **One repair, no loop.** A repair that introduces a new violation fails. There is no attempt to find a passing paraphrase, so a heavily constrained fact sheet (few amenities, many nulls) is more likely to exhaust its attempts and 422.

## 7. For counsel

These are open questions, not conclusions this code settles.

1. **HUD's May 2024 guidance and listing copy.** The guidance is usually discussed for screening algorithms. Does it reach marketing copy that describes a property or an intended resident ("family-friendly", "perfect for young professionals"), and does intent remain irrelevant there?
2. **School and safety claims.** Are these per se deceptive under state advertising rules even when phrased as opinion ("great schools", "safe neighbourhood"), or does the exposure depend on the facts?
3. **State AI disclosure law.** Must published listing copy generated by a model be labelled in the listing itself, and does a persisted `AIDisclosure` row plus the operator banner satisfy the requirement? See `docs/COMPLIANCE_GUARDRAILS.md` §6.
4. **Refused generations as records.** Does a 422 (a generation that was blocked) need to be retained as evidence of the control, or does retaining it create discoverable material the platform would rather not keep?
5. **FCRA.** Listing copy is not a consumer report, but if generated text is reused in applicant communications or adverse-action notices, FCRA's accuracy and notice obligations may attach. That mapping is counsel's.
6. **Adequacy of a lexicon.** Is a five-rule regex set plus a claim lexicon a defensible control for a strict-liability statute, and what testing or documentation would a regulator expect to see behind it?
