# Compliance guardrails: operator guide

This covers the Phase 1 guardrail layer: screening criteria, screening reports and decisions, FCRA adverse-action notices, the fair-housing audit trail, listing-copy scans, and the AI disclosure ledger. Every statement here is derived from the code named in each section; where the code and the design brief disagree, the code is described and the difference is noted where it matters.

Base paths: `/api/compliance` (`backend/src/routes/compliance.routes.ts`) and `/api/ai` (`backend/src/routes/aiDisclosure.routes.ts`), plus two gates elsewhere: `POST /api/applications` and `POST /api/background-checks`.

## 1. What this layer guarantees, and what it does not

Screening policy is versioned and pinned: each `ScreeningCriteria` row is one `(rentalId, version)` pair, publishing a new active version deactivates the previous one before inserting (`screeningCriteria.service.ts:19-24`), and an application filed at a rental that has criteria is stamped at creation with the id of the active row (`applicationController.ts:141-159`), so a later version cannot retroactively change the standard applied to that applicant. A screening report is one row per application (`ScreeningReport.applicationId @unique`) and is written only by the background-check endpoint, and only after an `FCRA_SCREENING` consent row exists. A decision is one row per report; a `REJECTED` decision cannot be stored without a non-empty rationale (`screeningDecision.service.ts`), and the write emits an `AuditEntry` with `complianceType: FAIR_HOUSING`. Adverse action is staged (`PRE_ADVERSE` to `ADVERSE` to `RESCINDED`) and cannot be advanced from any other stage. Listing copy can be scanned against a rule set whose version is stamped into every scan result. Every AI response the disclosure middleware wraps gets a persisted `AIDisclosure` row, an id returned in a header, and an `aiDisclosure` object in the body.

It does not decide anything: it will store a policy that is unlawful, an insufficient criminal-history policy, or a criterion with a disparate impact, and it will not warn you. It does not score, rank, or recommend applicants, and it does not compare a report against the pinned criteria: no code path reads credit score, income, or evictions to produce a decision. The author of a policy or a decision is taken from the authenticated session: a body `writtenById` or `decidedById` naming another user is refused with 400. Every `/api/compliance` route resolves the rental the record belongs to and admits only ADMIN, that rental's manager, its owner, or its creator (`backend/src/middleware/complianceAccess.ts`); an applicant may additionally read the adverse-action notices filed against their own application, and nothing else. It does not gate AI output on acknowledgment, and it does not notify applicants when a stage changes. The CRA calls it triggers point at placeholder URLs, so no real screening data is retrieved today.

## 2. Decision lifecycle

Steps 1-4 precede any decision. Steps 5-7 apply only to an adverse outcome; a `RECOMMENDED` decision stops at step 4.

