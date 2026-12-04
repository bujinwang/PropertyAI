# Compliance guardrails: operator guide

This covers the Phase 1 guardrail layer: screening criteria, screening reports and decisions, FCRA adverse-action notices, the fair-housing audit trail, listing-copy scans, and the AI disclosure ledger. Every statement here is derived from the code named in each section; where the code and the design brief disagree, the code is described and the difference is noted where it matters.

Base paths: `/api/compliance` (`backend/src/routes/compliance.routes.ts`) and `/api/ai` (`backend/src/routes/aiDisclosure.routes.ts`), plus two gates elsewhere: `POST /api/applications` and `POST /api/background-checks`.

## 1. What this layer guarantees, and what it does not

Screening policy is versioned and pinned: each `ScreeningCriteria` row is one `(rentalId, version)` pair, publishing a new active version deactivates the previous one before inserting (`screeningCriteria.service.ts:19-24`), and an application filed at a rental that has criteria is stamped at creation with the id of the active row (`applicationController.ts:141-159`), so a later version cannot retroactively change the standard applied to that applicant. A screening report is one row per application (`ScreeningReport.applicationId @unique`) and is written only by the background-check endpoint, and only after an `FCRA_SCREENING` consent row exists. A decision is one row per report; a `REJECTED` decision cannot be stored without a non-empty rationale (`screeningDecision.service.ts`), and the write emits an `AuditEntry` with `complianceType: FAIR_HOUSING`. Adverse action is staged (`PRE_ADVERSE` to `ADVERSE` to `RESCINDED`) and cannot be advanced from any other stage. Listing copy can be scanned against a rule set whose version is stamped into every scan result. Every AI response the disclosure middleware wraps gets a persisted `AIDisclosure` row, an id returned in a header, and an `aiDisclosure` object in the body.

It does not decide anything: it will store a policy that is unlawful, an insufficient criminal-history policy, or a criterion with a disparate impact, and it will not warn you. It does not score, rank, or recommend applicants, and it does not compare a report against the pinned criteria: no code path reads credit score, income, or evictions to produce a decision. The author of a policy or a decision is taken from the authenticated session: a body `writtenById` or `decidedById` naming another user is refused with 400. `rentalId` is still not checked against the caller's rentals, and the compliance routes carry no role or tenancy check beyond authentication. It does not write the fair-housing audit trail (the table is written only by tests), it does not gate AI output on acknowledgment, and it does not notify applicants when a stage changes. The CRA calls it triggers point at placeholder URLs, so no real screening data is retrieved today.

## 2. Decision lifecycle

Steps 1-4 precede any decision. Steps 5-7 apply only to an adverse outcome; a `RECOMMENDED` decision stops at step 4.

1. **Publish criteria.** `POST /api/compliance/screening-criteria` with `isActive: true`. Creating a version with `isActive: true` first flips every other active row for that rental to false, then inserts. `writtenById` is the session user, and a body value naming someone else is refused. `approvedById` and `effectiveFrom` are optional body fields the controller forwards. An existing version is re-published with `POST /api/compliance/screening-criteria/:id/activate`, which calls `activateCriteria()`; `approveCriteria()` still has no route, so approval is recorded only as an `approvedById` value at creation.
2. **Application filed, criteria version pinned.** `POST /api/applications`. The controller reads the active criteria for that rental and copies its id into `Application.screeningCriteriaId`. If the rental has at least one criteria row but none is active, the request is refused with 409 rather than filed unscreened. If the rental has no criteria at all, the application is accepted with `screeningCriteriaId: null` and is never screened by this layer.
3. **Screening report recorded.** `POST /api/background-checks` (ADMIN or PROPERTY_MANAGER only). Requires an `Application` id, an applicant consent row of type `FCRA_SCREENING`, and an available provider. Writes or updates the single `ScreeningReport` for that application with `criteriaId` set to the rental's active criteria, `consentId`, `provider: "TRANSUNION+EXPERIAN"`, and `permissiblePurpose: "TENANT_SCREENING"`. The response returns provider status and reference ids only; report contents are not returned by any endpoint. This is the only production writer of `ScreeningReport`.
4. **Decision with rationale.** `POST /api/compliance/screening-decisions`. `decision` is `RECOMMENDED` or `REJECTED`; `REJECTED` requires `rationale` to be non-empty after trimming. One decision per screening report (unique). The write copies `criteriaId` from the screening report, takes `decidedById` from the session, and adds an audit row `SCREENING_DECISION_<decision>` on entity type `ScreeningReport` with `actionType: SCREENING_DECISION` and `correlationId` set to the screening report id, so report, decision and any adverse notice read as one trail through `GET /api/audit/correlation/:correlationId`.
5. **Pre-adverse notice.** `POST /api/compliance/adverse-action/pre-adverse`. All ten notice fields are required in the body; the row is created at stage `PRE_ADVERSE` with `disputeDeadlineAt` set to now plus `disputeWindowDays` (default 5, `adverseAction.service.ts`). Writes an `AuditEntry` action `PRE_ADVERSE_NOTICE_CREATED` with `complianceType: FCRA`.
6. **Adverse notice.** `POST /api/compliance/adverse-action/:id/advance`. Moves `PRE_ADVERSE` to `ADVERSE`. It re-checks five of the notice fields and the current stage, but it does not check `disputeDeadlineAt`: an operator can advance before the dispute window closes. It writes no audit row.
7. **Rescind.** `POST /api/compliance/adverse-action/:id/rescind`. Sets stage `RESCINDED` unconditionally: from `PRE_ADVERSE`, from `ADVERSE`, or on a notice already rescinded. No reason is stored and no audit row is written.

