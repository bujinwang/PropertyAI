# Tenant screening decisions

This guide describes the screening workflow shipped as **T1.7**. It is written for operators and engineers who have to use or maintain it. It is not legal advice, and it does not certify compliance with the Fair Credit Reporting Act (FCRA), the Fair Housing Act, HUD guidance, or any state or local rule.

Related documents:

- [Compliance guardrails: operator guide](COMPLIANCE_GUARDRAILS.md) — the Phase 1 criteria, consent, adverse-action, audit, and AI-disclosure layer this workflow builds on.
- [Rent collection ledger](RENT_COLLECTION.md) — the other Phase 2 ledger, which deliberately contains no screening outcome.
- [Lease e-signature envelopes](E_SIGNATURE.md) — the adjacent evidence-and-audit pattern.
- [ADR 0001: Compliance guardrails](adr/0001-compliance-guardrails.md), [ADR 0007: Lease e-signature](adr/0007-lease-esignature.md), [ADR 0009: Rent collection ledger](adr/0009-rent-collection.md), and [ADR 0010: Screening decisions](adr/0010-screening-decisions.md).

The short version: **the platform computes an advisory worksheet; a human records the decision.** The worksheet never rejects anyone, never changes `Application.status`, and never sends a notice. The decision record is immutable, and a denial must cite at least one adverse reason produced by the published criteria.

---

## 1. What existed before, and why it was unsafe

The pre-T1.7 screening code at commit `2df01f80` had the tables and the vocabulary but not a defensible decision path.

| Legacy defect | What the code actually did | Why it was unsafe |
|---|---|---|
| Inverted rent-to-income test | `backend/src/services/screeningDecision.service.ts:136-146` read `maxRentToIncome`, read monthly income from the report, and tested `income >= 1000 * maxRentToIncome` at line 139. It never read the rent and never divided. | With `maxRentToIncome = 0.30`, the test was `income >= 300`: almost every applicant passed regardless of whether the rent was affordable. The field is a **maximum share of income**, not an income multiple. |
| Evictions named but not checked | `screeningDecision.service.ts:148-150` pushed the string `"eviction history reviewed against max <n>"` into a factors list. It never counted evictions or compared the count with `maxEvictions`. | A report with ten evictions and a maximum of zero produced the same output as a clean report. |
| Criminal history reduced to prose | `screeningDecision.service.ts:152-154` pushed the prose policy string. No structured review status, no individualized-assessment requirement. | A human could not tell from the record whether the policy was applied, ignored, or overridden. |
| Automatic rejection from a score | `screeningDecision.service.ts:156-157` returned `RECOMMENDED` only when `overallScore >= 2`, otherwise `REJECTED`, and derived an `APPROVED`/`DENIED` status from that 0–2 point tally built only from credit and income. The function was unrouted, so it never wrote either result. | Had it been wired up, a low score would have become an adverse decision without a human, a rationale, or the FCRA notice sequence. |
| The assessment was unrouted | At that commit, `grep` found `assessApplicant` only at its definition. No controller or route called it. | The only backend “screening logic” was dead code, while the live route still accepted manually supplied decisions. |
| Application status could be set to `REJECTED` with no decision | `backend/src/controllers/applicationController.ts:218-250` validated only that the requested status was a member of the `ApplicationStatus` enum, then wrote it. | An application could be marked rejected with no report, no criteria, no rationale, and no notice trail. |
| Pre-adverse notice did not require a denial | `backend/src/services/adverseAction.service.ts:30-67` created the notice from body fields. It did not load the report, compare the application or rental, or require a `REJECTED` decision. | A notice could exist without an adverse decision, and a notice could point at the wrong report or rental. |
| Hardcoded applicants in the dashboard | `dashboard/src/pages/TenantScreening.tsx:57-105` built `mockApplications` (John Smith, Sarah Johnson, Mike Davis) inside a `useEffect` with a one-second timeout. The route was `dashboard/src/App.tsx:199`. | The page looked like a screening queue while displaying invented people and scores. |
| Separate mock workflow service | `dashboard/src/services/screeningWorkflow.ts` generated a random credit score, mocked Checkr, mocked references, and computed a weighted risk score. | It was never connected to the API, reports, criteria, or decisions, and it reinforced the idea that screening is a score. |

Two documentation problems followed from this history. Before this change, an earlier revision of [COMPLIANCE_GUARDRAILS.md](COMPLIANCE_GUARDRAILS.md) said “no code path reads credit score, income, or evictions to produce a decision,” and its lifecycle step said report contents are not returned by any endpoint. Both were stale: the worksheet reads those facts, and `GET /api/screening/:applicationId` returns the stored report fields to an authorized operator. The Phase 1 guide has been corrected in the same change set; this guide remains the detailed reference for the screening workflow.

---

## 2. The current workflow

```text
publish criteria (inactive) ──▶ a different operator approves it
                                         │
                                         ▼
                              activate ──▶ application pins the active id
                                         │
                                         ▼
                              applicant consent (FCRA_SCREENING)
                                         │
                                         ▼
                              screening report (one per application)
                                         │
                                         ▼
                       server-built worksheet (advisory, reproducible)
                                         │
                                         ▼
                       human decision record (RECOMMENDED / REJECTED)
                                         │
                        ┌────────────────┴────────────────┐
                        ▼                                 ▼
              application status              a different operator reviews
              changed separately              the denial
                                                          │
                                                          ▼
                                              pre-adverse notice
                                              ──▶ adverse notice / rescission
```

The important separations:

1. **Criteria are versioned, approved, and pinned at application filing.** `POST /api/applications` copies the rental's active `ScreeningCriteria.id` into `Application.screeningCriteriaId` (`applicationController.ts:141-168`). A later policy version does not retroactively change the standard for that application. A version cannot be activated until a second operator approves it, and the author cannot approve their own version.
2. **A report is one row per application.** `ScreeningReport.applicationId` is unique (`schema.prisma:2828`), and the report stores the criteria id used when it was created: the application's pin, or the rental's active version for an application that predates pinning.
3. **The worksheet is recomputed server-side.** The decision endpoint does not trust a client-supplied evaluation. It loads the report and the report's criteria, calls `evaluateScreeningReport`, and only then validates the decision (`screeningDecision.service.ts:46-86`).
4. **The human decides.** No code path turns a worksheet `FAIL` or a low credit score into a `REJECTED` record.
5. **Status is a separate operator action.** A recorded decision does not mutate `Application.status`. The status guard only refuses an invalid status change; it never makes the change for the operator.
6. **Notices are separate records.** A denial is a prerequisite for a pre-adverse notice, not a substitute for one.
7. **A denial needs an independent reviewer before notice.** The operator who records `REJECTED` cannot review it, and the pre-adverse route refuses until a different operator has reviewed the denial.
8. **The second-person rules are workflow guards, not a role model.** They compare user ids. They do not prevent one ADMIN from holding every capability on different records, and they do not stop direct database writes.

### What the worksheet is not

- It is not a score, a rank, or a risk model. There is no weighted total (`screeningEvaluation.service.ts:3-14`).
- It is not an adverse-action engine. A `FAIL` produces `MANUAL_REVIEW`, never `REJECTED` (`:435-439`).
- It is not a legal conclusion. It compares reported facts with a written policy that a human authored.
- It is not a protected-class analysis. The platform does not collect protected-class data or infer it from proxies.

---

## 3. The worksheet: factors, statuses, and exact formulas