1. **Publish criteria.** `POST /api/compliance/screening-criteria` with `isActive: true`. Creating a version with `isActive: true` first flips every other active row for that rental to false, then inserts. `writtenById` is the session user, and a body value naming someone else is refused. `approvedById` and `effectiveFrom` are optional body fields the controller forwards. An existing version is re-published with `POST /api/compliance/screening-criteria/:id/activate`, which calls `activateCriteria()`; `approveCriteria()` still has no route, so approval is recorded only as an `approvedById` value at creation.
2. **Application filed, criteria version pinned.** `POST /api/applications`. The controller reads the active criteria for that rental and copies its id into `Application.screeningCriteriaId`. If the rental has at least one criteria row but none is active, the request is refused with 409 rather than filed unscreened. If the rental has no criteria at all, the application is accepted with `screeningCriteriaId: null` and is never screened by this layer.
3. **Screening report recorded.** `POST /api/background-checks` (ADMIN or PROPERTY_MANAGER only). Requires an `Application` id, an applicant consent row of type `FCRA_SCREENING`, and an available provider. Writes or updates the single `ScreeningReport` for that application with `criteriaId` set to the rental's active criteria, `consentId`, `provider: "TRANSUNION+EXPERIAN"`, and `permissiblePurpose: "TENANT_SCREENING"`. The response returns provider status and reference ids only; report contents are not returned by any endpoint. This is the only production writer of `ScreeningReport`.
4. **Decision with rationale.** `POST /api/compliance/screening-decisions`. `decision` is `RECOMMENDED` or `REJECTED`; `REJECTED` requires `rationale` to be non-empty after trimming. One decision per screening report (unique). The write copies `criteriaId` from the screening report, takes `decidedById` from the session, and adds an audit row `SCREENING_DECISION_<decision>` on entity type `ScreeningReport` with `actionType: SCREENING_DECISION` and `correlationId` set to the screening report id, so report, decision and any adverse notice read as one trail through `GET /api/audit/correlation/:correlationId`.
5. **Pre-adverse notice.** `POST /api/compliance/adverse-action/pre-adverse`. All ten notice fields are required in the body; the row is created at stage `PRE_ADVERSE` with `disputeDeadlineAt` set to now plus `disputeWindowDays` (default 5, `adverseAction.service.ts`). Writes an `AuditEntry` action `PRE_ADVERSE_NOTICE_CREATED` with `complianceType: FCRA`.
6. **Adverse notice.** `POST /api/compliance/adverse-action/:id/advance`. Moves `PRE_ADVERSE` to `ADVERSE` only after `disputeDeadlineAt` has passed; while the window is open the request is refused with 409 `"The dispute window has not closed yet"` and the stage is left untouched. It re-checks five of the notice fields and the current stage, and `occurredAt` is not rewritten. It appends an `AuditEntry` (`actionType: ADVERSE_ACTION`, `correlationId` set to the screening report id, or the notice id when the notice has no report, severity `WARNING`) and a `FairHousingAudit` row `ADVERSE_ACTION_ISSUED`, in independent `try`/`catch` blocks so an audit failure cannot silently succeed a stage change it failed to record (it is logged).
7. **Rescind.** `POST /api/compliance/adverse-action/:id/rescind`. Allowed from `PRE_ADVERSE` or `ADVERSE`; a notice already `RESCINDED` is refused with 400. The optional `reason` is written into the audit detail, and the call appends `ADVERSE_ACTION_RESCIND` to `AuditEntry` plus `ADVERSE_ACTION_RESCINDED` to `FairHousingAudit`.

### Where each step is recorded

| Step | Table | Key fields | Written by |
|---|---|---|---|
| 1. Criteria published | `ScreeningCriteria` | `rentalId`, `version`, `isActive`, `writtenById` | criteria controller |
| 2. Application filed | `Application` | `screeningCriteriaId` (pinned), `applicantId` | application controller |
| 3. Report recorded | `ScreeningReport` | `applicationId` (unique), `criteriaId`, `consentId` | background-check controller |
| 4. Decision | `ScreeningDecisionRecord` | `screeningReportId` (unique), `decision`, `rationale`, `criteriaId`, `decidedById` | decision controller |
| 4a. Decision audit | `AuditEntry` | `action: SCREENING_DECISION_*`, `entityType: ScreeningReport`, `correlationId` = report id | decision service |
| 5. Pre-adverse | `AdverseActionNotice` + `AuditEntry` | `stage`, `disputeDeadlineAt`, `cra*`, `*Url` | adverse-action service |
| 6-7. Advance, rescind | `AdverseActionNotice` + `AuditEntry` + `FairHousingAudit` | `stage`, `occurredAt`; `actionType: ADVERSE_ACTION`; `action: ADVERSE_ACTION_ISSUED` / `ADVERSE_ACTION_RESCINDED` | adverse-action service |
| 4-7. Every stage change | `FairHousingAudit` | `action`, `applicationId`, `rentalId`, `actorId`, `criteriaId`, `decisionId`, `metadata` | decision service (`SCREENING_DECISION_RECORDED`), adverse-action service |

`ScreeningDecisionRecord.criteriaId` is copied from `ScreeningReport.criteriaId` when the decision is created, so the version that judged the applicant is readable from the decision row itself; the report row remains the join point for the underlying data. If the report predates any criteria, the copy is null and nothing pins it.