### Where each step is recorded

| Step | Table | Key fields | Written by |
|---|---|---|---|
| 1. Criteria published | `ScreeningCriteria` | `rentalId`, `version`, `isActive`, `writtenById` | criteria controller |
| 2. Application filed | `Application` | `screeningCriteriaId` (pinned), `applicantId` | application controller |
| 3. Report recorded | `ScreeningReport` | `applicationId` (unique), `criteriaId`, `consentId` | background-check controller |
| 4. Decision | `ScreeningDecisionRecord` | `screeningReportId` (unique), `decision`, `rationale`, `criteriaId`, `decidedById` | decision controller |
| 4a. Decision audit | `AuditEntry` | `action: SCREENING_DECISION_*`, `entityType: ScreeningReport`, `correlationId` = report id | decision service |
| 5. Pre-adverse | `AdverseActionNotice` + `AuditEntry` | `stage`, `disputeDeadlineAt`, `cra*`, `*Url` | adverse-action service |
| 6-7. Advance, rescind | `AdverseActionNotice` | `stage`, `occurredAt` | adverse-action service |
| any | `FairHousingAudit` | `action`, `criteriaId`, `decisionId` | nothing in production; tests only |

`ScreeningDecisionRecord.criteriaId` is copied from `ScreeningReport.criteriaId` when the decision is created, so the version that judged the applicant is readable from the decision row itself; the report row remains the join point for the underlying data. If the report predates any criteria, the copy is null and nothing pins it.

## 3. Endpoint reference

"JWT" means `Authorization: Bearer <token>` through `authMiddleware.protect`. Nothing more: there is no role check, no rental-ownership check, and no check that the caller is the subject of the record, on any route under `/api/compliance` or `/api/ai` except the three GDPR data-subject routes (self or ADMIN/PROPERTY_MANAGER), `POST /api/background-checks` (ADMIN or PROPERTY_MANAGER), and the acknowledgment route (addressee or ADMIN). Actor identities are never taken from the body. Treat the rest as an operator-only surface and put it behind network policy until the authorization gap in section 5 is closed.

Envelopes: compliance and AI routes return `{success: true, data}` or `{success: false, message}`; list endpoints add `pagination: {total, limit, offset}` on the AI side. `POST /api/applications` returns the raw row and `{error}` on failure; the GDPR routes return the record or `{error}`.

### 3.1 Screening, decisions, adverse action, audit, scans