The worksheet is built by `evaluateScreeningReport` in `backend/src/services/screeningEvaluation.service.ts`. The evaluation version is `1.0.0` (`:16`). The decision record stores the worksheet the server computed when the decision was submitted; aggregate reports read that snapshot rather than recomputing today's rules (`screeningCase.service.ts:255-259`).

### 3.1 Inputs

| Input | Source | Notes |
|---|---|---|
| Rent | `Application.Rental.rent` | A missing or non-positive rent yields `UNKNOWN` for the rent factor. |
| Monthly income | `ScreeningReport.creditSummary` | Reads `monthlyIncome`, `monthly_income`, `incomeMonthly`, or `income`; an annual `annualIncome` is divided by 12 (`:146-157`). |
| Credit score | `ScreeningReport.score` | Only evaluated when the criteria has `minCreditScore`. |
| Eviction count | `creditSummary` count fields, or the length of `evictionRecords` | `countReportRecords` also understands `records`/`items`/`entries`/`results`, `count`/`total`/`recordCount`/`record_count`, `hasRecords: false`, and clear-status strings (`:124-141`). |
| Criminal-record count | Same approach against `criminalRecords` | An unreadable count is `null`, which is deliberately distinct from zero. |
| Employment / income verified | `creditSummary` flags or `verification` object (`:159-173`) | Used only when the criteria defines `incomeVerifiedBy`. |
| Criteria thresholds | Pinned `ScreeningCriteria` | `minCreditScore`, `maxRentToIncome`, `maxEvictions`, `criminalPolicy`, `incomeVerifiedBy`. |

### 3.2 Factor table

| Factor | When it is emitted | `PASS` | `FAIL` | `UNKNOWN` / `REVIEW` | Adverse reason code |
|---|---|---|---|---|---|
| `CREDIT_SCORE` | `criteria.minCreditScore` is set | `score >= minCreditScore` | `score < minCreditScore` | `UNKNOWN` if the report has no score | `CREDIT_SCORE_BELOW_MINIMUM` on fail |
| `RENT_TO_INCOME` | `criteria.maxRentToIncome` is set | `rent / monthlyIncome <= maxRentToIncome` (unrounded) | The unrounded ratio is greater than the maximum | `UNKNOWN` if rent or income is missing, zero, or otherwise unusable | `RENT_TO_INCOME_ABOVE_MAXIMUM` on fail |
| `EVICTIONS` | `criteria.maxEvictions` is set | `evictionCount <= maxEvictions` | `evictionCount > maxEvictions` | `UNKNOWN` if the count cannot be read | `EVICTIONS_EXCEED_MAXIMUM` on fail |
| `CRIMINAL_RECORD` | `criteria.criminalPolicy` is set **or** a criminal history is present | `0` records reported | **Never emitted** | `REVIEW` for one or more records; `UNKNOWN` if the count cannot be read | `CRIMINAL_RECORD_INDIVIDUAL_REVIEW` on review |
| `INCOME_VERIFICATION` | `criteria.incomeVerifiedBy` is set | Verification flag is true | Never | `REVIEW` when the flag is false; `UNKNOWN` when absent | `INCOME_NOT_VERIFIED` on review |

The factors are emitted in that order, and only when their trigger is present (`:204-419`). The current code never emits `NOT_APPLICABLE`; the status exists in the type and is filtered out of the recommendation calculation, but no factor is produced with it.

### 3.3 Rent-to-income: the corrected rule and a worked example

`maxRentToIncome` is a **maximum share of monthly income**, expressed as a decimal. `0.30` means “rent may be at most 30% of income.” It is not an income multiple, and it is not multiplied by 1000.

The calculation is:

```text
rawRatio     = rent / monthlyIncome
PASS         = rawRatio <= maxRentToIncome
displayRatio = round2(rawRatio)
```

Worked example with rent `$2,000` and a maximum share of `0.30`:

| Monthly income | Rent / income | Rounded | Result | Meaning |
|---|---:|---:|---|---|
| `$7,000` | `0.2857...` | `0.29` | `PASS` | 29% of income, at or below the 30% maximum. The factor detail reads “$2,000 rent / $7,000 monthly income = 0.29 (maximum 0.3).” |
| `$5,000` | `0.40` | `0.40` | `FAIL` | 40% of income, above the 30% maximum. |

For the same criteria, the implied rent ceilings are `$2,100` at `$7,000` income and `$1,500` at `$5,000` income. The old test, by contrast, asked whether `$7,000 >= 1000 * 0.30` (i.e. `$7,000 >= $300`), which is why it passed almost everyone.

Two implementation details matter:

- The comparison uses the **unrounded** ratio (`:269-273`). `observed` is rounded to two decimals for display (`:272`, `:280`), so a failing `0.3001` can display as `0.3`; when a failing ratio would round to the threshold, the detail shows four decimals (`:274-275`, `:287`). Trust the status and detail, not the displayed `observed`, when they disagree.
- A missing or non-positive rent produces `UNKNOWN` and pushes the recommendation to `MANUAL_REVIEW`. A missing, zero, or negative income is also `UNKNOWN`; the code does not divide by zero.

### 3.4 Criminal history: `REVIEW`, never `FAIL`

When the report contains one or more criminal records, the factor is `REVIEW`, with the detail: “N criminal record(s) reported. HUD guidance requires an individualized assessment; this factor never rejects automatically.” (`:363-372`). The adverse reason is `CRIMINAL_RECORD_INDIVIDUAL_REVIEW` (`:372-376`).

This is deliberate. The platform does not know the nature, recency, or relevance of the record, and it does not apply a criminal-history matrix. A human must conduct the HUD-style individualized assessment. If the human records `REJECTED`, the decision service additionally requires the `individualizedAssessment` text field to be non-empty.

If the report contains criminal data in a shape the counter cannot read, the count is `null`, the factor is `UNKNOWN`, and `criminalHistoryPresent` is still true when raw data is non-null (`:196-199`). That keeps the individualized-assessment requirement from disappearing merely because the payload is malformed.

### 3.5 Statuses

| Status | Meaning |
|---|---|
| `PASS` | The reported fact meets the written threshold. |
| `FAIL` | The reported fact does not meet the written threshold. This is a finding, not a rejection. |
| `REVIEW` | A human must look. Used for criminal records and failed income verification. |
| `UNKNOWN` | The source did not contain a usable value, or the count could not be read. “Unknown” is not zero and not a failure. |
| `NOT_APPLICABLE` | Defined but never emitted by this version. If it were emitted, it would be excluded from the recommendation. |

`UNKNOWN` is load-bearing. The worksheet does not guess a credit score, income, eviction count, or criminal count from an absent field. A missing fact forces `MANUAL_REVIEW` so that a human can obtain it or document why the decision proceeds without it.

### 3.6 Recommendations

The recommendation is computed from the factors, in this order (`:435-439`):

1. If no written criterion is present, return `NO_WRITTEN_CRITERIA`.
2. If no applicable factor was emitted, return `INSUFFICIENT_DATA`.
3. If any factor is `FAIL`, or any factor is `UNKNOWN` or `REVIEW`, return `MANUAL_REVIEW`.
4. Otherwise return `MEETS_CRITERIA`.

“Written criterion” means at least one of `minCreditScore`, `maxRentToIncome`, `maxEvictions`, `criminalPolicy`, `incomeVerifiedBy`, `petPolicy`, or `occupancyStandard` is set (`:421-429`). `petPolicy` and `occupancyStandard` count as written criteria but are not worksheet factors; a criteria version that sets only those two produces `INSUFFICIENT_DATA`.