## 3. Endpoint reference

"JWT" means `Authorization: Bearer <token>` through `authMiddleware.protect`; "tenancy" means `requireRentalAccess(...)` resolved the record's rental and matched ADMIN, its manager, owner, or creator, answering 400 when the request carries no identifier, 404 when the identifier names a row that is gone, and 403 otherwise. Under `/api/compliance` every route below is `JWT + tenancy` unless the row says otherwise; the three GDPR data-subject routes are unchanged (self or ADMIN/PROPERTY_MANAGER). Under `/api/ai` the disclosure routes are `JWT` plus a person scope: a non-admin reads only rows addressed to them (a foreign `shownToUserId`/`userId` is ignored, and another user's disclosure id answers 403), while ADMIN reads across users. `POST /api/background-checks` is ADMIN or PROPERTY_MANAGER. Actor identities are never taken from the body.

Envelopes: compliance and AI routes return `{success: true, data}` or `{success: false, message}`; list endpoints add `pagination: {total, limit, offset}` on the AI side. `POST /api/applications` returns the raw row and `{error}` on failure; the GDPR routes return the record or `{error}`.

### 3.1 Screening, decisions, adverse action, audit, scans

| Method | Path (under `/api/compliance`) | Auth | Body / query | Success | Failure modes |
|---|---|---|---|---|---|
| POST | `/screening-criteria` | JWT + tenancy | `rentalId`, `version` required; `writtenById` is the session user, and a body value naming another user is 400; optional `isActive`, `minCreditScore`, `maxRentToIncome`, `maxEvictions`, `criminalPolicy`, `incomeVerifiedBy`, `petPolicy`, `occupancyStandard`, `approvedById`, `effectiveFrom` | 201 `{success, data}` | 400 missing `rentalId` or `version`; 400 `writtenById cannot be attributed to another user`; 400 duplicate `(rentalId, version)` with the Prisma message; 400 any other service or constraint error |
| GET | `/screening-criteria?rentalId=` | JWT + tenancy | query `rentalId` required | 200 `{success, data: [...]}`, version descending | 400 `rentalId is required`; 500 |
| GET | `/screening-criteria/active?rentalId=` | JWT + tenancy | query `rentalId` required | 200 `{success, data: criteria or null}` | 400 `rentalId is required`; 500 |
| POST | `/screening-criteria/:id/activate` | JWT + tenancy | `rentalId` in body or query | 200 `{success, data}`: this version active, every sibling deactivated | 400 `rentalId is required`; 404 `Screening criteria not found`; 403 outside the rental; 500 |
| POST | `/screening-decisions` | JWT + tenancy | `screeningReportId`, `decision`; `rationale` required when `REJECTED`; `decidedById` is the session user (a body value naming another user is 400); optional `aiAssisted`, `modelVersion` | 201 `{success, data}` | 400 REJECTED with missing or whitespace-only rationale; 400 decision already exists for that report; 400 invalid enum; 404 report not found; 403 outside the report's rental |
| GET | `/screening-decisions/:screeningReportId` | JWT + tenancy | - | 200 `{success, data}` | 404 `Decision record not found`; 500 |
| POST | `/adverse-action/pre-adverse` | JWT + tenancy | ten fields: `applicationId`, `rentalId`, `screeningReportId`, `craName`, `craAddress`, `craPhone`, `freeCopyRightsUrl`, `disputeRightsUrl`, `reportCopyUrl`, `summaryOfRightsUrl`; optional `disputeWindowDays` | 201 `{success, data}` | 400 `"<field> is required"` for the first missing field |
| POST | `/adverse-action/:id/advance` | JWT + tenancy | - | 200 `{success, data}` | 400 not at `PRE_ADVERSE`; 400 missing required FCRA fields; 409 `The dispute window has not closed yet` while `disputeDeadlineAt` is in the future; 404 notice not found; 403 outside the rental |
| POST | `/adverse-action/:id/rescind` | JWT + tenancy | - | 200 `{success, data}` | 400 already `RESCINDED`; 404 notice not found; 403 outside the rental |
| GET | `/adverse-action/application/:applicationId` | JWT + tenancy | - | 200 `{success, data: [...]}`; 403 for an applicant on someone else's application, 200 for their own | 404 application not found; 500 |
| GET | `/fair-housing-audit/:rentalId?from&to` | JWT + tenancy | `rentalId` in the path (query accepted as fallback); optional ISO `from`/`to` | 200 `{success, data: [...]}`, newest first | 400 missing `rentalId` or unparsable date; 403 outside the rental; 500 |
| GET | `/fair-housing-audit/application/:applicationId` | JWT + tenancy | - | 200 `{success, data: [...]}` | 403 outside the rental; 500 |
| POST | `/scans` | JWT + tenancy | `rentalId` required; optional `scanType` (default `LISTING_TEXT`) | 201 `{success, data: scan}`, `status` PASSED or FAILED | 400 missing or blank `rentalId`; 400 non-string `scanType`; 404 rental not found; 403 outside the rental; 500 |
| GET | `/scans/:rentalId` | JWT + tenancy | - | 200 `{success, data: [...]}`, newest first by `createdAt` | 500 |
| GET | `/flags/:rentalId?status=` | JWT + tenancy | `status` in `OPEN`, `ACKNOWLEDGED`, `RESOLVED` | 200 `{success, data: [...]}` | 400 invalid status, listing the allowed values; 500 |
| POST | `/flags/:id/resolve` | JWT + tenancy | optional `note` (string) | 200 `{success, data: flag}`; note stored under `evidenceJson.resolution` | 400 non-string note; 401 no user; 404 `Flag not found`; 403 outside the rental; 500 |
| GET | `/data-access/:userId` | JWT; self or ADMIN/PROPERTY_MANAGER | - | 200 user record with secrets stripped | 403 `you may only access your own data`; 500 |
| GET | `/data-portability/:userId` | same | - | 200 pretty-printed JSON text | 403; 500 |
| DELETE | `/data-erasure/:userId` | same | - | 204 empty body | 403; 500 |

