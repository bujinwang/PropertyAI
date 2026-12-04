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
5. `AdverseActionNotice` is staged `PRE_ADVERSE` to `ADVERSE` to `RESCINDED`, with the FCRA §615(a) fields required at creation and a dispute deadline that defaults to five days. `advance` refuses while the deadline is in the future, and both transitions append an `AuditEntry` and a `FairHousingAudit` row.
6. `FairHousingAudit` is an append-only action log with `criteriaId` and `decisionId` columns, written on each decision and each adverse-action stage change.
7. `ComplianceScan` and `FairHousingFlag` record listing-copy scans and the findings they raise, with the rule-set version stamped into each scan.
8. `AIDisclosure` and `AIInteractionLog`, plus middleware that creates a disclosure row per wrapped response and advertises its id in a header and in the body.
9. `AuditEntry` gains Phase 1 correlation fields (`correlationId`, `actionType`, `reasonCode`, `entitySubType`), so screening and AI evidence share one general audit table. `logComplianceAction` can now carry those fields and an explicit severity, so a routine sweep is not filed as a warning.
10. Every `/api/compliance` route resolves the rental a record belongs to and admits only ADMIN, that rental's manager, owner, or creator (`backend/src/middleware/complianceAccess.ts`). The applicant may read the adverse-action notices filed against their own application and nothing else.
11. `AIDisclosure` and `AIInteractionLog` get a retention path: a service that deletes interaction rows then disclosure rows past a configurable window (default 760 days), exempting a required acknowledgment younger than 90 days, plus a one-shot CLI (`backend/scripts/purge-ai-disclosures.ts`) with `--dry-run` and one audit row per run.

Surface: 18 routes on `/api/compliance` (3 of them pre-existing GDPR), 6 on `/api/ai`, the two gates on `POST /api/applications` and `POST /api/background-checks`, and an operator page at `/compliance` in the dashboard.

## Consequences

### Positive

- A rejection is reconstructible: the report, its `criteriaId`, the decision, and the rationale are all persisted, and the criteria version that was active at filing is pinned on the application.
- `REJECTED` without a rationale is impossible through the API, so the most common fair-housing documentation failure cannot be introduced by an operator.
- Adverse action cannot skip `PRE_ADVERSE`, and it cannot be finalized early: `advance` refuses any other stage and refuses while the dispute deadline is still open, so the window is a fact about the data rather than a convention.
- Cross-rental access is refused by construction. A manager cannot publish criteria, read an audit trail, run a scan, or advance a notice for a rental they do not operate, and a tenant cannot read another applicant's notices.
- Listing copy can be scanned on demand, and the rule version is recorded with the result, so a past scan can be explained against the rules that produced it.
- AI outputs that pass through the middleware get an id that can be cited, and each acknowledgment writes an audit entry.
- The layer is additive. Existing tables gained nullable columns only; old rows keep working with nulls, and no read path was rewritten.

### Negative

- **Two audit stores with uneven coverage.** Decisions and adverse-action stage changes write both `AuditEntry` and `FairHousingAudit`; publishing criteria, filing an application, and writing a report write neither `FairHousingAudit` row, and criteria changes are not audited at all. Anyone reading for compliance has to know both conventions.
- **`/api/ai` scopes by person, not by rental.** A non-admin sees only their own disclosures and interactions, but an ADMIN sees every user's, and a disclosure row cannot be tied to a rental — so reviewing the AI output shown for a specific property means knowing the user first. The compliance surface, by contrast, is scoped by rental tenancy.
- **The decision pin is a copy, not a constraint.** `ScreeningDecisionRecord.criteriaId` is copied from the screening report at decision time, so a report filed before criteria existed yields a decision that pins nothing.
- **Tenancy is not separation of duties.** `writtenById` and `decidedById` come from the JWT and are scoped to a rental the caller operates, but whoever can edit a rental can author its policy, run its scans, record its decisions, and issue its notices. No route requires a second person to approve either a policy or a rejection, and `approveCriteria()` still has no route.
- **Records still outrun enforcement.** Retention exists but the backend schedules nothing, so it only runs where an operator points cron at the script; scan coverage is five regular expressions over three text fields; the CRA calls target placeholder hosts. The layer documents more than it prevents: the disclosure middleware wraps `/api/ai`, but only the ten generating handlers stamp metadata, and `disclosureShown` is never set true by a response.
- **Duplicated reporting.** The generic report engine remains in place while compliance queries are bespoke; the repo now has two ways to say "a report exists."
- **No backfill.** Applications filed before this change have a null `screeningCriteriaId` and no report or decision, so historical screens are not reconstructible.

## Alternatives rejected

1. **Extend the generic report engine** (`GeneratedReport`, `ReportTemplate`, `ReportVersion`). Rejected: those models are Sequelize artifacts under the repo-root `src/models/`, absent from `schema.prisma`, unrelated to `Rental`/`Application`/`User`, and referenced from the legacy reporting tests (`tests/reportingRoutes.test.js` requires `../src/models/ReportTemplate`). Making them the compliance substrate would mean carrying a second ORM path into a Prisma application, and a generic template-and-versioning abstraction does not fit records that are immutable events with per-type validation and different lifecycles (criteria, report, decision, notice, disclosure).
2. **Require active criteria before any application may be filed.** Rejected: it breaks the majority of rentals, which do not screen at all. The platform serves landlords who rent after a showing and a handshake; a hard requirement would block their funnel to satisfy a compliance model they are not using. The gate is conditional instead: refuse only when criteria exist and none is active, which is a configuration error (the applicant would be "screened" against nothing).
3. **Hard-block AI output until the disclosure is acknowledged.** Rejected for v1. The obligation is to disclose, not to obtain consent, and blocking would break every AI surface at once on a legal theory counsel has not settled. The layer records acknowledgment and leaves gating off until the timing questions in `AI_DISCLOSURE_DESIGN_BRIEF.md` section 8 are answered.

## Notes

Operational description, endpoint reference, the operator UI, and the full gap list: `docs/COMPLIANCE_GUARDRAILS.md`. Open legal questions: section 6 of the same document.
