# Maintenance triage

Maintenance triage turns a tenant's free-text request into three things a property
manager can act on: a severity, a response target, and a ranked shortlist of
vendors from the operator's own roster. It is deliberately deterministic — no
model is called and no score is invented. Every result is persisted with the
rule ids that produced it, so "why was this an emergency?" has an answer that
does not depend on a prompt.

This document describes what shipped. It is not a product brief.

## 1. What this replaces

Three existing surfaces touched maintenance classification, and none of them
produced evidence:

- `backend/src/services/maintenanceRequestCategorization.service.ts` sends the
  raw title and description to `generativeAIService.generateText`, treats the
  model's reply as a category name, and silently defaults to `Other`. Its route
  is mounted without authentication at `backend/src/app.ts:156`. A tenant's text
  can therefore steer a category with no record of what was sent.
- `backend/src/services/smartRouting.service.ts` ranks vendors by comparing the
  vendor's `specialty` to the request category's **name**, while seeded vendors
  use uppercase trade tokens (`PLUMBING`, `HVAC`, …), and it requires a ZIP code
  in `serviceAreas` while seeded vendors list city names. The result is a shortlist
  that often ignores the best trade match.
- `backend/src/services/maintenance.service.ts` can create a work order and pick
  a vendor in one call, but the pick is not persisted as a recommendation and no
  human confirmation is required.

Triage does not delete those surfaces. It adds a separate, auditable path and
leaves the old categorization endpoint alone; replacing it is follow-up work.

## 2. Classification

The service is `backend/src/services/maintenanceTriage.service.ts`. The rule set
version is `TRIAGE_RULES_VERSION = '1.0.0'` at
`backend/src/services/maintenanceTriage.service.ts:18`, stored on every row so a
later rule change can be distinguished from an old result.

Rules run over the title first, then the description. The first match per rule is
kept; matching is case-insensitive and the patterns are never global, so a shared
rule object cannot leak `lastIndex` between requests. The highest severity wins.

| Rule id | Severity | Category | Example trigger |
|---|---|---|---|
| `GAS_LEAK` | EMERGENCY | Plumbing | “smell of gas”, “gas leak” |
| `FIRE_SMOKE` | EMERGENCY | Electrical | “smoke”, “burning smell”, “flames” |
| `CARBON_MONOXIDE` | EMERGENCY | HVAC | “carbon monoxide alarm” |
| `ACTIVE_FLOOD` | EMERGENCY | Plumbing | “flooding”, “burst pipe”, “sewage backup” |
| `ELECTRICAL_HAZARD` | EMERGENCY | Electrical | “sparking”, “exposed wiring” |
| `NO_HEAT` | URGENT | HVAC | “no heat”, furnace not working |
| `NO_HOT_WATER` | URGENT | Plumbing | “no hot water” |
| `NO_POWER` | URGENT | Electrical | “no power”, breaker tripping |
| `MOLD` | URGENT | Other | “mold”, “mildew” |
| `LOCKOUT` | URGENT | Carpentry | “locked out”, broken lock |
| `REFRIGERATOR_FAILURE` | URGENT | Appliance | refrigerator not cooling |
| `ACTIVE_LEAK` | ROUTINE | Plumbing | “leak”, “dripping” |
| `PEST_INFESTATION` | ROUTINE | Pest control | roaches, bed bugs, mice |
| `COSMETIC` | LOW | Painting | paint, scuff, touch-up |

The table is a sample of the wording. The authoritative patterns are
`TRIAGE_RULES` at `backend/src/services/maintenanceTriage.service.ts:104`.

Severity maps to a suggested priority and a response window:

| Severity | Suggested priority | Response target |
|---|---|---|
| EMERGENCY | `EMERGENCY` | 1 hour |
| URGENT | `HIGH` | 4 hours |
| ROUTINE | `MEDIUM` | 24 hours |
| LOW | `LOW` | 72 hours |

The priority is a **recommendation**. Triage never changes
`MaintenanceRequest.priority`; the dispatcher copies the recommended priority
onto the work order it creates.

### Category

If no rule fires, the category is voted from a small keyword lexicon (plumbing,
electrical, HVAC, appliance, carpentry, painting, pest control). Safety-rule
categories count for more, and the request's existing
`MaintenanceRequestCategory.name` is a tie-breaker, not an override. Unknown
text becomes `Other`.

### What the summary says

`summary` is built from the matched rule labels and the top vendor, e.g.
“Emergency Plumbing request. Matched: gas leak or smell of gas. Suggested
response target: 1 hour(s). Best vendor match: Ace Plumbing (88% fit).” When
nothing matches it says so explicitly rather than pretending there was a signal.