### 3.2 AI disclosure, and the two gates outside `/api/compliance`

| Method | Path | Auth | Body / query | Success | Failure modes |
|---|---|---|---|---|---|
| GET | `/api/ai/disclosures/banner` | JWT | - | 200 `{success, data: [...]}`: the caller's required-but-unacknowledged disclosures, at most 5 | 401; 500 |
| GET | `/api/ai/disclosures/audit-trail?from&to` | JWT; own rows or ADMIN | optional ISO date bounds on `createdAt` | 200 `{success, data: [...]}` | 500; unpaginated, and reads `AIDisclosure`, not `AuditEntry` |
| GET | `/api/ai/disclosures` | JWT; own rows or ADMIN | `outputType`, `provider`, `shownToUserId`, `acknowledged`, `limit` (default 50), `offset` | 200 `{success, data, pagination}` | 500 |
| GET | `/api/ai/disclosures/:id` | JWT; addressee or ADMIN | - | 200 `{success, data}` with `InteractionLogs` | 404; 500 |
| POST | `/api/ai/disclosures/:id/acknowledge` | JWT, addressee or ADMIN | - | 200 `{success, data}` | 401; 403 `This disclosure was not shown to you`; 404 `Disclosure not found`; 400 (Prisma error surfaced as message) |
| GET | `/api/ai/interactions` | JWT; own rows or ADMIN | `userId`, `toolName`, `limit` (default 50), `offset` | 200 `{success, data, pagination}` | 500 |
| POST | `/api/applications` | JWT | `rentalId` required; `applicantId` honored only for ADMIN; `status`, `notes` copied through | 201 raw `Application` row | 400 missing `rentalId`; 400 rental not accepting applications; 403 applying as another user or outside your rentals; 404 rental; 409 rental has criteria but none active; 409 duplicate application |
| POST | `/api/background-checks` | JWT + ADMIN or PROPERTY_MANAGER | `applicationId` | 201 `{success, data: {screeningReportId, providers: {transunion, experian}}}` | 400 missing `applicationId`; 404 application; 403 no `FCRA_SCREENING` consent; 502 `Background check provider is unavailable` |