`NO_WRITTEN_CRITERIA` is a hard stop at decision time: `createDecision` refuses with 409 before a record can be written (`screeningDecision.service.ts:88-93`). `MEETS_CRITERIA` is not an approval. It means the reported facts did not trigger a threshold; a human still records `RECOMMENDED` or `REJECTED`.

`adverseReasons` are deduplicated by code (`:441-449`). They become the decision's `reasonCodes` and, later, the pre-adverse notice's reason codes. The reason label and detail are stored in the evaluation snapshot, so a later label change does not rewrite history.

---

## 4. Decision workflow and guardrails

The decision endpoint is `POST /api/screening/:applicationId/decision`. The service loads the application's report, checks the report's criteria against the application's pinned criteria, recomputes the worksheet, and applies the following guards.

| Guard | HTTP | Where enforced | What the caller sees |
|---|---:|---|---|
| No screening report for the application | 409 | `screeningCase.service.ts:230-240` | “This application has no screening report. Record a screening report before deciding.” |
| Report has no criteria version | 409 | `screeningDecision.service.ts:63-67` | “This screening report is not attached to a written criteria version, so it cannot support a decision.” |
| Application pinned to a different criteria id than the report | 409 | `:69-77` | Criteria-mismatch message; the decision is refused. |
| Criteria version contains no written standard | 409 | `:88-93` | `NO_WRITTEN_CRITERIA`; no worksheet can be produced. |
| `REJECTED` with an empty or whitespace rationale | 400 | `:99-104` | A denial must explain itself. |
| `REJECTED` with no adverse reason from the worksheet | 409 | `:105-110` | “A denial must cite at least one published criterion that was not met or flagged for individual review.” |
| `REJECTED` when criminal history is present and no individualized assessment is supplied | 409 | `:111-116` | The HUD-style assessment is mandatory on this path. |
| `RECOMMENDED` while the worksheet says `MANUAL_REVIEW`, with no rationale | 400 | `:119-128` | An approval that overrides a manual-review flag must say why. |
| A second decision for the same report | 409 | `:156-161` (unique `screeningReportId`) | “A decision is already recorded for this screening report. Decision records are immutable.” |
| A body `decidedById` different from the JWT user | 400 | `screeningCase.controller.ts:79-84` | Identity cannot be spoofed in the body. |
| Unauthenticated request | 401 | `screeningCase.controller.ts:70-72` | Auth middleware and controller check. |
| Application not visible to the caller | 403 | `requireRentalAccess` | The caller does not operate the rental. |

What the guards **do not** do:

- They do not require the worksheet recommendation to match the human decision. A human may record `RECOMMENDED` despite a `FAIL` (with a rationale, because the worksheet is `MANUAL_REVIEW`), or `REJECTED` when the worksheet has an adverse reason.
- They do not validate the quality or truth of the rationale or the individualized assessment. They require non-empty text.
- They do not change `Application.status`.
- They do not send a notice.

### 4.1 Criteria approval before activation

A criteria version now moves through three states: written, approved, active.

1. `POST /api/compliance/screening-criteria` always creates an inactive, unapproved row. The controller refuses a body `isActive: true` with 400 and refuses any body `approvedById` with 400; `writtenById` is the session user.
2. `POST /api/compliance/screening-criteria/:id/approve` takes `{ rentalId }` and records the approver from the JWT. The service refuses self-approval with 403 (“A screening criteria version must be approved by a different operator than its author.”), refuses a second approval with 409, and stamps `approvedById` and `approvedAt` (`screeningCriteria.service.ts:89-160`).
3. `POST /api/compliance/screening-criteria/:id/activate` refuses an unapproved version with 409 and a self-approved row with 409, then deactivates the rental's other active rows and activates this one in a transaction (`:163-240`). The activation actor is recorded from the JWT.

Both approval and activation best-effort append an `AuditEntry` (`CRITERIA_APPROVED`, `CRITERIA_ACTIVATED`, `actionType: CRITERIA_GOVERNANCE`, `correlationId` = criteria id) and a `FairHousingAudit` row with the same action. As elsewhere, a failed audit write does not roll back the lifecycle change.

The gate is enforced in the service, not only in the dashboard. A caller who reaches the API directly gets the same 403/409. It is still not a role model: any operator with rental tenancy can be the second person, and a direct database update can bypass the service.

### 4.2 Second-person review of a denial

`POST /api/screening/:applicationId/decision/review` records an independent review of a `REJECTED` decision. The body is `{ reviewNote?: string }`; the reviewer comes from the JWT, and a body `reviewedById` naming another user is 400.

- **200:** `{ success: true, data: { decision, case } }`, with `reviewedById`, `reviewedAt`, `reviewNote`, and `ReviewedBy` on the decision.
- **400:** missing `applicationId`; a body `reviewedById` mismatch; a non-string `reviewNote`.
- **401:** no authenticated user.
- **403:** the application is outside the caller's rental scope, or the reviewer is the operator who recorded the denial (“A denial must be reviewed by a different operator than the one who made the decision.”).
- **404:** application, screening report, or recorded decision not found.
- **409:** the decision is not a denial (“Only a denial requires a second-person review.”) or it has already been reviewed.

Review does not edit the decision, its rationale, or `Application.status`. It stamps review fields on the immutable decision row and appends `SCREENING_DECISION_REVIEWED` to both audit stores (`actionType: SCREENING_DECISION_REVIEW`, `correlationId` = report id). The pre-adverse route refuses a denial that has not been reviewed, or was self-reviewed, with 409.

### Why a denial is constrained to adverse reasons

The “at least one adverse reason” rule ties a denial to a **published** criterion. It prevents an operator from denying an applicant who met every written standard, and it makes the reason codes on the notice reproducible from the worksheet. It does not prevent a policy that is itself unlawful or discriminatory; that is a counsel and policy-design question, not something this guard can settle.

---

## 5. API contract

All routes are under the `/api` prefix (`backend/src/routes/index.ts:73`). Screening routes are mounted at `/api/screening` (`:134`); compliance routes, including the aggregate report, at `/api/compliance` (`:131`). Every screening route requires a bearer JWT and `requireRentalAccess` (`backend/src/routes/screening.routes.ts:15-33`).

Success responses use `{ success: true, data: ... }`. Errors use `{ success: false, message: string }` with 400, 401, 403, 404, or 409 as appropriate.

| Method | Path | Success | Main failures | Tenancy |
|---|---|---|---|---|
| `GET` | `/api/screening?rentalId=` | 200, `{ items }` | 400 missing `rentalId`; 403; 404 | `rentalId` must resolve to a rental the caller operates |
| `GET` | `/api/screening/:applicationId` | 200, `ScreeningCaseFile` | 403; 404 | `applicationId` → `Application.rentalId` |
| `POST` | `/api/screening/:applicationId/decision` | 201, `{ decision, case }` | 400/401/403/404/409 | `applicationId` → `Application.rentalId`; actor from JWT |
| `POST` | `/api/screening/:applicationId/decision/review` | 200, `{ decision, case }` | 400/401/403/404/409 | `applicationId` → `Application.rentalId`; reviewer from JWT |
| `GET` | `/api/compliance/fair-housing-report?rentalId=&from=&to=` | 200, `FairHousingReport` | 400; 403; 404 | `rentalId` must resolve to a rental the caller operates |
| `POST` | `/api/background-checks` | 201, `{ screeningReportId, providers }` | 400; 401; 403; 404; 409; 502 | body `applicationId` → `Application.rentalId`; ADMIN or PROPERTY_MANAGER; FCRA consent required |

