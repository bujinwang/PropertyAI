# 0001 — Compliance guardrails for tenant screening and AI-generated copy

- **Status:** Accepted
- **Date:** 2026-12-04
- **Area:** backend, screening + AI surfaces
- **Supersedes:** nothing

## Context

Two record-keeping gaps, one enforcement backdrop.

**Screening.** Before this change an `Application` recorded no policy version, no report, and no decision. A rejection left no rationale, so the standard the applicant was measured against could not be reconstructed afterwards, and there was no way to show that the same standard was applied to every applicant for a rental. FCRA requires a pre-adverse notice, a copy of the report, and a dispute window before a final adverse decision; no table held those fields. Reports that did exist were provider payloads, and the background-check response returned them raw.

**AI copy.** The platform generates listing descriptions, lease summaries, chat answers, entity extraction, and maintenance triage through Gemini and Hugging Face, and logs each call to `AIUsageLog` with tokens and cost. Nothing recorded that an output was machine-generated, which surface produced it, or which user was shown it. In a discrimination inquiry there would be no artifact tying a piece of copy to a model, a version, or a person.

**Backdrop.** The Phase 1 roadmap (`IMPLEMENTATION_ROADMAP.md:275-282`, quoted at `AI_DISCLOSURE_DESIGN_BRIEF.md:15`) ranks this work as the highest execution risk in the phase because "SafeRent's $2.275M settlement and HUD's May 2024 guidance make intent irrelevant to disparate-impact liability."

**Available substrate.** The repository also carries a generic reporting subsystem: `GeneratedReport`, `ReportTemplate`, `ReportVersion`. They exist only as Sequelize models in the repo-root `src/models/*.js` island, absent from `schema.prisma`, with no relation to `Rental`, `Application`, or `User`, and nothing reachable from the Prisma backend loads them (`deliverables/software-company/propertyai-hard-gaps-engineering-plan-2026-09-17.md:34-38`).

## Decision

Build a dedicated, additive compliance layer instead of extending the generic reporting engine.

1. `ScreeningCriteria` is versioned per rental, unique on `(rentalId, version)`. Publishing is creating a row with `isActive: true`, which deactivates the previous active row. `Application.screeningCriteriaId` is stamped at filing, so a later version cannot retroactively change the standard applied to an applicant.
2. A rental that has criteria but none active refuses new applications with 409. A rental with no criteria at all keeps the legacy unscreened flow.
3. `ScreeningReport` is one row per application (`applicationId` unique) and is written only by `POST /api/background-checks`, which requires an `FCRA_SCREENING` consent row and refuses to return report bodies.
4. `ScreeningDecisionRecord` is one row per report. `REJECTED` requires a non-empty rationale, enforced in the service rather than the controller, and every decision writes an `AuditEntry`.
5. `AdverseActionNotice` is staged `PRE_ADVERSE` to `ADVERSE` to `RESCINDED`, with the FCRA §615(a) fields required at creation and a dispute deadline that defaults to five days.
6. `FairHousingAudit` is an append-only action log with `criteriaId` and `decisionId` columns, intended as the evidence table for screening actions.
7. `ComplianceScan` and `FairHousingFlag` record listing-copy scans and the findings they raise, with the rule-set version stamped into each scan.
8. `AIDisclosure` and `AIInteractionLog`, plus middleware that creates a disclosure row per wrapped response and advertises its id in a header and in the body.
9. `AuditEntry` gains Phase 1 correlation fields (`correlationId`, `actionType`, `reasonCode`, `entitySubType`), so screening and AI evidence share one general audit table.

Surface: 18 routes on `/api/compliance` (3 of them pre-existing GDPR), 6 on `/api/ai`, and the two gates on `POST /api/applications` and `POST /api/background-checks`.

## Consequences

### Positive

- A rejection is reconstructible: the report, its `criteriaId`, the decision, and the rationale are all persisted, and the criteria version that was active at filing is pinned on the application.
- `REJECTED` without a rationale is impossible through the API, so the most common fair-housing documentation failure cannot be introduced by an operator.
- Adverse action cannot skip `PRE_ADVERSE`: `advance` refuses any other stage, so the dispute-window step exists as a row before a final notice exists as a row, though the deadline itself is not enforced.
- Listing copy can be scanned on demand, and the rule version is recorded with the result, so a past scan can be explained against the rules that produced it.
- AI outputs that pass through the middleware get an id that can be cited, and each acknowledgment writes an audit entry.
- The layer is additive. Existing tables gained nullable columns only; old rows keep working with nulls, and no read path was rewritten.

### Negative

- **Two audit stores.** `FairHousingAudit` has no production writer, so screening evidence actually lives in `AuditEntry` with action names like `SCREENING_DECISION_REJECTED`. Anyone reading for compliance has to know both conventions.
- **Authorization is authentication.** The new routes call `authMiddleware.protect` and nothing else, apart from three places that do check: the GDPR data-subject routes, `POST /api/background-checks` (ADMIN or PROPERTY_MANAGER), and acknowledgment (addressee or ADMIN). Any logged-in user can still publish criteria for any rental or read another rental's audit trail. This is the top gap and is documented as such.
- **The decision pin is a copy, not a constraint.** `ScreeningDecisionRecord.criteriaId` is copied from the screening report at decision time, so a report filed before criteria existed yields a decision that pins nothing.
- **Actor identity is session-bound, authority is not.** `writtenById` and `decidedById` come from the JWT, and a body value naming another user is refused, but any authenticated user may still act on any rental.
- **Records outrun enforcement.** Retention for `AIDisclosure`, scan coverage beyond three text fields, and real CRA integration are unbuilt. The layer documents more than it prevents: the disclosure middleware wraps `/api/ai`, but only the ten generating handlers stamp metadata, and `disclosureShown` is never set true by a response.
- **Duplicated reporting.** The generic report engine remains in place while compliance queries are bespoke; the repo now has two ways to say "a report exists."
- **No backfill.** Applications filed before this change have a null `screeningCriteriaId` and no report or decision, so historical screens are not reconstructible.

## Alternatives rejected

1. **Extend the generic report engine** (`GeneratedReport`, `ReportTemplate`, `ReportVersion`). Rejected: those models are Sequelize artifacts under the repo-root `src/models/`, absent from `schema.prisma`, unrelated to `Rental`/`Application`/`User`, and referenced from the legacy reporting tests (`tests/reportingRoutes.test.js` requires `../src/models/ReportTemplate`). Making them the compliance substrate would mean carrying a second ORM path into a Prisma application, and a generic template-and-versioning abstraction does not fit records that are immutable events with per-type validation and different lifecycles (criteria, report, decision, notice, disclosure).
2. **Require active criteria before any application may be filed.** Rejected: it breaks the majority of rentals, which do not screen at all. The platform serves landlords who rent after a showing and a handshake; a hard requirement would block their funnel to satisfy a compliance model they are not using. The gate is conditional instead: refuse only when criteria exist and none is active, which is a configuration error (the applicant would be "screened" against nothing).
3. **Hard-block AI output until the disclosure is acknowledged.** Rejected for v1. The obligation is to disclose, not to obtain consent, and blocking would break every AI surface at once on a legal theory counsel has not settled. The layer records acknowledgment and leaves gating off until the timing questions in `AI_DISCLOSURE_DESIGN_BRIEF.md` section 8 are answered.

## Notes

Operational description, endpoint reference, and the full gap list: `docs/COMPLIANCE_GUARDRAILS.md`. Open legal questions: section 6 of the same document.