The 409 on `POST /api/applications` is the only gate that depends on criteria. Its message is `"This rental has screening criteria but none is active. Publish an active version before accepting applications."` The 403 on `POST /api/background-checks` is the only FCRA consent gate: consent is a `Consent` row with `type: "FCRA_SCREENING"`, unique per user and type.

### 3.3 Operator UI

The dashboard renders this surface at `/compliance` (`dashboard/src/pages/Compliance/`), reachable from the nav for the `manager` role. One rental is selected at a time from `getRentals()` — the API returns only rentals the caller manages or owns, so the selector cannot offer a rental the backend would refuse. Three tabs follow the same shape, each calling the endpoints in 3.1 and 3.2 through `dashboard/src/services/complianceService.ts`:

- **Screening criteria** — version history, publish, and activate. The publish dialog validates version, credit score (0-850), rent-to-income (0-1), evictions (0-100), and requires `criminalPolicy` to contain actual text, with a persistent notice that the policy is human-reviewed free text and never auto-rejects.
- **Scans and flags** — run a scan, read PASSED/FAILED with the issue list, and resolve a flag with an optional note.
- **AI disclosures** — the caller's own banner and ledger (`shownToUserId` = the session user) with per-row acknowledge.

The page is an operator convenience, not an authorization boundary: the nav role is a client-side filter, and every request is still authorized by the backend tenancy check described above.

## 4. AI disclosure contract

Implemented in `backend/src/middleware/aiDisclosure.middleware.ts`. The middleware wraps `res.json`, creates an `AIDisclosure` row before the response is written, and decorates the response. If the database write fails it logs and sends the response undecorated rather than failing the request.

### Headers

| Header | When | Value |
|---|---|---|
| `X-AI-Disclosure-Id` | response decorated and row created | `AIDisclosure.id` |
| `X-AI-Model` | response carries metadata | `<provider>:<modelName>` (colon, not slash) |
| `X-AI-Acknowledgment-Required` | only when the flag is true, which is the default | `true` |

There is no `X-AI-Disclosure` header. The design brief expected one; the code sets only the three above.

### Body

```json
{
  "success": true,
  "data": { "...": "the endpoint's normal payload" },
  "aiDisclosure": {
    "id": "cm...",
    "shown": false,
    "acknowledgmentRequired": true
  }
}
```

`shown` is written as the literal `false`: the row is created with `disclosureShown: false` and nothing updates it when the response is actually sent. The ledger can therefore report that a disclosure was attached to a response, not that a user saw one. The object carries no model, provider, or acknowledgment URL.

### Acknowledgment

`POST /api/ai/disclosures/:id/acknowledge` sets `disclosureShown: true`, `disclosureShownAt`, `acknowledgedAt` and `acknowledgedById` on the row, writes an `AuditEntry` with `action: AI_DISCLOSURE_ACKNOWLEDGED`, `actionType: ACKNOWLEDGMENT`, `entityType: AIDisclosure`, `complianceType: AI_DISCLOSURE`, `correlationId` equal to the disclosure id, and returns the updated row. Only the user the disclosure was shown to, or an ADMIN, may acknowledge it; anyone else gets 403 and an unknown id gets 404.

It does not block anything. No middleware, route, or service reads `acknowledgedAt` before generating or returning AI output, so an unacknowledged disclosure changes no behavior. Because `disclosureShown` and `acknowledgedAt` are stamped in the same call, the pair still cannot distinguish "shown but not acknowledged" from "never shown"; the banner endpoint therefore queries `shownToUserId`, `acknowledgmentRequired: true` and `acknowledgedAt: null`, which is exactly the state the middleware creates and leaves. The `?acknowledged=` filter on the list endpoint filters `acknowledgedAt` ({not: null} for true, null for false).