All six routes return 401 when the JWT is missing or invalid.

### 5.1 `GET /api/screening?rentalId=`

Returns the operator queue for one rental.

- **Auth/tenancy:** authenticated operator; ADMIN, the rental's manager, owner, or creator.
- **200:** `{ success: true, data: { items: ScreeningCaseSummary[] } }`
- **400:** `rentalId is required` when the query parameter is empty.
- **403:** the caller does not operate the rental.
- **404:** the rental does not exist.

`ScreeningCaseSummary` contains the application id and status, applied date, applicant name/email, criteria id/version/active flag, report id/provider/score/createdAt/criteriaVersion, decision id/decision/label/decidedAt/reasonCodes/evaluationVersion, notices (stage, occurredAt, disputeDeadlineAt, reasonCodes), `canDecide`, and `canReview`. `canDecide` is true only when a report exists and no decision exists (`screeningCase.service.ts:122`); `canReview` is true only for a `REJECTED` decision that has no `reviewedById` and no `reviewedAt`. Both are UI hints; the server re-checks everything.

### 5.2 `GET /api/screening/:applicationId`

Returns one case file and a live worksheet.

- **200:** `{ success: true, data: ScreeningCaseFile }`
- **403:** the application is outside the caller's rental scope.
- **404:** the application does not exist.
- **200 with `evaluationIssue`:** a legacy report has no criteria version; the case file is returned with `evaluation: null` and an explanatory `evaluationIssue`, and a decision cannot be recorded.

The case file includes:

- `application`: id, status, appliedDate, notes, applicant id/name/email, rental id/title/address/city/state/rent.
- `pinnedCriteria`: the application's pinned `ScreeningCriteria`, or null.
- `report`: provider, permissible purpose, score, score factors, credit summary, criminal records, eviction records, raw report URL, createdAt, criteria, consent. It is returned only to an operator who passes the application tenancy check; the provider response envelope is never returned.
- `decision`: the immutable decision record plus a display `label` and, when present, `reviewedById`, `reviewedAt`, `reviewNote`, and `ReviewedBy`, or null.
- `notices`: adverse-action notices, newest first.
- `evaluation`: the server-recomputed worksheet, or null.
- `evaluationIssue`: a string when the worksheet cannot be built.
- `evaluationVersion`: the current evaluation version.

The worksheet is recomputed on read, so an operator sees today's code applied to the stored facts. The **decision record**, not this live read, stores the snapshot that was actually relied on.

### 5.3 `POST /api/screening/:applicationId/decision`

Records the human decision.

Request body:

```json
{
  "decision": "REJECTED",
  "rationale": "Credit score 580 is below the published minimum of 620.",
  "individualizedAssessment": "The 2019 record is a single misdemeanor; considered nature, recency, and rehabilitative evidence.",
  "aiAssisted": false,
  "modelVersion": "n/a"
}
```

- `decision` is required and must be `RECOMMENDED` or `REJECTED` (case-insensitive at the controller boundary; stored uppercase).
- `rationale` is optional for `RECOMMENDED` unless the worksheet is `MANUAL_REVIEW`; required for `REJECTED`.
- `individualizedAssessment` is required for `REJECTED` when `criminalHistoryPresent` is true. It is stored even on approvals when supplied.
- `aiAssisted` is recorded only when true (`screeningCase.controller.ts:104`).
- `modelVersion` is an optional string.
- **Do not send `decidedById`.** It comes from the JWT. A body value that differs from the authenticated user is refused with 400.

Responses:

- **201:** `{ success: true, data: { decision: ScreeningDecisionRecord, case: ScreeningCaseFile } }`. If the case cannot be reloaded after the write, the decision is still returned and the reload failure is non-fatal (`screeningCase.controller.ts:111-119`).
- **400:** invalid decision value, body `decidedById` mismatch, non-string rationale/assessment, empty rationale for a denial, or missing rationale for a manual-review approval.
- **401:** no authenticated user.
- **403:** wrong rental scope.
- **404:** application or report not found.
- **409:** no report, no criteria, criteria mismatch, no written standard, no adverse reason, missing individualized assessment, or duplicate decision.

The legacy `POST /api/compliance/screening-decisions` and `GET /api/compliance/screening-decisions/:screeningReportId` still exist (`backend/src/routes/compliance.routes.ts:64-77`). They are report-id-scoped and the legacy controller catches every error and returns 400 (`backend/src/controllers/screeningDecision.controller.ts:5-25`), flattening 409s. New clients should use the application-scoped route. The old route is a compatibility surface, not a second decision path.

### 5.3.1 `POST /api/screening/:applicationId/decision/review`

Records the independent review that a denial needs before any pre-adverse notice. The rules and responses are in section 4.2. The review is stored on the same immutable decision row; the decision value, rationale, and `Application.status` are not changed. The service is `reviewDecision` (`screeningDecision.service.ts:242-352`) and the route is `screening.routes.ts:37`.

### 5.4 `GET /api/compliance/fair-housing-report?rentalId=&from=&to=`

Returns the aggregate audit for one rental.

- **200:** `{ success: true, data: FairHousingReport }`
- **400:** missing `rentalId`; `from`/`to` provided but not valid ISO dates; `from > to`.
- **403:** wrong rental scope.
- **404:** rental does not exist.

`from` and `to` are optional. If omitted, the period is “all time” and `period.from`/`period.to` are `null` (`screeningCase.service.ts:519-522`). The filter is inclusive and is applied to `decidedAt` for decisions, `appliedDate` for applications, `createdAt` for reports, and `occurredAt` for notices.

### 5.5 `POST /api/background-checks`

Pulls the consumer report and upserts the one `ScreeningReport` row for an application. This is the only route that creates a screening report; there is no endpoint that accepts a raw report body.

- **Auth/tenancy:** `authMiddleware.protect` plus `rbacMiddleware([ADMIN, PROPERTY_MANAGER])` plus `requireRentalAccess(rentalIdFromApplication)` (`backgroundCheckRoutes.ts:15-23`). A TENANT gets 403 at RBAC; an operator outside the application's rental gets 403 before any provider call.
- **Body:** `{ applicationId }`. Missing or empty → 400.
- **404:** the application does not exist.
- **403:** no `FCRA_SCREENING` consent row for the applicant; the provider is not called and no report row is written (`backgroundCheckController.ts:45-56`).
- **409:** a `ScreeningDecisionRecord` already exists for the application's report. Re-running the check would overwrite the evidence behind an immutable decision (`backgroundCheckController.ts:58-72`).
- **502:** the provider call throws; the response is a generic “Background check provider is unavailable” and never echoes provider details (`backgroundCheckController.ts:86-94`).
- **201:** `{ success: true, data: { screeningReportId, providers } }`. `providers` contains only each provider's `status` and `referenceId`, never the raw consumer-report payload (`backgroundCheckController.ts:96-104`, `:139-145`; test at `screening-enforcement.test.ts:338-367`).

The criteria used are the application's pinned `screeningCriteriaId`; if the application predates pinning, the route falls back to the rental's active criteria (`backgroundCheckController.ts:74-81`). The `create` branch stores that `criteriaId`. The `update` branch writes only `consentId` and `scoreFactors` (`:106-122`), so a second pull before a decision does not change the criteria version already stored on the report. This is the legacy-report attachment gap in section 12.