| Method | Path (under `/api/compliance`) | Auth | Body / query | Success | Failure modes |
|---|---|---|---|---|---|
| POST | `/screening-criteria` | JWT | `rentalId`, `version` required; `writtenById` is the session user, and a body value naming another user is 400; optional `isActive`, `minCreditScore`, `maxRentToIncome`, `maxEvictions`, `criminalPolicy`, `incomeVerifiedBy`, `petPolicy`, `occupancyStandard`, `approvedById`, `effectiveFrom` | 201 `{success, data}` | 400 missing `rentalId` or `version`; 400 `writtenById cannot be attributed to another user`; 400 duplicate `(rentalId, version)` with the Prisma message; 400 any other service or constraint error |
| GET | `/screening-criteria?rentalId=` | JWT | query `rentalId` required | 200 `{success, data: [...]}`, version descending | 400 `rentalId is required`; 500 |
| GET | `/screening-criteria/active?rentalId=` | JWT | query `rentalId` required | 200 `{success, data: criteria or null}` | 400 `rentalId is required`; 500 |
| POST | `/screening-criteria/:id/activate` | JWT | `rentalId` in body or query | 200 `{success, data}`: this version active, every sibling deactivated | 400 `rentalId is required`; 404 `Screening criteria not found`; 500 |
| POST | `/screening-decisions` | JWT | `screeningReportId`, `decision`; `rationale` required when `REJECTED`; `decidedById` is the session user (a body value naming another user is 400); optional `aiAssisted`, `modelVersion` | 201 `{success, data}` | 400 REJECTED with missing or whitespace-only rationale; 400 decision already exists for that report; 400 invalid enum |
| GET | `/screening-decisions/:screeningReportId` | JWT | - | 200 `{success, data}` | 404 `Decision record not found`; 500 |
| POST | `/adverse-action/pre-adverse` | JWT | ten fields: `applicationId`, `rentalId`, `screeningReportId`, `craName`, `craAddress`, `craPhone`, `freeCopyRightsUrl`, `disputeRightsUrl`, `reportCopyUrl`, `summaryOfRightsUrl`; optional `disputeWindowDays` | 201 `{success, data}` | 400 `"<field> is required"` for the first missing field |
| POST | `/adverse-action/:id/advance` | JWT | - | 200 `{success, data}` | 400 not at `PRE_ADVERSE`; 400 missing required FCRA fields; 400 notice not found |
| POST | `/adverse-action/:id/rescind` | JWT | - | 200 `{success, data}` | 400 notice not found (no stage check) |
| GET | `/adverse-action/application/:applicationId` | JWT | - | 200 `{success, data: [...]}` | 500 |
| GET | `/fair-housing-audit/:rentalId?from&to` | JWT | `rentalId` in the path (query accepted as fallback); optional ISO `from`/`to` | 200 `{success, data: [...]}`, newest first | 400 missing `rentalId` or unparsable date; 500; returns empty in practice because nothing writes the table |
| GET | `/fair-housing-audit/application/:applicationId` | JWT | - | 200 `{success, data: [...]}` | 500; same empty-table caveat |
| POST | `/scans` | JWT | `rentalId` required; optional `scanType` (default `LISTING_TEXT`) | 201 `{success, data: scan}`, `status` PASSED or FAILED | 400 missing or blank `rentalId`; 400 non-string `scanType`; 404 rental not found; 500 |
| GET | `/scans/:rentalId` | JWT | - | 200 `{success, data: [...]}`, newest first by `createdAt` | 500 |
| GET | `/flags/:rentalId?status=` | JWT | `status` in `OPEN`, `ACKNOWLEDGED`, `RESOLVED` | 200 `{success, data: [...]}` | 400 invalid status, listing the allowed values; 500 |
| POST | `/flags/:id/resolve` | JWT | optional `note` (string) | 200 `{success, data: flag}`; note stored under `evidenceJson.resolution` | 400 non-string note; 401 no user; 404 `Flag not found`; 500 |
| GET | `/data-access/:userId` | JWT; self or ADMIN/PROPERTY_MANAGER | - | 200 user record with secrets stripped | 403 `you may only access your own data`; 500 |
| GET | `/data-portability/:userId` | same | - | 200 pretty-printed JSON text | 403; 500 |
| DELETE | `/data-erasure/:userId` | same | - | 204 empty body | 403; 500 |

### 3.2 AI disclosure, and the two gates outside `/api/compliance`