### Current wiring

`backend/src/routes/ai.routes.ts` mounts `aiDisclosureMiddleware` router-wide (line 18). A helper, `stampAIDisclosure`, is called on the success path of the ten generating handlers: `/generate`, `/sentiment`, `/entities`, `/classify`, `/chat`, `/property-description`, `/maintenance-analysis`, `/lease-summary`, `/translate`, `/keywords`. List, stats, mock, insights and market-intelligence handlers never stamp metadata and therefore create no disclosure row. Stamping only the success path is deliberate: a 4xx or 5xx body carries no model output, so a failed generation mints no disclosure. The `toolName` recorded on the interaction row defaults to the request path when the caller supplies none. The disclosure endpoints themselves are a separate router mounted at `/api/ai` (`backend/src/routes/aiDisclosure.routes.ts`, `routes/index.ts:117`).

## 5. Known gaps

1. **Disclosure covers only the stamped handlers.** The middleware wraps the router, but a disclosure row is created only when a handler stamps metadata. AI output returned by `/summary`, `/insights`, `/insights/summary`, `/market-intelligence*`, `/valuation`, `/investment-analysis`, `/rental-analysis`, `/communication/generate`, `/recommendations`, `/alerts` and `/feedback` is unreferenced. `disclosureShown` is written `false` and only flips on acknowledgment, so the ledger proves a row was attached to a response, never that a person saw it. The enums are also coarser than the design brief: `AIOutputType` has six generic values, and `AIProvider` renamed `GOOGLE_GEMINI` to `GOOGLE` and dropped `INTERNAL_RULES` and `PYTHON_ML_API`.
2. **Two different scoping models, and neither is role-based.** `/api/compliance` enforces rental tenancy: it resolves the record's rental and admits ADMIN, that rental's manager, owner, or creator (`complianceAccess.ts`). `/api/ai` scopes by person: a non-admin sees only disclosures and interactions addressed to them, cannot widen the query with a foreign `shownToUserId` or `userId`, and gets 403 on another user's disclosure id; ADMIN reads across users for compliance review. The residual risks are that disclosure rows carry no rental id, so an operator reviewing a rental's AI output must already know which user to look at, and that tenancy is not authority: within one rental, whoever can edit it can publish criteria, run scans, record a decision, and issue adverse notices, with no separation between the person who authors a policy and the person who approves it.
3. **The application gate covers only rentals that already have criteria.** A rental with zero criteria keeps the legacy unscreened flow; the gate exists to stop the misconfiguration (criteria present, none active), not to require screening.
4. **The decision pins the criteria version only by copy.** `createDecision` copies `ScreeningReport.criteriaId` onto the decision; a report written before the rental had criteria carries null, and nothing blocks a decision on that report, so such a decision pins nothing.
5. **The fair-housing trail covers decisions and adverse-action stage changes, not the whole lifecycle.** `FairHousingAudit` is written on decision (`SCREENING_DECISION_RECORDED`), advance (`ADVERSE_ACTION_ISSUED`), and rescind (`ADVERSE_ACTION_RESCINDED`). Publishing or activating criteria, filing an application, and writing a screening report leave no `FairHousingAudit` row; their evidence lives in `AuditEntry` (criteria changes are not audited at all).
6. **The CRA provider calls point at placeholder URLs.** `backgroundCheck.service.ts:31` POSTs to `https://api.transunion.com/v1/background-check` and `:41` to `https://api.experian.com/v1/background-check`, sending the configured key in the request body as `apiKey` and the applicant id. The URLs are placeholders: no repository document defines an integration contract for them, and the payload is a two-field stub (key, applicant id). Until real endpoints and contracts exist, a live call fails and surfaces as the 502.
7. **Retention exists, but nothing schedules it.** `aiDisclosureRetention.service.ts` deletes `AIInteractionLog` rows first and then `AIDisclosure` rows older than `AI_DISCLOSURE_RETENTION_DAYS` (default 760, i.e. 25 months; values below 30 are refused and fall back to the default with a one-time warning). A required-but-unacknowledged disclosure younger than 90 days is excluded by the delete predicate itself, never filtered after deletion. Each run writes one `AuditEntry` (`AI_DISCLOSURE_RETENTION_PURGE`, `actionType: RETENTION`, severity `INFO`) carrying the cutoff and counts, and `--dry-run` writes the same row without deleting. `backend/scripts/purge-ai-disclosures.ts` runs one sweep, supports `--dry-run`, and exits 1 on failure — but the backend schedules nothing, so the window is enforced only where an operator points a cron or platform scheduler at that script. `ScreeningReport` and `AdverseActionNotice` have no purge path at all.
8. **The listing scan is five regular expressions over three text fields.** `complianceScan.service.ts` matches `Rental.title`, `description`, and `leaseTerms` against `FAMILIAL_STATUS_EXCLUSION`, `SOURCE_OF_INCOME_DISCRIMINATION`, `NATIONAL_ORIGIN_RELIGION_STEERING`, `DISABILITY_ADA_EXCLUSION` (all HIGH) and `EMPLOYMENT_REQUIREMENT` (MEDIUM), version `1.0.0`. It is advisory: nothing prevents publishing or editing copy that fails a scan, and a passing scan is not evidence of compliance. Image alt text, application questions, and messages are not scanned.
9. **Adverse-action recording is best-effort.** `advance` now refuses while `disputeDeadlineAt` is in the future and both transitions append `AuditEntry` and `FairHousingAudit` rows, but those writes sit in `try`/`catch` blocks that log and continue: a stage change whose audit row failed still succeeded. No applicant notification is sent at any stage, and the dispute window is measured against the server clock, not a business calendar.
10. **Actor ids are session-derived and scoped to the rental, but not to a role.** `writtenById` and `decidedById` come from the JWT and a body value naming another user is refused, so authorship cannot be forged. Access is decided by rental tenancy, not by role: an owner or manager may do anything on their own rental, and no route requires a second person to approve a policy or a rejection.
11. **An application can be created with its status already set.** `POST /api/applications` spreads `pickWritable(body)` into the create payload, and `pickWritable` admits `status`, so a caller can file an application that is already `APPROVED`.
12. **Criteria approval has no route.** `approveCriteria()` exists in `screeningCriteria.service.ts` with no caller, so an approver is only a free `approvedById` value at creation; there is no approval event and no separation between author and approver.