### 5.6 Tenancy and visibility

- `requireRentalAccess` admits ADMIN, the rental's `managerId`, `ownerId`, or `createdById` (`backend/src/middleware/complianceAccess.ts:60-67`).
- A missing rental id is 400; a null/unknown rental is 404; a rental the caller does not operate is 403.
- Application routes resolve `applicationId` to `Application.rentalId`; report routes resolve `screeningReportId` to `Report.Application.rentalId` (`:196-227`).
- The report-pull route (`POST /api/background-checks`) also resolves `applicationId` through `rentalIdFromApplication`, so a manager who does not operate the rental is refused before any provider call (`backgroundCheckRoutes.ts:6-22`; test at `screening-enforcement.test.ts:308-317`).
- There is **no public screening route**. Applicants read only their own adverse-action notices through `GET /api/compliance/adverse-action/application/:id`, which admits the applicant or an operator (`:242-280`). The screening queue, case file, worksheet, decision endpoint, and report pull are operator-only.

---

## 6. The decision record and audit trail

`ScreeningDecisionRecord` is one row per screening report (`schema.prisma:2848-2879`; `screeningReportId @unique` at `:2851`).

| Field | Meaning |
|---|---|
| `decision` | `RECOMMENDED` or `REJECTED`. |
| `criteriaId` | Copied from the report at decision time, not from today's active criteria. |
| `rationale` | Human explanation; required for denial and for manual-review approvals. |
| `individualizedAssessment` | HUD-style narrative; required for a denial with criminal history. |
| `aiAssisted`, `modelVersion` | Declared by the operator when AI decision support was used. |
| `decidedById`, `decidedAt` | From the JWT and server clock. |
| `evaluationVersion` | Version of the worksheet code that produced the snapshot. |
| `evaluation` | JSON snapshot of the worksheet computed when the decision was recorded. |
| `reasonCodes` | `evaluation.adverseReasons.map(r => r.code)`. |
| `reviewedById`, `reviewedAt` | The second operator who reviewed a denial and the server time. Null until reviewed; a recommended decision never carries them. |
| `reviewNote` | Optional reviewer note (trimmed). |

The service writes the snapshot, version, and reason codes in the same create as the decision (`screeningDecision.service.ts:132-155`). The unique constraint is the immutability guard: a second insert raises Prisma `P2002` and is mapped to 409. There is no update, delete, or upsert service or route for a decision; `grep` for `screeningDecisionRecord.update/delete/upsert` returns nothing.

### Audit rows

The write attempts two audit records after the decision:

| Store | Action | Key fields |
|---|---|---|
| `AuditEntry` | `SCREENING_DECISION_RECOMMENDED` or `SCREENING_DECISION_REJECTED` | `actionType: SCREENING_DECISION`, `entityType: ScreeningReport`, `entityId` = report id, `entitySubType: ScreeningDecisionRecord`, `correlationId` = report id, `complianceType: FAIR_HOUSING`; details include decision id, decision, rationale, criteria id/version, evaluation version, recommendation, reason codes, and whether an individualized assessment was required (`:166-203`). |
| `FairHousingAudit` | `SCREENING_DECISION_RECORDED` | application id, rental id, actor id, criteria id, decision id, metadata (decision, AI flag, model version, criteria version, evaluation version, recommendation, reason codes) (`:205-231`). |

A later denial review appends:

| Store | Action | Key fields |
|---|---|---|
| `AuditEntry` | `SCREENING_DECISION_REVIEWED` | `actionType: SCREENING_DECISION_REVIEW`, `entityType: ScreeningReport`, `entityId` and `correlationId` = report id, `entitySubType: ScreeningDecisionRecord`, `complianceType: FAIR_HOUSING`, `userId` = reviewer; details include decision id, application/rental ids, decider, reviewer, note, timestamp, and reason codes (`:300-330`). |
| `FairHousingAudit` | `SCREENING_DECISION_REVIEWED` | application id, rental id, actor id (reviewer), decision id, metadata with the same review facts (`:332-348`). |

Both audit writes are best-effort `try`/`catch` blocks. A failed audit does **not** roll back or fail the decision. That is a deliberate availability trade-off and a real evidence gap: the compliance log can be incomplete.

The `correlationId` means the report, decision, review, and later adverse notices can be read as one trail through the existing `GET /api/audit/correlation/:correlationId` surface. The decision's own audit row is not the same as the notice-stage audit rows. Criteria approval and activation now write both stores; criteria creation and application filing are still not covered by `FairHousingAudit` (see the Phase 1 guide's coverage table).

### Corrections

Because the record is immutable, a correction is a new record, not an edit. In practice the API does not currently offer a clean correction path:

- `ScreeningReport.applicationId` is unique, so there can be only one report per application.
- Re-running the background check on an application that already has a decision is refused with 409 (`backgroundCheckController.ts:58-72`).
- Creating a new application creates a new report but also a new applicant history, and is not a correction of the original.

An operator who discovers a wrong decision must therefore involve engineering and a new record design, or correct through a database migration after legal review. The UI presents an existing decision read-only.

---

## 7. Enforcement outside the decision endpoint

The decision endpoint is only one of the places the workflow is enforced. Two further points are application status changes and adverse-action notices; report ingestion has its own tenancy, consent, and decision lock in section 5.5.

### 7.1 Application status

On update, if the requested status is `REJECTED` and the application has a screening report, the controller loads the report's decision. If the decision is missing or is not `REJECTED`, the update is refused with 409: “Record a REJECTED screening decision for this application before changing its status.” (`applicationController.ts:253-262`).

This guard has two boundaries:

- It applies only to **updates**. Application creation now deletes any body `status` and writes `PENDING` explicitly (`applicationController.ts:153-168`), closing the old path that could seed an already-rejected application. Pre-existing rows created before that change are not repaired.
- If the application has **no report**, the guard does not fire and `REJECTED` is still writable. Rentals that do not screen are intentionally outside this workflow, but the status is then not evidence of any screening decision.

The guard is one-way. It does not require `APPROVED` to have a `RECOMMENDED` decision, and it does not force a status change when a decision is recorded.

### 7.2 Pre-adverse notice

`POST /api/compliance/adverse-action/pre-adverse` is now constrained (`adverseAction.service.ts:30-109`):

- It resolves the report and its application. A missing report is 404.
- The report's `Application.id` must match the requested application: 409.
- The requested `rentalId` must match the report's application's rental: 409.
- The report must have a `REJECTED` decision: otherwise 409, “A pre-adverse notice requires a recorded REJECTED screening decision for this report.”
- The denial must have been reviewed by a different operator: an unreviewed denial returns 409, “A denial must be reviewed by a second operator before an adverse-action notice can be issued.” A row whose `reviewedById` equals `decidedById` returns 409, “The denial was self-reviewed and cannot be used to issue an adverse-action notice.”
- The notice's `reasonCodes` are copied from the decision's `reasonCodes` (`:99`), not accepted from the request. The issuing user is taken from the JWT and recorded as the `PRE_ADVERSE_NOTICE_CREATED` audit actor; it cannot be supplied in the body.
- `disputeWindowDays` defaults to 5 and must be an integer from 1 to 30 (`:71-82`).
- The notice is created at stage `PRE_ADVERSE`; the audit row is best-effort.