## 3. Vendor ranking

Candidates are loaded from `Vendor` where `availability = 'AVAILABLE'`. Vendors
with any other availability string are excluded, including a vendor the operator
explicitly selects later (the dispatch path re-checks availability).

The score is a fixed weighted sum, visible in
`backend/src/services/maintenanceTriage.service.ts:457`:

| Component | Weight | How it is computed |
|---|---|---|
| Specialty | 0.35 | exact trade token = 1; `GENERAL_MAINTENANCE` fallback = 0.5; else 0 |
| Service area | 0.20 | string match against ZIP, city, or state; `*`/`all` accepted |
| Rating | 0.20 | mean of up to 10 most recent `VendorPerformanceRating` rows, normalized /5; neutral 0.5 when unrated |
| Workload | 0.15 | `1 / (1 + open assignments)`, counting `OPEN`, `ASSIGNED`, `IN_PROGRESS` work orders |
| Cost | 0.10 | `1 - min(standardRate || hourlyRate || 0 / 200, 1)`; neutral 0.5 when no rate |

The top three are persisted in `vendorCandidates` with their component facts and
human-readable `reasons`, so an operator can disagree with the order rather than
being asked to trust a number. The top candidate's id is stored in
`recommendedVendorId`.

Service-area matching is intentionally literal. The seeded vendors use
`['Downtown', 'Suburbs']`, which will not match a rental in “Austin, TX” unless
the operator updates the roster. That is a roster-data problem, not a hidden
fallback: the candidate still appears, with `serviceAreaMatch: false` and a
reason saying so.

## 4. API

All three endpoints require a JWT and resolve the request's rental. They are
mounted both at `/api/maintenance` and `/api/maintenance-requests` because the
existing router is mounted twice; the canonical path in the dashboard is
`/api/maintenance`.

### `POST /api/maintenance/:id/triage`

Runs the rules and upserts one `MaintenanceTriage` row per request. Re-running
replaces the row instead of appending history; the row's `version` and
`requestUpdatedAt` are what make an old result identifiable.

```json
{
  "success": true,
  "data": {
    "triage": {
      "id": "…",
      "maintenanceRequestId": "…",
      "version": "1.0.0",
      "severity": "EMERGENCY",
      "recommendedPriority": "EMERGENCY",
      "category": "Plumbing",
      "responseTargetHours": 1,
      "summary": "Emergency Plumbing request. Matched: gas leak or smell of gas. …",
      "signals": [{ "ruleId": "GAS_LEAK", "field": "title", "excerpt": "smell of gas", "…": "…" }],
      "safetyFlags": ["GAS_LEAK"],
      "vendorCandidates": [{ "vendorId": "…", "score": 0.88, "reasons": ["…"] }],
      "recommendedVendorId": "…",
      "requestUpdatedAt": "…",
      "aiAssisted": false,
      "stale": false
    }
  }
}
```

### `GET /api/maintenance/:id/triage`

Returns the saved row. `stale` is `true` when
`MaintenanceRequest.updatedAt` has moved past the triage's
`requestUpdatedAt`; it is advisory, not a block.

- `404 TRIAGE_NOT_FOUND` — the request exists but has never been triaged.
- `404 MAINTENANCE_REQUEST_NOT_FOUND` — no such request, or it is outside the
  caller's tenancy (the same 404 is used for both so the endpoint does not
  confirm that someone else's request id exists).
- `403 FORBIDDEN` — the caller can see the request but is not an operator on its
  rental.

### `POST /api/maintenance/:id/dispatch`

Body: `{ "vendorId"?: string }`. If `vendorId` is omitted, the saved
`recommendedVendorId` is used. Creates one `WorkOrder` and one
`WorkOrderAssignment` in a single transaction.

```json
{
  "success": true,
  "data": {
    "workOrderId": "…",
    "assignmentId": "…",
    "vendorId": "…",
    "vendorName": "Ace Plumbing"
  }
}
```

| Status | Code | Meaning |
|---|---|---|
| 400 | `VENDOR_NOT_FOUND` | the id does not name a vendor |
| 409 | `REQUEST_NOT_DISPATCHABLE` | request is `COMPLETED` or `CANCELLED` |
| 409 | `WORK_ORDER_EXISTS` | a work order already exists (including a concurrent dispatch losing the unique-key race) |
| 409 | `VENDOR_UNAVAILABLE` | vendor availability is not `AVAILABLE` |
| 422 | `NO_VENDOR_AVAILABLE` | no body vendor and no saved recommendation |