| Method | Path | Auth | Body / query | Success | Failure modes |
|---|---|---|---|---|---|
| GET | `/api/ai/disclosures/banner` | JWT | - | 200 `{success, data: [...]}`: the caller's required-but-unacknowledged disclosures, at most 5 | 401; 500 |
| GET | `/api/ai/disclosures/audit-trail?from&to` | JWT | optional ISO date bounds on `createdAt` | 200 `{success, data: [...]}` | 500; unpaginated, and reads `AIDisclosure`, not `AuditEntry` |
| GET | `/api/ai/disclosures` | JWT | `outputType`, `provider`, `shownToUserId`, `acknowledged`, `limit` (default 50), `offset` | 200 `{success, data, pagination}` | 500 |
| GET | `/api/ai/disclosures/:id` | JWT | - | 200 `{success, data}` with `InteractionLogs` | 404; 500 |
| POST | `/api/ai/disclosures/:id/acknowledge` | JWT, addressee or ADMIN | - | 200 `{success, data}` | 401; 403 `This disclosure was not shown to you`; 404 `Disclosure not found`; 400 (Prisma error surfaced as message) |
| GET | `/api/ai/interactions` | JWT | `userId`, `toolName`, `limit` (default 50), `offset` | 200 `{success, data, pagination}` | 500 |
| POST | `/api/applications` | JWT | `rentalId` required; `applicantId` honored only for ADMIN; `status`, `notes` copied through | 201 raw `Application` row | 400 missing `rentalId`; 400 rental not accepting applications; 403 applying as another user or outside your rentals; 404 rental; 409 rental has criteria but none active; 409 duplicate application |
| POST | `/api/background-checks` | JWT + ADMIN or PROPERTY_MANAGER | `applicationId` | 201 `{success, data: {screeningReportId, providers: {transunion, experian}}}` | 400 missing `applicationId`; 404 application; 403 no `FCRA_SCREENING` consent; 502 `Background check provider is unavailable` |

The 409 on `POST /api/applications` is the only gate that depends on criteria. Its message is `"This rental has screening criteria but none is active. Publish an active version before accepting applications."` The 403 on `POST /api/background-checks` is the only FCRA consent gate: consent is a `Consent` row with `type: "FCRA_SCREENING"`, unique per user and type.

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
2. **`/api/compliance` and `/api/ai` authenticate but do not authorize.** Any logged-in user can publish a policy for any rental, read any rental's criteria and audit trail, file and advance another applicant's adverse-action notice, and resolve another rental's flags. The exceptions are the GDPR sub-routes (self or ADMIN/PROPERTY_MANAGER), `POST /api/background-checks` (ADMIN or PROPERTY_MANAGER), and acknowledgment (addressee or ADMIN).
3. **The application gate covers only rentals that already have criteria.** A rental with zero criteria keeps the legacy unscreened flow; the gate exists to stop the misconfiguration (criteria present, none active), not to require screening.
4. **The decision pins the criteria version only by copy.** `createDecision` copies `ScreeningReport.criteriaId` onto the decision; a report written before the rental had criteria carries null, and nothing blocks a decision on that report, so such a decision pins nothing.
5. **The fair-housing audit trail has no writer.** `fairHousingAuditService.record()` is called only from `phase1-compliance.test.ts:407`. Both audit GET endpoints return rows only where tests seeded them. Production evidence of screening actions lives in `AuditEntry`.
6. **The CRA provider calls point at placeholder URLs.** `backgroundCheck.service.ts:31` POSTs to `https://api.transunion.com/v1/background-check` and `:41` to `https://api.experian.com/v1/background-check`, sending the configured key in the request body as `apiKey` and the applicant id. The URLs are placeholders: no repository document defines an integration contract for them, and the payload is a two-field stub (key, applicant id). Until real endpoints and contracts exist, a live call fails and surfaces as the 502.
7. **No retention or purge job for `AIDisclosure` or `AIInteractionLog`.** Nothing in the backend deletes or expires these rows, so they accumulate indefinitely.
8. **The listing scan is five regular expressions over three text fields.** `complianceScan.service.ts` matches `Rental.title`, `description`, and `leaseTerms` against `FAMILIAL_STATUS_EXCLUSION`, `SOURCE_OF_INCOME_DISCRIMINATION`, `NATIONAL_ORIGIN_RELIGION_STEERING`, `DISABILITY_ADA_EXCLUSION` (all HIGH) and `EMPLOYMENT_REQUIREMENT` (MEDIUM), version `1.0.0`. It is advisory: nothing prevents publishing or editing copy that fails a scan, and a passing scan is not evidence of compliance. Image alt text, application questions, and messages are not scanned.
9. **Adverse-action sequencing is weaker than the schema suggests.** `advance` ignores `disputeDeadlineAt`; `rescind` accepts any stage, stores no reason, and writes no audit row; neither stage change is recorded in `FairHousingAudit`.
10. **Actor ids are session-derived, but authority is not checked.** `writtenById` and `decidedById` come from the JWT and a body value naming another user is refused, so authorship cannot be forged; but any authenticated user may still publish a policy or record a decision against any rental (gap 2).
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