The notice still stores the CRA name/address/phone and the report-copy URL supplied by the caller. The platform does not verify those values and does not send the notice. Advancing to `ADVERSE` requires the notice's dispute deadline to have passed when a deadline exists, and re-checks the CRA fields (`:149-169`). Rescission is allowed from `PRE_ADVERSE` or `ADVERSE`; an already rescinded notice is 400.

### 7.3 Notice visibility and tenant scoping

Applicants can read notices only for their own application; operators can read notices for rentals they operate (`complianceAccess.ts:242-280`). The pre-adverse route itself is operator-only. There is no notification, email, SMS, in-app message, or delivery receipt. “Issuing” a notice means writing a row.

---

## 8. FCRA and HUD boundaries

This is an implementation description, not a legal opinion.

### FCRA

- **Permissible purpose and consent.** Report ingestion requires an `FCRA_SCREENING` consent row for the applicant (`backgroundCheckController.ts:45-56`). The report is stamped `permissiblePurpose: "TENANT_SCREENING"`. The platform does not verify that the consent is informed, that the purpose is lawful in the applicant's jurisdiction, or that the consumer reporting agency is permissible.
- **Pre-adverse notice.** The workflow supports a `PRE_ADVERSE` stage with a dispute deadline. The default is 5 days; the allowed range is 1–30. This is a configurable window, not a legal determination of “reasonable.”
- **Adverse notice.** `ADVERSE` is refused while `disputeDeadlineAt` is in the future; a null deadline (possible on a legacy row) is not blocked by this check. The platform records the stage and CRA fields but does not generate the FCRA summary of rights, does not attach the report, does not deliver anything, and does not track whether the applicant received it.
- **Disputes.** The record has a deadline and a stage, but no dispute intake, no status, no evidence log, and no automatic hold. An operator advances or rescinds manually.
- **Record retention.** The schema keeps the report, decision, notices, and audit rows; no retention schedule or deletion job is implemented for this workflow.

### HUD and criminal history

The platform treats a criminal record as `REVIEW`, never `FAIL`, and requires an individualized-assessment narrative on a denial. It does not implement the substantive HUD analysis: it does not know the nature of the offense, the time since conviction, evidence of rehabilitation, the tenant's history since the offense, or the relevance to the property. Those are human judgments, and the free-text field can be empty of real analysis while still passing the presence check.

The criminal policy is a prose string on `ScreeningCriteria`. The platform does not parse it, validate it, or test whether it is consistent with HUD guidance. A policy that says “no criminal history ever” can be stored and applied; the worksheet will still send the record to review, but a human can still deny with a rationale and an assessment.

### Protected-class data

The platform does not collect race, ethnicity, national origin, sex, religion, disability, familial status, or other protected-class data, and it does not infer them. That is deliberate and it also means the aggregate report cannot test for disparate impact. The absence of a field is not proof of absence of discrimination; it only means this tool has no protected-class outcome variable.

### AI decision support

`aiAssisted` and `modelVersion` are declarations. The platform does not call a model, does not validate the version, and does not store prompts or outputs. If an operator used a model outside the platform, the checkbox is the only record of it.

---

## 9. The fair-housing aggregate report

`GET /api/compliance/fair-housing-report` is an audit of **how the written criteria were applied**. It is not a disparate-impact test, a scorecard, or a legal conclusion. The service header says this explicitly (`screeningCase.service.ts:9-19`), and the first warning repeats it in every response.

### 9.1 What it counts

| Section | Counts | Denominator / period |
|---|---|---|
| `totals` | applications, screening reports, decisions, approved, denied, denialRate, decisionsWithoutEvaluation, pre-adverse/adverse/rescinded notices, and three FCRA follow-through counters | Decisions are filtered by `decidedAt`; applications by `appliedDate`; reports by `createdAt`; notices by `occurredAt`. `denialRate = denied / decisions`. |
| `byCriteria` | decisions, approved, denied, denialRate per criteria id/version | Decisions grouped by the decision's pinned `criteriaId`; “unversioned” group for null. |
| `byFactor` | evaluated, passed, failed, review, unknown, deniedAfterFail, deniedAfterReview, failureRate, denialRateAfterFail, denialRateAfterReview | Reads the **stored evaluation snapshot** on each decision. A decision without an evaluation is counted in totals but excluded from factor rows. |
| `byReason` | decisions, denials, shareOfDenials per reason code | Counts every stored `reasonCodes` entry (`decisions`) and the denied subset (`denials`); sorted by denials, then code. Labels are looked up from stored evaluation reasons or the code itself. |

Rates are returned as decimals to three places (`:39-40`); the UI renders them as percentages. A zero denominator returns `null`, not `0`.

The report is built from stored snapshots rather than recomputing historical decisions with the current evaluation version. That is what makes the worksheet snapshot behind each decision auditable. It also means a decision recorded before the snapshot fields existed cannot be retroactively reconstructed; it appears in totals but not in `byFactor` (`:371-372`).

### 9.2 Minimum cohort

`MINIMUM_FAIR_HOUSING_COHORT` is 5 (`screeningEvaluation.service.ts:17`). It is a **warning threshold**, not a suppression rule. The report still computes and displays rates when there are fewer than five decisions, and the response includes a warning. Five is not a statistical power calculation.

### 9.3 Every warning and what it means

| Warning (paraphrased from the response) | When it appears | What it means, and its limit |
|---|---|---|
| “This report does not collect or infer protected-class data. It cannot establish disparate impact and is not a legal conclusion...” | Always | The report has no protected-class outcome variable. It cannot show discriminatory effect, and it should not be presented as proof of compliance. |
| “Only N decision(s) fall in this period. Below 5, rates are unstable and should not be compared.” | `decisions.length < 5` | Small denominators. A single decision can swing a rate by 20–100 points. The report does not suppress the numbers despite the warning. |
| “N decision(s) predate the evaluation snapshot and are counted in totals but not in the factor breakdown.” | Any decision whose `evaluation.factors` is not an array | Older or manually inserted rows lack a snapshot. They remain in totals and criteria totals, and contribute to reason totals only when `reasonCodes` were stored, but they cannot contribute factor statuses. |
| “N denied application(s) have no pre-adverse notice on file. FCRA §615(a) requires one before the adverse action.” | A denied report has no `PRE_ADVERSE`-stage notice (`screeningCase.service.ts:422-427`) | This checks for the stage, not for delivery. An `ADVERSE`-only report is counted here, and so is a report with no notices. It is not a complete FCRA audit. |
| “N denied application(s) have a pre-adverse notice still inside its dispute window.” | The report has a `PRE_ADVERSE` notice, no `ADVERSE` or `RESCINDED` notice, and at least one such notice has a non-null `disputeDeadlineAt` later than the request time (`screeningCase.service.ts:429-443`) | The counter is a snapshot at request time. A notice with a null deadline or a deadline that has already passed is not “open”; it falls into the next row. |
| “N denied application(s) have neither a final adverse notice nor a rescission on file.” | The report has no `ADVERSE` or `RESCINDED` notice and no `PRE_ADVERSE` notice with a future non-null deadline (`screeningCase.service.ts:429-443`) | This includes a denial with no notices and one whose pre-adverse window closed without a final notice or rescission. It is a notice-integrity signal. |

Additional counting caveats:

- Notice counts are **current-stage counts in the period**, not event counts. A notice advanced from `PRE_ADVERSE` to `ADVERSE` contributes to `adverseNotices`, not to `preAdverseNotices`, even though the pre-adverse stage happened.
- `deniedWithoutPreAdverseNotice`, `deniedWithOpenDisputeWindow`, and `deniedWithoutFinalNotice` are computed per denied report, not per notice.
- The counters are not mutually exclusive. A denial with **no notices** is counted in both `deniedWithoutPreAdverseNotice` and `deniedWithoutFinalNotice`; the first asks whether the pre-adverse step happened, the second whether the sequence reached a final notice or rescission. `deniedWithOpenDisputeWindow` and `deniedWithoutFinalNotice` are alternatives for a given report.
- `byFactor` includes `UNKNOWN` in `evaluated`; a high unknown count is a data-quality signal, not a pass.
- Reason codes come from the decision snapshot, not from the notice. If a notice was created before the decision guard existed, its codes may differ.

### 9.4 How to read it

The report can answer:

- How many applications, reports, and decisions were in scope?
- Which criteria versions were used, and what share of decisions under each was a denial?
- Which worksheet factors were marked `FAIL`, `REVIEW`, or `UNKNOWN`, and how often did a denial follow?
- Which adverse reason codes were cited, and what share of denials cited each?
- How many denials lack a pre-adverse notice, a final notice, or a rescission?

It cannot answer:

- Whether the criteria had a disparate impact on a protected class. There is no protected-class data.
- Whether a denial was correct, lawful, or nondiscriminatory.
- Whether the rates are statistically significant. The minimum cohort is a usability warning, not a test.
- Whether a notice was delivered or received. The platform has no delivery record.
- What happened to applications that never got a report or a decision. They are counted in totals but are not in the decision denominators.

Do not use this report as a defense exhibit, a fair-housing certification, or a substitute for a statistician or counsel.

---

## 10. Operator UI

The screening operator surfaces are in the dashboard.

### 10.1 Compliance page

`/compliance` now has a **Screening decisions** tab as its first tab, before **Screening criteria** (`dashboard/src/pages/Compliance/CompliancePage.tsx:136-151`). It is rental-scoped: the page's rental selector supplies the `rentalId`, and the panel remounts when the rental changes. The **Screening criteria** tab creates every new version inactive and unapproved, shows an Approval column, offers **Approve** only to an operator other than the author, and offers **Activate** only after approval (`ScreeningCriteriaPanel.tsx`).

`ScreeningCasePanel` (`dashboard/src/pages/Compliance/ScreeningCasePanel.tsx`) has two internal tabs:

1. **Case review** — a queue table (applicant, application status, applied date, criteria version, report score/provider, decision label or “Awaiting decision”, notice count) and, when a row is opened, the case header, pinned criteria, report summary (including consent and record counts), the worksheet factor table, recommendation chip, missing-facts alert, adverse reasons, and the decision form. An existing decision is shown read-only with rationale, assessment, reason codes, and actor. The form's approval option is labelled “Approve (recommended)”; the denial option is “Deny (adverse action)”. A note states that recording a recommendation does not change the application status. A `REJECTED` decision then shows a **Second-person review** block: if unreviewed, the decider sees that another operator must act, while a different operator gets a note field and **Review denial**; if reviewed, the block shows the reviewer, timestamp, and note.
2. **Fair-housing report** — an explicit **Run report** action, optional UTC from/to date fields, totals cards, notice-integrity counts, by-factor/by-criteria/by-reason tables, methodology and warning alerts. When no period is entered, the UI says “All time.” The selected end date is converted to end-of-day UTC so the day is included.

The panel disables submission for the conditions it can determine from the loaded case (no report, no criteria attached to the report, pinned/report criteria mismatch, a denial with no worksheet adverse reason, missing rationale, or missing individualized assessment). The server remains the authority for `NO_WRITTEN_CRITERIA` and any other guardrail; a 403/404/409 is rendered inline rather than thrown.

### 10.2 Tenant screening route

The old `/tenant-screening` page was a hardcoded mock. In the shipped UI it is replaced by a rental selector plus the same `ScreeningCasePanel`, under the existing route `/tenant-screening` (`dashboard/src/App.tsx:199`). The navigation label stays in Tenant Management. This page is a convenience entry point, not a second implementation: it calls the same API and renders the same panel.

### 10.3 What is not in the UI

- No applicant-facing screening page. Applicants see adverse-action notices only through the compliance applicant route, if the surrounding UI surfaces it.
- No report upload, provider console, or raw-payload viewer beyond the fields returned by the case file.
- No correction, supersede, or void action for a decision.
- No role editor for who may approve or review; the rule is “a different operator with rental access,” not a named compliance role.
- No notice delivery or tracking screen beyond the notice rows.

---

## 11. Tests and what they cover

The backend workflow suite is `backend/src/__tests__/screening-workflow.test.ts`. It contains 27 `it()` blocks in five groups:

- **Worksheet** (7): clean applicant and version snapshot; rent as a share of income rather than the inverse; criminal history always `REVIEW`, never `FAIL`; missing facts become `UNKNOWN`; zero income is `UNKNOWN` rather than a division by zero; the unrounded ratio is used so `0.3001` fails at a `0.30` maximum; `NO_WRITTEN_CRITERIA` when no standard is set.
- **Decision guardrails** (6): no written criteria 409; criteria-version mismatch 409; rationale required 400; individualized assessment required 409; denial records criteria/reason codes/snapshot and leaves `Application.status` `PENDING`; duplicate 409.
- **Status and notice enforcement** (5): status `REJECTED` refused before a denial and allowed after; pre-adverse refused without a denial; reason codes copied; dispute window already closed refused.
- **Separation of duties** (3): self-approval refused, unapproved activation 409, approval by a second operator, duplicate approval 409, activation 200; self-review 403, pre-adverse blocked until review, reviewer review 200, duplicate review 409, notice 201 with the reviewer on the audit row; a recommended decision cannot be “reviewed.”
- **Case file and aggregate** (6): queue and live worksheet; case file refused to a non-operator; authentication and cross-rental refusal; aggregate refused to an outsider; aggregate by factor/reason with `protectedClassData: 'NOT_COLLECTED'` and the “Below 5” warning; invalid period 400.

`backend/src/__tests__/screening-enforcement.test.ts` is the ingestion and creation-contract suite (13 `it()` blocks). It covers the application-creation guard: no criteria at all leaves the application unscreened, criteria-with-none-active is 409, a body `status` is ignored so the row is `PENDING`, and the active criteria id is pinned. It also covers report-pull governance: anonymous 401, TENANT 403, a manager outside the rental 403 with no provider call, unknown application 404, missing FCRA consent 403 with no provider call and no report row, 201 with no raw provider payload, pinned criteria plus a 409 on re-pull after a decision, a legacy report gaining the pinned criteria on refresh before any decision, and 502 without provider details.

The dashboard has `dashboard/src/services/screeningService.test.ts` (12 tests) for the API wrapper: queue/case URL building, decision payload construction with no `decidedById`, review payload construction with no `reviewedById`, `{success,data}` unwrapping, and classification of 409/403/404/network/unsuccessful-envelope failures. `dashboard/src/pages/Compliance/ScreeningCasePanel.test.tsx` (3 tests) covers the queue rendering, opening a case to the pinned criteria/report/worksheet and approved-submit state, and denial-field enforcement plus a 409 guardrail message. This guide does not claim a test run; the lead's integration run is the source of pass/fail.

What the tests do not cover: a live consumer reporting agency, real report payloads, notice delivery, retention, statistical validity, or a role model for approvers and reviewers. The separation tests prove the id comparisons, not that an organization staffs two people. No test asserts a provider integration because none exists.