The work order takes its priority from the triage when one exists, otherwise from
the request. The request's own priority is not rewritten.

## 5. Operator UI

`dashboard/src/pages/MaintenancePage.tsx` (route `/maintenance`, nav label
“Maintenance Triage”) is a two-pane workbench:

- left: every maintenance request visible to the caller, with status and priority;
- right: the saved triage, rule evidence, vendor table, and a dispatch button.

The page never triages on load — a GET only reads. Running triage and dispatching
are explicit button presses. Dispatch always opens a confirmation dialog naming
the vendor and warning that the resident is not notified automatically. Every
request and response goes through `dashboard/src/services/maintenanceTriageService.ts`,
which maps HTTP outcomes to a discriminated union instead of throwing into JSX.

The old `/maintenance-requests` CRUD list remains. It is a different surface:
editing records, not deciding what to do about them.

## 6. Audit

Each triage writes `AuditEntry.action = 'MAINTENANCE_TRIAGED'` with the triage id,
rule version, severity, category, matched rule ids, and recommended vendor.
Each dispatch writes `MAINTENANCE_DISPATCHED` with the work order, request,
vendor, assignment, priority, and triage id. Emergency triage and emergency
dispatch are marked `riskLevel: 'HIGH'`.

Audit writes are best-effort: a failure is logged to the server console and does
not turn a successful classification or dispatch into a 500. That is deliberate
for availability, but it means the audit trail is not the source of truth for
whether a dispatch happened — the work order is.

## 7. Limits

1. **Keyword matching is not comprehension.** “No gas leak” matches `GAS_LEAK`;
   “the radiator is cold” may not match `NO_HEAT`. A false emergency is safer
   than a missed one, but operators should expect noise.
2. **No model, no learning.** The rules do not improve from corrections. There is
   no feedback table and no training path. Changing wording means changing
   `TRIAGE_RULES` and bumping `TRIAGE_RULES_VERSION`.
3. **Category is a coarse bucket.** It drives vendor specialty matching, not
   accounting or reporting. The request's existing category is only a tie-breaker.
4. **Service areas are strings.** There is no geocoding, radius, or polygon
   match. “Downtown” does not mean a ZIP code.
5. **Ratings are sparse.** A vendor with one 5-star rating can outrank a vendor
   with a long, unrated history. The reasons column exposes the count.
6. **Workload is assignment count.** It counts open work orders, not hours or
   capacity, and it does not decrement when an assignment is deleted.
7. **Dispatch is not scheduling.** It creates the work order and assignment; it
   does not book a time, send a quote, notify the vendor, or notify the resident.
8. **No cost estimate.** `estimatedCost` is untouched. Vendor rates are shown as
   a ranking input, not a quote.
9. **Residents cannot see triage.** A tenant may read their own request through
   the CRUD routes, but the triage endpoint requires an operator on the rental
   because it exposes the vendor bench, rates, and workload.
10. **Staleness is advisory.** A stale triage can still be dispatched; the UI
    warns but the API does not block. The evidence may not match the current
    request text.
11. **The old categorization route is still unauthenticated.** Triage does not
    fix `/api/maintenance-request-categorization`; that remains a separate
    hardening item.
12. **One row per request.** Re-triaging overwrites the previous result. The
    audit trail keeps the earlier rule ids, but the table itself is not a history.

## 8. Questions for operations / counsel

- What is the operator's legal response obligation after an EMERGENCY
  classification (gas, fire, flood), and should the product record an
  acknowledgement with a timestamp?
- Should a resident be told that their report was classified as an emergency,
  and if so, by what channel?
- Are vendor licenses, insurance, and trade certifications required before a
  vendor can appear in a recommendation? The schema has a free-text
  `certifications` array and no verification.
- Is the one-hour emergency target a promise to the resident or an internal
  queue target? The UI currently presents it as a target, not a guarantee.

## 9. Tests

`backend/src/__tests__/maintenance-triage.test.ts` (14 tests) covers emergency and
cosmetic classification, vendor ranking and exclusion of unavailable vendors,
idempotent re-triage, missing triage, stale detection, recommended and explicit
dispatch, every dispatch refusal code, resident exclusion, authentication, and
cross-rental refusal.

`dashboard/src/services/maintenanceTriageService.test.ts` (6 tests) covers URL and
body wiring plus the error union. `dashboard/src/pages/MaintenancePage.test.tsx`
(3 tests) covers the list/triage render, the not-yet-triaged path, and the
confirm-then-dispatch flow.