## 6. For counsel

Each is an open question from `AI_DISCLOSURE_DESIGN_BRIEF.md` section 8, not a conclusion this code settles.

1. **EU AI Act Article 50.** For a chatbot and for AI-generated listing copy, is a per-response disclosure id plus a banner sufficient transparency, or does Article 50 require specific wording at the point of first interaction and a machine-readable mark on generated content?
2. **State AI disclosure laws.** Which of the platform's surfaces fall inside current state statutes, what exact text must appear, and is a persisted per-response record keyed by `AIDisclosure` id enough to evidence that the text was presented?
3. **FCRA §615.** If the platform scores an applicant from a CRA report with its own rule-based model, does that score become a consumer report subject to adverse-action notice, or does §615 reach only the CRA's own report? Related: does the in-house risk score in `riskAssessment.service.ts` require the same notices as a purchased score?
4. **HUD disparate impact.** What evidence would show that a credit-score, income-ratio, or eviction screen is necessary to a legitimate business purpose and is the least discriminatory alternative, and does recording a rationale on each rejection help or simply document a policy that cannot be defended?
5. **Timing.** Must the AI disclosure precede generation or precede viewing, and must acknowledgment precede use of the output, or is a post-hoc ledger entry sufficient?
6. **Retention and erasure.** How long must `AIDisclosure`, `AIInteractionLog`, `ScreeningReport`, and `AdverseActionNotice` rows be retained, and does a subject erasure request have to reach records that were created for compliance evidence?