---

## 12. Limits and gaps

These are known and intentional unless marked otherwise.

1. **No real bureau integration.** `backgroundCheck.service.ts` still hardcodes TransUnion and Experian endpoints (`:31`, `:41`), and the background-check controller stores only a provider status and reference id. There is no supported CRA payload mapping or live bureau connection, so the report row cannot be treated as bureau data.
2. **No protected-class collection or inference.** The aggregate report cannot test disparate impact, and the platform does not attempt to infer protected class from names, addresses, or proxies. Do not add such inference without counsel and a separate design.
3. **Criminal policy is prose and human judgment.** The platform does not parse the policy, apply a matrix, or validate the individualized assessment. A denial can pass the text check with a conclusory sentence.
4. **No adverse-action delivery or notification.** Notices are rows. There is no email, SMS, push, letter generation, FCRA summary of rights, report copy attachment, or delivery receipt. The applicant-facing route exists for reading, but no delivery workflow uses it.
5. **Decision immutability has no correction path.** A wrong decision cannot be edited or superseded. A new report for the same application is blocked after a decision, and `ScreeningReport.applicationId` is unique. Any correction must therefore be modeled as a new record (for example a superseding decision with its own audit trail); that design does not exist and would need a reviewed migration.
6. **A legacy report can be repaired only before a decision and only if criteria exist.** `GET /api/screening/:applicationId` returns `evaluationIssue` and the decision endpoint returns 409 when no criteria can be resolved. Re-running `POST /api/background-checks` now attaches the application's pinned criteria (or the active criteria when the application predates pinning) to an existing report whose `criteriaId` is null (`backgroundCheckController.ts:106-126`). If the rental has no criteria at all, the report stays unpinnable and must be repaired through data or a new criteria version.
7. **No automated status change.** The worksheet and decision leave `Application.status` untouched. The status guard only refuses an invalid update; it does not make a valid one.
8. **The status guard is update-only and report-dependent.** Creation forces `PENDING` and ignores a body `status` (`applicationController.ts:153-168`), so the old creation bypass is closed. The guard still does not fire on updates to an application with no report, and it does not repair rows created before the change.
9. **The aggregate is not a statistical test.** Minimum cohort 5 is a warning, not power. The FCRA follow-through counters have the narrow-definition and deadline caveats in section 9.3. The “open dispute window” counter requires a non-null `disputeDeadlineAt` still in the future; a past or null deadline falls into `deniedWithoutFinalNotice`.
10. **Audit writes are best-effort.** A decision can exist without its `AuditEntry` or `FairHousingAudit` row if the audit write throws. The business write is not rolled back.
11. **Second-person control is a workflow rule, not a role model.** A criteria version cannot be activated without approval by a different operator, and a denial cannot produce a pre-adverse notice without review by a different operator. But the check compares user ids only. Any operator with rental tenancy can be the second person (including another ADMIN), the same person can approve one record and decide another, and direct Prisma writes bypass the services. Criteria creation is not audited; approval and activation are. There is no named compliance role, no four-eyes rule on notice advancement, and no report of who approved whom.
12. **Second-person review covers denials only.** A recommended decision is not reviewed, and neither is a rescission. The review is a timestamp and optional note; it does not capture what evidence the reviewer examined beyond that text.
13. **No retention or deletion schedule for screening data.** Reports, decisions, notices, and audit rows persist. The Phase 1 retention layer does not schedule this workflow.
14. **Two decision entry points remain.** `/api/compliance/screening-decisions` takes a screening-report id, while `/api/screening/:applicationId/decision` takes an application id. They share the same service and preserve 400/404/409, but two contracts can drift and clients must choose one deliberately.
15. **Display rounding can make a failure look like a pass.** The decision uses the unrounded ratio, but `observed` is rounded to two decimals. A failing `0.3001` can show `observed: 0.3` with `status: "FAIL"`; read the detail (which keeps four decimals in that case) or the status.
16. **`NOT_APPLICABLE` is dead.** The status is defined and filtered but never emitted. Criteria that set only `petPolicy` or `occupancyStandard` produce `INSUFFICIENT_DATA`, not a factor.
17. **No applicant UI and no report-copy workflow.** The applicant cannot request or view the report through this surface; the CRA fields and report URL on a notice are caller-supplied.
18. **No AI governance.** `aiAssisted` and `modelVersion` are self-declared; there is no model inventory, prompt log, or output review.

---

## 13. Questions for counsel

These are open questions, not conclusions. They should be answered before the workflow is marketed as compliant or used in a jurisdiction with additional rules.

1. **Permissible purpose and consent.** Is the current `FCRA_SCREENING` consent capture sufficient for every jurisdiction and applicant type? Does the platform need a separate authorization for the report, a copy of the report, or a disclosure timing rule? What evidence must be retained?
2. **Adverse-action timing and content.** Is a default 5-day dispute window defensible, or must it be longer? What must the pre-adverse notice contain (report copy, summary of rights, CRA contact, dispute instructions)? Does the final notice need a separate content and delivery standard? Is a row-only “notice” sufficient if the applicant never receives it?
3. **HUD criminal-history analysis.** Does the current `REVIEW` + free-text assessment satisfy the current HUD guidance? What factors must the assessment document, and how should the platform constrain a policy that is effectively a blanket ban? Does the platform need to record the offense, date, and relevance separately rather than in prose?
4. **Record retention.** How long must reports, decisions, notices, and audit rows be retained? What must be deleted or anonymized, and on what trigger? Does the immutable decision record conflict with a deletion obligation?
5. **State and local screening rules.** Which jurisdictions require specific notices, fee disclosures, applicant-copy rights, or restrictions on credit, criminal, eviction, or income criteria? Does the platform need a jurisdiction gate before a report can be run?
6. **Aggregate reports and discoverability.** If the fair-housing report is generated, is it a discoverable compliance record? Does its existence create an obligation to act on a warning? Should the report be privileged, access-controlled, or retention-limited? Does the “not a disparate-impact test” disclaimer help or hurt?
7. **Protected-class analysis.** If the business wants a disparate-impact review, who supplies the protected-class data, under what legal basis, and with what statistician? Should that analysis live outside this platform entirely?
8. **Immutable decisions and corrections.** What is the legally correct way to correct a decision recorded in error: a new decision record with a supersede link, a new application, or a migration? Does the current “no correction path” create a risk of leaving a known error in place?
9. **AI assistance.** If an operator uses an external model, what disclosure, validation, and record-keeping is required? Is the current boolean flag enough?
10. **Role separation.** The platform now refuses self-approval of criteria and self-review of a denial. Is that the separation a regulator or auditor expects, or must the approver/reviewer hold a named compliance role independent of property operations? Should the same person be allowed to decide one application and review another?

---

## 14. Related surfaces

- Criteria authoring, consent, and the original adverse-action stages: [COMPLIANCE_GUARDRAILS.md](COMPLIANCE_GUARDRAILS.md).
- Rent ledger, which explicitly excludes screening outcomes: [RENT_COLLECTION.md](RENT_COLLECTION.md) (`:421`) and [ADR 0009](adr/0009-rent-collection.md).
- E-signature evidence pattern: [E_SIGNATURE.md](E_SIGNATURE.md) and [ADR 0007](adr/0007-lease-esignature.md).
- Decision-record rationale: [ADR 0010](adr/0010-screening-decisions.md); original guardrail rationale: [ADR 0001](adr/0001-compliance-guardrails.md).
